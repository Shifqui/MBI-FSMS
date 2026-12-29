import { litres as show, parseNumber, reading, round2 } from '@/domain/numbers';
import { safeFill } from '@/domain/lowstock';
import { runMeter } from '@/domain/meters';
import { can } from '@/domain/roles';
import { at, clock, fromLocalInput, plainDay, timeOf } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { getSettings } from './settings';
import { dayAfter, lastClosedDay, listFuels, listTanks, needOpenDay, tankInUse, type Day, type Tank } from './station';
import { checkReading, nozzleStates, type EntryRow, type NozzleState } from './readings';
import { currentStock, updateAlerts } from './stock';

export type Delivery = {
  id: number; rootId: number; stockDayId: number; day: string; dayClosed: boolean; tankId: number; tank: string; fuel: string; code: string; arrivedAt: Date;
  supplier: string; invoiceNo: string; tankerNo: string; driver: string; litres: number; cost: number | null;
  status: 'waiting' | 'confirmed' | 'cancelled'; enteredBy: string; confirmedBy: string | null; changeReason: string | null; soldBefore: number | null;
};

const SELECT = `select d.id, coalesce(d.root_id, d.id) as "rootId", d.stock_day_id as "stockDayId", s.day::text as day, s.closed_at is not null as "dayClosed",
  d.tank_id as "tankId", t.name as tank, f.name as fuel, f.short_code as code, d.arrived_at as "arrivedAt", d.supplier, d.invoice_no as "invoiceNo", d.tanker_no as "tankerNo", d.driver,
  d.invoice_litres::float8 as litres, d.cost_per_litre::float8 as cost, d.status, e.name as "enteredBy", c.name as "confirmedBy", d.change_reason as "changeReason"
  from delivery d join stock_day s on s.id = d.stock_day_id join tank t on t.id = d.tank_id join fuel f on f.id = t.fuel_id
  join app_user e on e.id = d.entered_by left join app_user c on c.id = d.confirmed_by where d.replaced_by_id is null`;

/** P2 and P3: an operator gets neither the cost nor the litres sold before unloading */
async function forRole(ctx: Ctx, rows: Delivery[]): Promise<Delivery[]> {
  if (!can(ctx.user.role, 'seeCosts')) return rows.map((r) => ({ ...r, cost: null, soldBefore: null }));
  const result: Delivery[] = [];
  for (const r of rows) {
    let soldBefore: number | null = null;
    if (r.status === 'waiting') {
      const states = (await nozzleStates(ctx.sql, { id: r.stockDayId, day: r.day, closedAt: null })).filter((s) => s.nozzle.tankId === r.tankId);
      soldBefore = round2(states.reduce((a, s) => {
        const at = s.entries.findIndex((e) => e.kind === 'delivery' && e.deliveryId === r.rootId);
        return a + (at < 0 ? 0 : runMeter(s.opening, s.entries.slice(0, at + 1)).sold);
      }, 0));
    }
    result.push({ ...r, soldBefore });
  }
  return result;
}

export const listDeliveries = async (ctx: Ctx, limit = 20) =>
  forRole(ctx, await ctx.sql.query<Delivery>(`${SELECT} order by d.arrived_at desc, d.id desc limit $1`, [limit]));

export const openDeliveries = async (ctx: Ctx) =>
  forRole(ctx, await ctx.sql.query<Delivery>(`${SELECT} and s.closed_at is null order by d.arrived_at, d.id`));

export const findDelivery = (sql: Sql, id: number) => one(sql.query<Delivery>(`${SELECT} and d.id = $1`, [id]));

type Arrival = {
  tank: Tank; day: Day;
  readings: { state: NozzleState; value: number | null; error: string; warn: string; last: number }[];
  /** null until every reading is in */
  sold: number | null; holds: number | null; litres: number; short: number | null;
};

