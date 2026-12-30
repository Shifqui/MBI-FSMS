import { FUELS, PUMPS, SETTINGS, STATION_NAME, TANKS, type SettingName } from '@/domain/defaults';
import { money, parseNumber, reading, litres as showLitres } from '@/domain/numbers';
import { addDays, at, dayOf, isDay, longDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { insertSetting } from './settings';

export type Fuel = { id: number; name: string; code: string; orderLitres: number; normalDaily: number; active: boolean; /** B11: the supplier's name for it */ supplierCode: string | null };
export type Tank = {
  id: number; name: string; fuelId: number; fuel: string; code: string; orderLitres: number; normalDaily: number;
  capacity: number; safeFillPct: number; deadStockPct: number; offFrom: string | null; startLitres: number | null; startAsOf: string | null; /** B6 */ startCost: number | null;
};
export type Nozzle = { id: number; name: string; label: string; pumpId: number; pump: string; tankId: number; fuel: string; code: string; offFrom: string | null };
export type Day = { id: number; day: string; closedAt: Date | null };

export const listFuels = (sql: Sql) =>
  sql.query<Fuel>('select id, name, short_code as code, order_litres::float8 as "orderLitres", normal_daily_litres::float8 as "normalDaily", active, supplier_code as "supplierCode" from fuel order by id');

export const listTanks = (sql: Sql) => sql.query<Tank>(
  `select t.id, t.name, t.fuel_id as "fuelId", f.name as fuel, f.short_code as code, f.order_litres::float8 as "orderLitres", f.normal_daily_litres::float8 as "normalDaily",
     t.capacity_litres::float8 as capacity, t.safe_fill_pct::float8 as "safeFillPct", t.dead_stock_pct::float8 as "deadStockPct", t.off_from::text as "offFrom",
     s.litres::float8 as "startLitres", s.as_of::text as "startAsOf", s.cost_per_litre::float8 as "startCost"
   from tank t join fuel f on f.id = t.fuel_id left join tank_start s on s.tank_id = t.id and s.replaced_by_id is null order by t.id`,
);

export async function listNozzles(sql: Sql): Promise<Nozzle[]> {
  const rows = await sql.query<Omit<Nozzle, 'label'>>(
    `select n.id, n.name, n.pump_id as "pumpId", p.name as pump, n.tank_id as "tankId", f.name as fuel, f.short_code as code, n.off_from::text as "offFrom"
     from nozzle n join pump p on p.id = n.pump_id join tank t on t.id = n.tank_id join fuel f on f.id = t.fuel_id order by p.id, n.id`,
  );
  // A pump with one nozzle needs no nozzle name
  return rows.map((n) => ({ ...n, label: rows.filter((x) => x.pumpId === n.pumpId).length > 1 ? `${n.pump}, ${n.name.toLowerCase()}` : n.pump }));
}

/** T7: switched off from this day on */
export const inUse = (x: { offFrom: string | null }, day: string) => x.offFrom == null || x.offFrom > day;
export const tankInUse = (t: Tank, day: string) => inUse(t, day) && t.startAsOf != null && t.startAsOf < day;

const DAY = 'id, day::text as day, closed_at as "closedAt"';
export const openDay = (sql: Sql) => one(sql.query<Day>(`select ${DAY} from stock_day where closed_at is null order by day limit 1`));
/** Usually one. The day after it can take entries too, while it still waits to be closed. */
export const openDays = (sql: Sql) => sql.query<Day>(`select ${DAY} from stock_day where closed_at is null order by day`);
/** Closed days, the latest first */
export const closedDays = (sql: Sql, count: number) => sql.query<Day>(`select ${DAY} from stock_day where closed_at is not null order by day desc limit $1`, [count]);
export const lastClosedDay = (sql: Sql) => one(closedDays(sql, 1));

export async function needOpenDay(sql: Sql): Promise<Day> {
  const day = await openDay(sql);
  if (!day) throw new RuleError('Enter the starting figures on the Setup page first.');
  return day;
}

/** The stock day after this one. It can take entries while the day before still waits to be closed. */
export async function dayAfter(ctx: Ctx, day: Day): Promise<Day> {
  await ctx.sql.query('insert into stock_day (day) values ($1) on conflict (day) do nothing', [addDays(day.day, 1)]);
  return (await one(ctx.sql.query<Day>(`select ${DAY} from stock_day where day = $1`, [addDays(day.day, 1)])))!;
}

/** Fills in the station from the rules document. The figures live in src/domain/defaults.ts. */
export async function seedStation(ctx: Ctx) {
  const { sql, now } = ctx, day = dayOf(now), id = async (rows: Promise<{ id: number }[]>) => (await rows)[0].id;
  await sql.query('insert into station (name) values ($1)', [STATION_NAME]);
  const fuels: Record<string, number> = {}, tanks: Record<string, number> = {};
  for (const f of FUELS) {
    fuels[f.name] = await id(sql.query('insert into fuel (name, short_code, order_litres, normal_daily_litres, supplier_code) values ($1, $2, $3, $4, $5) returning id', [f.name, f.shortCode, f.orderLitres, f.normalDailyLitres, f.supplierCode]));
    await insertSetting(sql, { name: 'low_days', fuelId: fuels[f.name], value: f.lowDays, day, by: null, now });
  }
  for (const [name, spec] of Object.entries(SETTINGS)) {
    if (!spec.perFuel) await insertSetting(sql, { name: name as SettingName, fuelId: null, value: spec.value, day, by: null, now });
  }
  for (const t of TANKS) {
    tanks[t.name] = await id(sql.query('insert into tank (name, fuel_id, capacity_litres, safe_fill_pct, dead_stock_pct) values ($1, $2, $3, $4, $5) returning id', [t.name, fuels[t.fuel], t.capacityLitres, t.safeFillPct, t.deadStockPct]));
  }
  for (const p of PUMPS) {
    const pump = await id(sql.query('insert into pump (name) values ($1) returning id', [p.name]));
    for (const n of p.nozzles) await sql.query('insert into nozzle (name, pump_id, tank_id) values ($1, $2, $3)', [n.name, pump, tanks[n.tank]]);
    for (const s of p.shifts) await sql.query('insert into pump_shift (pump_id, starts, ends, set_at) values ($1, $2, $3, $4)', [pump, s.starts, s.ends, now]);
  }
}

const insertStart = (ctx: Ctx, tankId: number, litres: number, asOf: string, cost: number | null, reason: string | null = null) =>
  one(ctx.sql.query<{ id: number }>('insert into tank_start (tank_id, litres, as_of, entered_by, entered_at, change_reason, cost_per_litre) values ($1, $2, $3, $4, $5, $6, $7) returning id', [tankId, litres, asOf, ctx.user.id, ctx.now, reason, cost]));

const insertStartReading = (ctx: Ctx, nozzleId: number, value: number, readAt: Date) =>
  ctx.sql.query(`insert into meter_entry (nozzle_id, kind, reading, read_at, entered_by, entered_at) values ($1, 'start', $2, $3, $4, $5)`, [nozzleId, value, readAt, ctx.user.id, ctx.now]);

function tankLitres(t: { capacity: number }, value: unknown, field: string): number {
  const v = parseNumber(value);
  if (v == null) throw new RuleError('Enter the litres in the tank.', { [field]: 'Enter the litres in the tank.' });
  if (v > t.capacity) throw new RuleError('This is more than the tank holds.', { [field]: `The tank holds ${showLitres(t.capacity)} L.` });
  return v;
}

function meterValue(value: unknown, field: string): number {
  const v = parseNumber(value);
  if (v == null) throw new RuleError('Enter the reading on the meter.', { [field]: 'Enter the reading on the meter.' });
  return v;
}

/** S3: the litres in each tank and the number on each meter at the close of one day. The next day is the first stock day. */
export async function startStation(ctx: Ctx, input: { asOf: unknown; values: Record<string, unknown> }) {
  need(ctx, 'setUp');
  if (await one(ctx.sql.query('select 1 from stock_day'))) throw new RuleError('The station has already started.');
  if (!isDay(input.asOf)) throw new RuleError('Choose a date.', { asOf: 'Choose a date.' });
  if (input.asOf > dayOf(ctx.now)) throw new RuleError('This date is in the future.', { asOf: 'This date is in the future.' });
  const tanks = (await listTanks(ctx.sql)).filter((t) => !t.offFrom), nozzles = (await listNozzles(ctx.sql)).filter((n) => !n.offFrom);
  if (!tanks.length || !nozzles.length) throw new RuleError('Add at least one tank and one nozzle first.');
  const errors: Record<string, string> = {}, collect = <T>(run: () => T) => { try { return run(); } catch (e) { if (!(e instanceof RuleError)) throw e; Object.assign(errors, e.fields); return null; } };
  const figures = tanks.map((t) => ({ t, v: collect(() => tankLitres(t, input.values[`tank-${t.id}`], `tank-${t.id}`)) }));
  const readings = nozzles.map((n) => ({ n, v: collect(() => meterValue(input.values[`nozzle-${n.id}`], `nozzle-${n.id}`)) }));
  if (Object.keys(errors).length) throw new RuleError('Some figures are missing or wrong.', errors);
  for (const { t, v } of figures) await insertStart(ctx, t.id, v!, input.asOf, null);
  for (const { n, v } of readings) await insertStartReading(ctx, n.id, v!, at(input.asOf, '22:00'));
  await ctx.sql.query('insert into stock_day (day) values ($1)', [addDays(input.asOf, 1)]);
  await audit(ctx, {
    action: 'station started', subject: 'station', summary: `Starting figures at the close of ${longDay(input.asOf)}`,
    new: Object.fromEntries([...figures.map(({ t, v }) => [`${t.fuel}, ${t.name}`, `${v} L (estimate)`]), ...readings.map(({ n, v }) => [`${n.label}, ${n.fuel}`, reading(v!)])]),
  });
}

/** A starting reading that was typed wrong can be put right until the nozzle's first day is closed */
export async function correctStartReading(ctx: Ctx, nozzleId: number, value: unknown, why: unknown) {
  need(ctx, 'setUp');
  const v = meterValue(value, 'value'), reason = text(why, 'reason', 'Write what went wrong.');
  const old = await one(ctx.sql.query<{ id: number; reading: number; readAt: Date; seq: number }>(
    `select id, seq, reading::float8 as reading, read_at as "readAt" from meter_entry where nozzle_id = $1 and kind = 'start' and replaced_by_id is null`, [nozzleId]));
  if (!old) throw new RuleError('This nozzle has no starting reading yet.');
  if (await one(ctx.sql.query('select 1 from meter_entry where nozzle_id = $1 and id <> $2 and kind <> \'start\' and cancelled_at is null', [nozzleId, old.id]))) {
    throw new RuleError('This meter has been read since, so its starting reading can’t change.');
  }
  const [{ id }] = await ctx.sql.query<{ id: number }>(
    `insert into meter_entry (seq, nozzle_id, kind, reading, read_at, entered_by, entered_at, change_reason) values ($1, $2, 'start', $3, $4, $5, $6, $7) returning id`,
    [old.seq, nozzleId, v, old.readAt, ctx.user.id, ctx.now, reason]);
  await ctx.sql.query('update meter_entry set replaced_by_id = $2 where id = $1', [old.id, id]);
  const n = (await listNozzles(ctx.sql)).find((x) => x.id === nozzleId)!;
  await audit(ctx, { action: 'starting reading corrected', subject: 'meter_entry', id, old: old.reading, new: v, reason, summary: `${n.label}, ${n.fuel}: ${reading(old.reading)} to ${reading(v)}` });
}

export async function replaceStartFigure(ctx: Ctx, tankId: number, litres: number, reason: string) {
  const old = await one(ctx.sql.query<{ id: number; asOf: string; cost: number | null }>('select id, as_of::text as "asOf", cost_per_litre::float8 as cost from tank_start where tank_id = $1 and replaced_by_id is null', [tankId]));
  if (!old) throw new RuleError('This tank has no starting figure yet.');
  const next = await insertStart(ctx, tankId, litres, old.asOf, old.cost, reason);
  await ctx.sql.query('update tank_start set replaced_by_id = $2 where id = $1', [old.id, next!.id]);
  return { id: next!.id, asOf: old.asOf };
}

/** B6: what the fuel in the tank at the start had cost. Only the owner enters it, because it changes the profit. */
export async function setStartCost(ctx: Ctx, tankId: number, value: unknown): Promise<{ fuel: string; cost: number }> {
  need(ctx, 'seeProfit');
  const tank = (await listTanks(ctx.sql)).find((t) => t.id === tankId && t.startLitres != null), cost = parseNumber(value);
  if (!tank) throw new RuleError('This tank has no starting figure yet.');
  if (!cost || cost > 10_000) throw new RuleError('Enter the cost of one litre.', { cost: cost ? 'This is too much for one litre.' : 'Enter the cost of one litre.' });
  await ctx.sql.query('update tank_start set cost_per_litre = $2 where tank_id = $1 and replaced_by_id is null', [tankId, cost]);
  await audit(ctx, { action: 'cost of the starting fuel set', subject: 'tank', id: tankId, old: tank.startCost, new: cost, summary: `${tank.fuel}, ${tank.name}: ${money(cost)} a litre` });
  return { fuel: tank.fuel, cost };
}

function positive(value: unknown, field: string, message: string, max = 1_000_000): number {
  const v = parseNumber(value);
  if (!v || v > max) throw new RuleError(message, { [field]: message });
  return v;
}

function tankShape(input: Record<string, unknown>) {
  const capacity = positive(input.capacity, 'capacity', 'Enter how many litres the tank holds.');
  const safeFillPct = positive(input.safeFillPct, 'safeFillPct', 'Enter a percentage up to 100.', 100), deadStockPct = parseNumber(input.deadStockPct);
  if (deadStockPct == null || deadStockPct >= safeFillPct) throw new RuleError('Check the dead stock.', { deadStockPct: 'Enter a percentage below the safe fill level.' });
  return { capacity, safeFillPct, deadStockPct };
}

async function freeName(ctx: Ctx, table: 'tank' | 'pump' | 'fuel', name: string, except = 0) {
  if (await one(ctx.sql.query(`select 1 from ${table} where lower(name) = lower($1) and id <> $2`, [name, except]))) throw new RuleError('This name is already used.', { name: 'This name is already used.' });
}

export async function saveTank(ctx: Ctx, id: number | null, input: Record<string, unknown>) {
  need(ctx, 'setUp');
  const name = text(input.name, 'name', 'Enter a name.', 40), shape = tankShape(input);
  await freeName(ctx, 'tank', name, id ?? 0);
  if (id != null) {
    const old = (await listTanks(ctx.sql)).find((t) => t.id === id);
    if (!old) throw new RuleError('This tank is not in the list.');
    await ctx.sql.query('update tank set name = $2, capacity_litres = $3, safe_fill_pct = $4, dead_stock_pct = $5 where id = $1', [id, name, shape.capacity, shape.safeFillPct, shape.deadStockPct]);
    await audit(ctx, { action: 'tank changed', subject: 'tank', id, summary: `${name}, ${old.fuel}`, new: { name, ...shape }, old: { name: old.name, capacity: old.capacity, safeFillPct: old.safeFillPct, deadStockPct: old.deadStockPct } });
    return;
  }
  const fuel = (await listFuels(ctx.sql)).find((f) => f.id === Number(input.fuelId));
  if (!fuel) throw new RuleError('Choose a fuel.', { fuelId: 'Choose a fuel.' });
  const [{ id: added }] = await ctx.sql.query<{ id: number }>('insert into tank (name, fuel_id, capacity_litres, safe_fill_pct, dead_stock_pct) values ($1, $2, $3, $4, $5) returning id', [name, fuel.id, shape.capacity, shape.safeFillPct, shape.deadStockPct]);
  const day = await openDay(ctx.sql);
  const start = day ? tankLitres(shape, input.start, 'start') : null;
  if (day) await insertStart(ctx, added, start!, addDays(day.day, -1), null);
  await audit(ctx, { action: 'tank added', subject: 'tank', id: added, summary: `${name}, ${fuel.name}`, new: { name, fuel: fuel.name, ...shape, start } });
}

export async function saveFuel(ctx: Ctx, id: number | null, input: Record<string, unknown>) {
  need(ctx, 'setUp');
  const name = text(input.name, 'name', 'Enter a name.', 40), code = text(input.code, 'code', 'Enter a short code.', 4);
  const order = positive(input.orderLitres, 'orderLitres', 'Enter the litres in one order.'), normal = positive(input.normalDaily, 'normalDaily', 'Enter the litres sold on a normal day.');
  await freeName(ctx, 'fuel', name, id ?? 0);
  const fuels = await listFuels(ctx.sql), old = id == null ? null : fuels.find((f) => f.id === id);
  if (old === undefined) throw new RuleError('This fuel is not in the list.');
  const supplier = input.supplierCode === undefined ? old?.supplierCode ?? null : String(input.supplierCode).trim().toUpperCase() || null;
  if (supplier && !/^[A-Z0-9]{1,10}$/.test(supplier)) throw new RuleError('Check the name on the order form.', { supplierCode: 'Use 1 to 10 letters and numbers, without spaces.' });
  if (supplier && fuels.some((f) => f.supplierCode === supplier && f.id !== id)) throw new RuleError('Another fuel already has this name on the order form.', { supplierCode: 'Another fuel already has it.' });
  const [row] = old
    ? await ctx.sql.query<{ id: number }>('update fuel set name = $2, short_code = $3, order_litres = $4, normal_daily_litres = $5, supplier_code = $6 where id = $1 returning id', [old.id, name, code, order, normal, supplier])
    : await ctx.sql.query<{ id: number }>('insert into fuel (name, short_code, order_litres, normal_daily_litres, supplier_code) values ($1, $2, $3, $4, $5) returning id', [name, code, order, normal, supplier]);
  if (!old) await insertSetting(ctx.sql, { name: 'low_days', fuelId: row.id, value: SETTINGS.low_days.value, day: dayOf(ctx.now), by: ctx.user.id, now: ctx.now });
  await audit(ctx, { action: old ? 'fuel changed' : 'fuel added', subject: 'fuel', id: row.id, summary: name, new: { name, code, order, normal, supplier }, old: old && { name: old.name, code: old.code, order: old.orderLitres, normal: old.normalDaily, supplier: old.supplierCode } });
}

export async function addPump(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, 'setUp');
  const name = text(input.name, 'name', 'Enter a name.', 40);
  await freeName(ctx, 'pump', name);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into pump (name) values ($1) returning id', [name]);
  await audit(ctx, { action: 'pump added', subject: 'pump', id, summary: name });
}

