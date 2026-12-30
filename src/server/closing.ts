import { ADJUSTMENT_KINDS } from '@/domain/defaults';
import { runMeter } from '@/domain/meters';
import { litres as show, parseNumber, round2, signedLitres } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { dayOf, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, type Ctx } from './context';
import { getSettings } from './settings';
import { hours } from './shifts';
import { dayAfter, listTanks, needOpenDay, tankInUse, type Day } from './station';
import { moneyBlockers, saveShiftResults } from './money';
import { nozzleStates } from './readings';
import { dayBook, openingStock, updateAlerts } from './stock';

export type Adjustment = {
  id: number; tankId: number; tank: string; fuel: string; code: string; day: string; litres: number; kind: string; reason: string;
  status: 'waiting' | 'approved' | 'refused'; enteredBy: string; decidedBy: string | null; enteredAt: Date;
};
const ADJUSTMENT = `select a.id, a.tank_id as "tankId", t.name as tank, f.name as fuel, f.short_code as code, s.day::text as day, a.litres::float8 as litres, a.kind, a.reason, a.status,
  e.name as "enteredBy", d.name as "decidedBy", a.entered_at as "enteredAt" from stock_adjustment a join tank t on t.id = a.tank_id join fuel f on f.id = t.fuel_id join stock_day s on s.id = a.stock_day_id
  join app_user e on e.id = a.entered_by left join app_user d on d.id = a.decided_by`;

export const openAdjustments = (sql: Sql) => sql.query<Adjustment>(`${ADJUSTMENT} where s.closed_at is null order by a.id desc`);
export const waitingAdjustments = (sql: Sql) => sql.query<Adjustment>(`${ADJUSTMENT} where a.status = 'waiting' order by a.id`);