/** D9: the meters read before unloading show how much was sold since the last reading, and so whether the fuel fits */
async function readArrival(ctx: Ctx, tankId: number, typed: Record<string, unknown>, litres: number | null, arrivedAt: Date): Promise<Arrival> {
  const first = await needOpenDay(ctx.sql), tank = (await listTanks(ctx.sql)).find((t) => t.id === tankId && tankInUse(t, first.day));
  if (!tank) throw new RuleError('Choose a tank.', { tankId: 'Choose a tank.' });
  const { averageDays, unusualFactor, closingTime } = await getSettings(ctx.sql);
  let day = first, states = (await nozzleStates(ctx.sql, first)).filter((s) => s.nozzle.tankId === tankId);
  // Once the day's last readings are in, a truck that comes after the closing time belongs to the next day
  if (states.length && states.every((s) => s.finished) && arrivedAt >= at(first.day, closingTime)) {
    day = await dayAfter(ctx, first);
    states = (await nozzleStates(ctx.sql, day)).filter((s) => s.nozzle.tankId === tankId);
  }
  // A delivery typed in late goes before the shift readings, or any others, that came after the truck
  const minute = (d: Date) => Math.floor(d.getTime() / 60_000), readings: Arrival['readings'] = [];
  for (const s of states) {
    const isLater = (e: EntryRow) => e.kind !== 'closing' && minute(e.readAt) > minute(arrivedAt), next = s.entries.find((e) => isLater(e) && e.reading != null);
    const entries = s.entries.filter((e) => !isLater(e)), state: NozzleState = { ...s, entries, floor: runMeter(s.opening, entries.filter((e) => e.kind !== 'closing')).floor };
    const c = await checkReading(ctx.sql, state, typed[`nozzle-${state.nozzle.id}`], averageDays, unusualFactor);
    const over = (e: EntryRow | null | undefined) => !!e && c.value != null && c.value > e.reading!;
    const error = over(next) ? `Higher than the next reading, ${reading(next!.reading!)} at ${clock(timeOf(next!.readAt))}. Check the meter and the time the truck arrived.` : over(state.closing) ? 'Higher than tonight’s closing reading. Check the meter.' : c.error;
    readings.push({ state, value: c.value, last: state.floor, error, warn: c.warn });
  }
  const want = litres ?? tank.orderLitres;
  if (readings.some((r) => r.error)) return { tank, day, readings, sold: null, holds: null, litres: want, short: null };
  const soldBy = (s: NozzleState, reading: number | null) => {
    const before = s.entries.filter((e) => e.kind !== 'closing');
    return runMeter(s.opening, reading == null ? before : [...before, { kind: 'delivery', reading, newReading: null, testLitres: null }]).sold;
  };
  const sold = round2(readings.reduce((a, r) => a + soldBy(r.state, r.value) - soldBy(r.state, null), 0));
  const stock = (await currentStock(ctx.sql)).find((s) => s.tank.id === tankId)!, book = stock.days.find((d) => d.day.id === day.id);
  const opening = book ? book.opening + book.delivered + book.adjusted : stock.now;
  const holds = round2(opening + stock.waiting - readings.reduce((a, r) => a + soldBy(r.state, r.value), 0));
  return { tank, day, readings, sold, holds, litres: want, short: round2(want - (safeFill(tank) - holds)) };
}

const cameBeforeClose = async (sql: Sql, arrivedAt: Date) => {
  const last = await lastClosedDay(sql);
  return !!last && arrivedAt < last.closedAt!;
};

/** A delivery that was forgotten until its day was closed. Its meter readings are part of that day, so none are needed, and it counts from the open day. */
async function forgottenArrival(ctx: Ctx, tankId: number): Promise<Arrival> {
  const day = await needOpenDay(ctx.sql), tank = (await listTanks(ctx.sql)).find((t) => t.id === tankId && tankInUse(t, day.day));
  if (!tank) throw new RuleError('Choose a tank.', { tankId: 'Choose a tank.' });
  return { tank, day, readings: [], sold: null, holds: null, litres: 0, short: null };
}

export type ArrivalView = { readings: { nozzleId: number; label: string; last: number; error: string; warn: string }[]; fits: boolean | null; message: string };