export async function addNozzle(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, 'setUp');
  const name = text(input.name, 'name', 'Enter a name.', 40);
  const pump = await one(ctx.sql.query<{ id: number; name: string }>('select id, name from pump where id = $1', [Number(input.pumpId) || 0]));
  const tank = (await listTanks(ctx.sql)).find((t) => t.id === Number(input.tankId) && !t.offFrom);
  if (!pump) throw new RuleError('Choose a pump.', { pumpId: 'Choose a pump.' });
  if (!tank) throw new RuleError('Choose a tank.', { tankId: 'Choose a tank.' });
  if (await one(ctx.sql.query('select 1 from nozzle where pump_id = $1 and lower(name) = lower($2)', [pump.id, name]))) throw new RuleError('This pump already has a nozzle with this name.', { name: 'This name is already used.' });
  const day = await openDay(ctx.sql), start = day ? meterValue(input.start, 'start') : null;
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into nozzle (name, pump_id, tank_id) values ($1, $2, $3) returning id', [name, pump.id, tank.id]);
  if (day) await insertStartReading(ctx, id, start!, ctx.now);
  await audit(ctx, { action: 'nozzle added', subject: 'nozzle', id, summary: `${pump.name}, ${name.toLowerCase()}, ${tank.fuel}`, new: { tank: tank.name, start } });
}