/** C5 and P8: the manager alone up to the limit, the owner above it */
export async function adjustStock(ctx: Ctx, input: Record<string, unknown>): Promise<{ waiting: boolean; litres: number; fuel: string }> {
  need(ctx, 'adjustStock');
  const day = await needOpenDay(ctx.sql), tank = (await listTanks(ctx.sql)).find((t) => t.id === Number(input.tankId) && tankInUse(t, day.day));
  if (!tank) throw new RuleError('Choose a tank.');
  const v = parseNumber(input.litres), errors: Record<string, string> = {}, reason = String(input.reason ?? '').trim();
  if (!v) errors.litres = 'Enter the litres.';
  else if (v > tank.capacity) errors.litres = `${tank.name} holds only ${show(tank.capacity)} L.`;
  if (!reason) errors.reason = 'Write what happened.';
  if (!ADJUSTMENT_KINDS.includes(String(input.kind))) errors.kind = 'Choose a kind.';
  if (input.direction !== 'in' && input.direction !== 'out') errors.direction = 'Choose a direction.';
  if (Object.keys(errors).length || !v) throw new RuleError('Some details are missing or wrong.', errors);
  const litres = input.direction === 'in' ? v : -v, waiting = v > (await getSettings(ctx.sql)).adjustAlone && !can(ctx.user.role, 'approve');
  const [{ id }] = await ctx.sql.query<{ id: number }>(
    `insert into stock_adjustment (tank_id, stock_day_id, litres, kind, reason, status, entered_by, entered_at, decided_by, decided_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [tank.id, day.id, litres, input.kind, reason.slice(0, 200), waiting ? 'waiting' : 'approved', ctx.user.id, ctx.now, waiting ? null : ctx.user.id, waiting ? null : ctx.now]);
  await audit(ctx, { action: waiting ? 'stock adjustment sent to the owner' : 'stock adjusted', subject: 'stock_adjustment', id, new: litres, reason: `${input.kind}: ${reason}`, summary: `${tank.fuel}, ${tank.name}: ${signedLitres(litres)}` });
  if (!waiting) await updateAlerts(ctx, false);
  return { waiting, litres, fuel: tank.fuel };
}

export async function decideAdjustment(ctx: Ctx, id: number, approve: boolean) {
  need(ctx, 'approve');
  const a = await one(ctx.sql.query<Adjustment>(`${ADJUSTMENT} where a.id = $1 and a.status = 'waiting'`, [id]));
  if (!a) throw new RuleError('This adjustment has already been decided.');
  await ctx.sql.query('update stock_adjustment set status = $2, decided_by = $3, decided_at = $4 where id = $1', [id, approve ? 'approved' : 'refused', ctx.user.id, ctx.now]);
  await audit(ctx, { action: `stock adjustment ${approve ? 'approved' : 'refused'}`, subject: 'stock_adjustment', id, approvedBy: approve ? ctx.user.id : null, new: a.litres, reason: `${a.kind}: ${a.reason}`, summary: `${a.fuel}, ${a.tank}: ${signedLitres(a.litres)}, entered by ${a.enteredBy}` });
  if (approve) await updateAlerts(ctx, false);
  return a;
}

/** What still stands in the way of closing the day */
export async function closingBlockers(ctx: Ctx, day: Day): Promise<string[]> {
  const blockers: string[] = [], states = await nozzleStates(ctx.sql, day), missing = states.filter((s) => !s.complete && !s.shifts.length);
  const shifts = new Map(states.filter((s) => !s.closing).flatMap((s) => s.shifts.filter((x) => !x.mark && !s.read.has(x.id)).map((x) => [x.id, `${x.pump}, ${hours(x)}`])));
  if (day.day > dayOf(ctx.now)) blockers.push(`${plainDay(day.day)} has not started yet.`);
  if (missing.length) blockers.push(`Closing readings are missing for ${missing.map((s) => s.nozzle.label).join('; ')}.`);
  if (shifts.size) blockers.push(`Shift readings are not in yet for ${[...shifts.values()].join('; ')}.`);
  const [w] = await ctx.sql.query<{ deliveries: number; adjustments: number }>(
    `select (select count(*) from delivery where stock_day_id = $1 and status = 'waiting' and replaced_by_id is null)::int as deliveries,
            (select count(*) from stock_adjustment where stock_day_id = $1 and status = 'waiting')::int as adjustments`, [day.id]);
  if (w.deliveries) blockers.push(w.deliveries === 1 ? 'A delivery is waiting to be confirmed.' : `${w.deliveries} deliveries are waiting to be confirmed.`);
  if (w.adjustments) blockers.push(w.adjustments === 1 ? 'A stock adjustment is waiting for the owner.' : `${w.adjustments} stock adjustments are waiting for the owner.`);
  for (const s of states) {
    const run = runMeter(s.opening, s.entries);
    if (s.complete && run.test > run.metered) blockers.push(`${s.nozzle.label} has more test litres than its meter moved.`);
  }
  return [...blockers, ...(await moneyBlockers(ctx, day))];
}

/** Saves a day's results. When it runs again after a correction, only rows that change are replaced (C1, C6). */
export async function saveResults(ctx: Ctx, day: Day): Promise<number> {
  const states = await nozzleStates(ctx.sql, day), had = new Set((await ctx.sql.query<{ id: number }>('select nozzle_id as id from daily_nozzle_result where stock_day_id = $1', [day.id])).map((r) => r.id));
  let changed = 0;
  const put = async (table: string, key: 'tank_id' | 'nozzle_id', keyId: number, values: Record<string, number>) => {
    const columns = Object.keys(values), old = await one(ctx.sql.query<Record<string, number>>(
      `select id, ${columns.map((c) => `${c}::float8 as ${c}`).join(', ')} from ${table} where stock_day_id = $1 and ${key} = $2 and replaced_by_id is null`, [day.id, keyId]));
    if (old && columns.every((c) => old[c] === values[c])) return;
    if (old) await ctx.sql.query(`update ${table} set replaced_by_id = id where id = $1`, [old.id]);
    const [{ id }] = await ctx.sql.query<{ id: number }>(
      `insert into ${table} (stock_day_id, ${key}, saved_at, ${columns.join(', ')}) values ($1, $2, $3, ${columns.map((_, i) => `$${i + 4}`).join(', ')}) returning id`, [day.id, keyId, ctx.now, ...Object.values(values)]);
    if (old) await ctx.sql.query(`update ${table} set replaced_by_id = $2 where id = $1`, [old.id, id]);
    changed++;
  };
  // A nozzle that was switched off on a closed day, and is on again now, stays out of that day
  for (const s of states.filter((x) => !day.closedAt || had.has(x.nozzle.id))) {
    const run = runMeter(s.opening, s.entries);
    await put('daily_nozzle_result', 'nozzle_id', s.nozzle.id, { opening_reading: s.opening, closing_reading: s.last, test_litres: run.test, sold: run.sold });
  }
  for (const tank of (await listTanks(ctx.sql)).filter((t) => tankInUse(t, day.day))) {
    const b = await dayBook(ctx.sql, tank.id, day, await openingStock(ctx.sql, tank, day.day), states);
    await put('daily_tank_result', 'tank_id', tank.id, { opening: b.opening, delivered: b.delivered, sold: b.sold, adjusted: b.adjusted, book: b.book });
  }
  return changed + (await saveShiftResults(ctx, day));
}

/** R1, R14, M4 and P9. The next day opens from this one's book stock (S2). */
export async function closeDay(ctx: Ctx, dayId: number) {
  need(ctx, 'closeDay');
  const day = await needOpenDay(ctx.sql);
  if (day.id !== dayId) throw new RuleError('This day is already closed. Load the page again.');
  const blockers = await closingBlockers(ctx, day);
  if (blockers.length) throw new RuleError(blockers.join(' '));
  await saveResults(ctx, day);
  await ctx.sql.query('update stock_day set closed_at = $2, closed_by = $3 where id = $1', [day.id, ctx.now, ctx.user.id]);
  await dayAfter(ctx, day);
  const books = await ctx.sql.query<{ tank: string; fuel: string; book: number }>(
    'select t.name as tank, f.name as fuel, r.book::float8 as book from daily_tank_result r join tank t on t.id = r.tank_id join fuel f on f.id = t.fuel_id where r.stock_day_id = $1 and r.replaced_by_id is null order by t.id', [day.id]);
  await audit(ctx, { action: 'day closed', subject: 'stock_day', id: day.id, summary: plainDay(day.day), new: Object.fromEntries(books.map((b) => [`${b.fuel}, ${b.tank}`, `${round2(b.book)} L book stock`])) });
  await updateAlerts(ctx, false);
  return day;
}

export type DailyRow = { dayId: number; day: string; tankId: number; fuelId: number; fuel: string; tank: string; opening: number; delivered: number; sold: number; adjusted: number; book: number; corrected: boolean };
const RESULT = `select d.id as "dayId", d.day::text as day, r.tank_id as "tankId", t.fuel_id as "fuelId", f.name as fuel, t.name as tank, r.opening::float8 as opening, r.delivered::float8 as delivered, r.sold::float8 as sold,
    r.adjusted::float8 as adjusted, r.book::float8 as book, exists (select 1 from daily_tank_result o where o.replaced_by_id = r.id) as corrected
  from daily_tank_result r join stock_day d on d.id = r.stock_day_id join tank t on t.id = r.tank_id join fuel f on f.id = t.fuel_id where r.replaced_by_id is null`;
/** The last closed days, the newest first */
export async function dailyResults(ctx: Ctx, days: number): Promise<DailyRow[]> {
  need(ctx, 'seeStock');
  return ctx.sql.query<DailyRow>(`${RESULT} and d.day > (select max(day) from stock_day where closed_at is not null) - $1::int order by d.day desc, r.tank_id`, [days]);
}
/** The oldest first */
export async function resultsBetween(ctx: Ctx, from: string, to: string): Promise<DailyRow[]> {
  need(ctx, 'seeStock');
  return ctx.sql.query<DailyRow>(`${RESULT} and d.closed_at is not null and d.day between $1 and $2 order by d.day, r.tank_id`, [from, to]);
}