/** D4 and L6 before unloading. An operator learns only whether the fuel fits (P2). */
export async function checkArrival(ctx: Ctx, input: Record<string, unknown>): Promise<ArrivalView> {
  need(ctx, 'enterDelivery');
  const a = await readArrival(ctx, Number(input.tankId), input, parseNumber(input.litres) || null, fromLocalInput(input.arrivedAt) ?? ctx.now), blank = (nozzleId: number) => !String(input[`nozzle-${nozzleId}`] ?? '').trim();
  const readings = a.readings.map((r) => ({ nozzleId: r.state.nozzle.id, label: r.state.nozzle.label, last: r.last, error: blank(r.state.nozzle.id) ? '' : r.error, warn: r.warn }));
  if (a.short == null || a.holds == null) return { readings, fits: null, message: '' };
  const fits = a.short <= 0, want = `${show(a.litres)} L`;
  if (!can(ctx.user.role, 'seeStock')) return { readings, fits, message: fits ? `${want} should fit.` : `${want} does not fit yet. Tell the manager before unloading.` };
  return {
    readings, fits,
    message: `${show(a.sold!)} L sold since the last reading, so the tank should hold about ${show(a.holds)} L. `
      + (fits ? `${want} fits.` : a.litres > safeFill(a.tank) ? `It can never take ${want}.` : `Another ${show(a.short)} L must be sold before ${want} fits.`),
  };
}

function facts(input: Record<string, unknown>) {
  const errors: Record<string, string> = {}, get = (field: string, message: string) => { try { return text(input[field], field, message, 80); } catch (e) { if (!(e instanceof RuleError)) throw e; Object.assign(errors, e.fields); return ''; } };
  const supplier = get('supplier', 'Enter the supplier.'), invoiceNo = get('invoiceNo', 'Enter the invoice number.'), tankerNo = get('tankerNo', 'Enter the tanker number.'), driver = get('driver', 'Enter the driver’s name.');
  const litres = parseNumber(input.litres);
  if (!litres) errors.litres = 'Enter the litres on the invoice.';
  return { errors, supplier, invoiceNo, tankerNo, driver, litres: litres ?? 0 };
}

const costOf = (value: unknown) => {
  const cost = parseNumber(value);
  if (!cost) throw new RuleError('Enter the cost per litre.', { cost: 'Enter the cost per litre.' });
  return cost;
};

async function refuseTwice(ctx: Ctx, tankId: number, supplier: string, invoiceNo: string, exceptRoot = 0) {
  const same = await one(ctx.sql.query<{ day: string }>(
    `select s.day::text as day from delivery d join stock_day s on s.id = d.stock_day_id where d.tank_id = $1 and lower(d.invoice_no) = lower($2) and lower(d.supplier) = lower($3)
     and d.replaced_by_id is null and d.status <> 'cancelled' and coalesce(d.root_id, d.id) <> $4`, [tankId, invoiceNo, supplier, exceptRoot]));
  if (same) throw new RuleError(`Invoice ${invoiceNo} is already recorded for this tank, on ${plainDay(same.day)}.`, { invoiceNo: 'Already recorded for this tank.' });
}