/** T7: switching off starts the day after the open one, so today's readings are still asked for */
export async function switchOff(ctx: Ctx, kind: 'tank' | 'nozzle', id: number, off: boolean) {
  need(ctx, 'setUp');
  const tanks = await listTanks(ctx.sql), nozzles = await listNozzles(ctx.sql), item = (kind === 'tank' ? tanks : nozzles).find((x) => x.id === id);
  if (!item) throw new RuleError('This is not in the list.');
  if (!!item.offFrom === off) return;
  if (kind === 'tank' && off && nozzles.some((n) => n.tankId === id && !n.offFrom)) throw new RuleError('Switch off the nozzles on this tank first.');
  const day = await openDay(ctx.sql);
  if (kind === 'nozzle' && !off) {
    if (tanks.find((t) => t.id === (item as Nozzle).tankId)?.offFrom) throw new RuleError('Switch on its tank first.');
    if (day && !(await one(ctx.sql.query('select 1 from meter_entry where nozzle_id = $1', [id])))) throw new RuleError('This nozzle was never started. Add it again as a new nozzle.');
  }
  if (kind === 'tank' && !off && day && (item as Tank).startLitres == null) throw new RuleError('This tank was never started. Add it again as a new tank.');
  await ctx.sql.query(`update ${kind} set off_from = $2 where id = $1`, [id, off ? (day ? addDays(day.day, 1) : dayOf(ctx.now)) : null]);
  await audit(ctx, { action: `${kind} switched ${off ? 'off' : 'on'}`, subject: kind, id, summary: 'label' in item ? `${item.label}, ${item.fuel}` : `${item.name}, ${item.fuel}` });
}