/** D1, D4, D7. An operator's delivery waits for the manager; a manager's or owner's counts at once, because it has the cost. */
export async function enterDelivery(ctx: Ctx, input: Record<string, unknown>): Promise<{ id: number; waiting: boolean; fuel: string; litres: number }> {
  need(ctx, 'enterDelivery');
  const f = facts(input), confirms = can(ctx.user.role, 'confirmDelivery'), fuel = (await listFuels(ctx.sql)).find((x) => x.id === Number(input.fuelId));
  if (!fuel) f.errors.fuelId = 'Choose the fuel on the invoice.';
  const arrivedAt = fromLocalInput(input.arrivedAt);
  if (!arrivedAt) f.errors.arrivedAt = 'Enter the date and time.';
  else if (arrivedAt.getTime() > ctx.now.getTime() + 5 * 60_000) f.errors.arrivedAt = 'This time is in the future.';
  else if (arrivedAt.getTime() < ctx.now.getTime() - 60 * 86_400_000) f.errors.arrivedAt = 'This is more than 60 days ago. Check the date.';
  const cost = confirms ? parseNumber(input.cost) : null;
  if (confirms && !cost) f.errors.cost = 'Enter the cost per litre.';
  const forgotten = !!arrivedAt && (await cameBeforeClose(ctx.sql, arrivedAt));
  const a = !Number(input.tankId) ? null : forgotten ? await forgottenArrival(ctx, Number(input.tankId)) : await readArrival(ctx, Number(input.tankId), input, f.litres || null, arrivedAt ?? ctx.now);
  if (!a) f.errors.tankId = 'Choose a tank.';
  if (a && fuel && a.tank.fuelId !== fuel.id) f.errors.tankId = `${a.tank.name} holds ${a.tank.fuel}. ${fuel.name} can’t go into it.`;
  for (const r of a?.readings ?? []) if (r.error) f.errors[`nozzle-${r.state.nozzle.id}`] = r.error;
  if (a && f.litres > a.tank.capacity) f.errors.litres ??= `${a.tank.name} holds only ${show(a.tank.capacity)} L.`;
  if (Object.keys(f.errors).length || !a || !arrivedAt) throw new RuleError('Some details are missing or wrong.', f.errors);
  await refuseTwice(ctx, a.tank.id, f.supplier, f.invoiceNo);
  const [{ id }] = await ctx.sql.query<{ id: number }>(
    `insert into delivery (stock_day_id, tank_id, arrived_at, supplier, invoice_no, tanker_no, driver, invoice_litres, cost_per_litre, status, entered_by, entered_at, confirmed_by, confirmed_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
    [a.day.id, a.tank.id, arrivedAt, f.supplier, f.invoiceNo, f.tankerNo, f.driver, f.litres, cost, confirms ? 'confirmed' : 'waiting', ctx.user.id, ctx.now, confirms ? ctx.user.id : null, confirms ? ctx.now : null]);
  for (const r of a.readings) {
    await ctx.sql.query(`insert into meter_entry (nozzle_id, stock_day_id, kind, reading, delivery_id, read_at, entered_by, entered_at) values ($1, $2, 'delivery', $3, $4, $5, $6, $7)`, [r.state.nozzle.id, a.day.id, r.value, id, arrivedAt, ctx.user.id, ctx.now]);
  }
  await audit(ctx, {
    action: confirms ? 'delivery entered and confirmed' : 'delivery entered', subject: 'delivery', id, summary: `${a.tank.fuel}, ${show(f.litres)} L, invoice ${f.invoiceNo}`,
    new: { tank: a.tank.name, supplier: f.supplier, invoice: f.invoiceNo, tanker: f.tankerNo, driver: f.driver, litres: f.litres, cost, ...(a.short && a.short > 0 ? { warning: `about ${show(a.short)} L more than the tank had room for` } : {}), ...(forgotten ? { note: 'entered after its day was closed' } : { meters: Object.fromEntries(a.readings.map((r) => [r.state.nozzle.label, reading(r.value!)])) }) },
  });
  if (confirms) await updateAlerts(ctx, true);
  return { id, waiting: !confirms, fuel: a.tank.fuel, litres: f.litres };
}

export async function confirmDelivery(ctx: Ctx, id: number, costText: unknown) {
  need(ctx, 'confirmDelivery');
  const cost = costOf(costText), d = await findDelivery(ctx.sql, id);
  if (!d || d.status !== 'waiting') throw new RuleError('This delivery is no longer waiting. Load the page again.');
  await ctx.sql.query(`update delivery set status = 'confirmed', cost_per_litre = $2, confirmed_by = $3, confirmed_at = $4 where id = $1`, [id, cost, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'delivery confirmed', subject: 'delivery', id, new: { cost }, summary: `${d.fuel}, ${show(d.litres)} L, invoice ${d.invoiceNo}, entered by ${d.enteredBy}` });
  await updateAlerts(ctx, true);
  return d;
}

/** Writes a corrected copy and links the wrong one to it (C1). Used before the day closes and by approved corrections. */
export async function replaceDelivery(ctx: Ctx, d: Delivery, change: Partial<Pick<Delivery, 'supplier' | 'invoiceNo' | 'tankerNo' | 'driver' | 'litres' | 'cost'>>, reason: string): Promise<number> {
  const n = { ...d, ...change };
  const [{ id }] = await ctx.sql.query<{ id: number }>(
    `insert into delivery (root_id, stock_day_id, tank_id, arrived_at, supplier, invoice_no, tanker_no, driver, invoice_litres, cost_per_litre, status, entered_by, entered_at, confirmed_by, confirmed_at, change_reason)
     select $2, stock_day_id, tank_id, arrived_at, $3, $4, $5, $6, $7, $8, status, $9, $10, confirmed_by, confirmed_at, $11 from delivery where id = $1 returning id`,
    [d.id, d.rootId, n.supplier, n.invoiceNo, n.tankerNo, n.driver, n.litres, n.cost, ctx.user.id, ctx.now, reason]);
  await ctx.sql.query('update delivery set replaced_by_id = $2 where id = $1', [d.id, id]);
  return id;
}

/** C10: the manager corrects a delivery until its day is closed */
export async function correctDelivery(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'correctOpenDay');
  const d = await findDelivery(ctx.sql, id);
  if (!d || d.status === 'cancelled') throw new RuleError('This delivery has already been changed. Load the page again.');
  if (d.dayClosed) throw new RuleError('This day is closed. Ask the owner for a correction instead.');
  const f = facts(input), cost = d.status === 'confirmed' ? parseNumber(input.cost) : d.cost, tank = (await listTanks(ctx.sql)).find((t) => t.id === d.tankId)!;
  if (d.status === 'confirmed' && !cost) f.errors.cost = 'Enter the cost per litre.';
  if (f.litres > tank.capacity) f.errors.litres ??= `${tank.name} holds only ${show(tank.capacity)} L.`;
  let reason = '';
  try { reason = text(input.reason, 'reason', 'Write what went wrong.'); } catch (e) { if (!(e instanceof RuleError)) throw e; Object.assign(f.errors, e.fields); }
  if (Object.keys(f.errors).length) throw new RuleError('Some details are missing or wrong.', f.errors);
  await refuseTwice(ctx, d.tankId, f.supplier, f.invoiceNo, d.rootId);
  const next = { supplier: f.supplier, invoiceNo: f.invoiceNo, tankerNo: f.tankerNo, driver: f.driver, litres: f.litres, cost };
  const newId = await replaceDelivery(ctx, d, next, reason);
  await audit(ctx, { action: 'delivery corrected', subject: 'delivery', id: newId, old: { supplier: d.supplier, invoiceNo: d.invoiceNo, tankerNo: d.tankerNo, driver: d.driver, litres: d.litres, cost: d.cost }, new: next, reason, summary: `${d.fuel}, ${show(f.litres)} L, invoice ${f.invoiceNo}` });
  await updateAlerts(ctx, true);
}

/** Takes out a delivery that did not happen or was entered twice, with the meter readings that came with it */
export async function cancelDelivery(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'correctOpenDay');
  const reason = text(why, 'reason', 'Write why it is wrong.'), d = await findDelivery(ctx.sql, id);
  if (!d || d.status === 'cancelled') throw new RuleError('This delivery has already been taken out.');
  if (d.dayClosed) throw new RuleError('This day is closed. Ask the owner for a correction instead.');
  await ctx.sql.query(`update delivery set status = 'cancelled', change_reason = $2 where id = $1`, [id, reason]);
  await ctx.sql.query('update meter_entry set cancelled_at = $2, cancelled_by = $3, change_reason = $4 where delivery_id = $1 and replaced_by_id is null and cancelled_at is null', [d.rootId, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: 'delivery taken out', subject: 'delivery', id, reason, old: { litres: d.litres, status: d.status }, summary: `${d.fuel}, ${show(d.litres)} L, invoice ${d.invoiceNo}` });
  await updateAlerts(ctx, true);
}

/** The meters to read for each tank, with the last reading of each. Safe for every role. */
export async function arrivalNozzles(ctx: Ctx) {
  const first = await needOpenDay(ctx.sql), states = await nozzleStates(ctx.sql, first);
  return (await listTanks(ctx.sql)).filter((t) => tankInUse(t, first.day)).map((t) => ({
    id: t.id, name: t.name, fuelId: t.fuelId, fuel: t.fuel, orderLitres: t.orderLitres,
    nozzles: states.filter((s) => s.nozzle.tankId === t.id).map((s) => ({ id: s.nozzle.id, label: s.nozzle.label, last: s.last })),
  }));
}

