import { runMeter } from '@/domain/meters';
import { keyOf } from '@/domain/money';
import { reading, round2 } from '@/domain/numbers';
import { addDays, at, clock, dayOf, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { getSettings } from './settings';
import { dayAfter, listTanks, needOpenDay, openDay, type Day } from './station';
import { checkReading, nozzleStates, type EntryRow, type NozzleState, type ReadingCheck } from './readings';
import { hours, type DayShift } from './shifts';

/** One set of readings that a day needs: a pump at the end of a shift, or at the close when the pump has no shifts */
export type Turn = {
  pumpId: number; pump: string; fuels: string; shift: DayShift | null; name: string; states: NozzleState[];
  read: { at: Date; by: string } | null;
  /** missed: a later shift of the pump has been read, so only the manager can settle it */
  status: 'read' | 'marked' | 'missed' | 'later' | 'open';
  /** Its time has come */
  due: boolean;
};

/** What a day still needs and already has, in the order it comes */
export function turnsOf(day: Day, states: NozzleState[], now: Date, closingTime: string): Turn[] {
  const turns: (Turn & { ends: string })[] = [];
  for (const pumpId of new Set(states.map((s) => s.nozzle.pumpId))) {
    const mine = states.filter((s) => s.nozzle.pumpId === pumpId), { pump } = mine[0].nozzle, shifts = mine.every((s) => s.closing) ? [] : mine[0].shifts;
    const base = { pumpId, pump, fuels: mine.map((s) => s.nozzle.fuel).join(' and '), states: mine };
    const add = (shift: DayShift | null, ends: string, entry: EntryRow | undefined | null, missed: boolean) => turns.push({
      ...base, shift, ends, name: shift ? `${pump}, ${hours(shift)}` : pump, read: entry ? { at: entry.readAt, by: entry.changeReason ? `Corrected by ${entry.enteredBy}` : entry.enteredBy } : null, due: now >= at(day.day, ends),
      status: entry ? 'read' : shift?.mark ? 'marked' : missed ? 'missed' : now < at(day.day, shift?.starts ?? '00:00') ? 'later' : 'open',
    });
    if (!shifts.length) add(null, closingTime, mine.every((s) => s.closing) ? mine[0].closing : null, false);
    else shifts.forEach((shift, i) => add(shift, shift.ends, mine.flatMap((s) => s.entries).find((e) => e.pumpShiftId === shift.id), shifts.slice(i + 1).some((x) => mine[0].read.has(x.id))));
  }
  return turns.sort((a, b) => a.ends.localeCompare(b.ends) || a.pumpId - b.pumpId);
}

/** The day that readings are entered for now: the open day, or the one after it when nothing more can be read on the open day */
export async function entryDay(sql: Sql, now: Date): Promise<{ day: Day; states: NozzleState[] } | null> {
  const day = await openDay(sql);
  if (!day) return null;
  const states = await nozzleStates(sql, day);
  if (day.day >= dayOf(now) || !states.every((s) => s.finished)) return { day, states };
  const date = addDays(day.day, 1), next = (await one(sql.query<Day>('select id, day::text as day, closed_at as "closedAt" from stock_day where day = $1', [date]))) ?? { id: 0, day: date, closedAt: null };
  return { day: next, states: await nozzleStates(sql, next) };
}

/** Who read or checked the meters of each shift. That is most likely the person who worked it. */
export async function seenAt(sql: Sql, dayId: number): Promise<Map<string, number[]>> {
  const rows = await sql.query<{ pumpId: number; shiftId: number | null; userId: number }>(
    `select n.pump_id as "pumpId", m.pump_shift_id as "shiftId", m.entered_by as "userId" from meter_entry m join nozzle n on n.id = m.nozzle_id join app_user u on u.id = m.entered_by
     where m.stock_day_id = $1 and m.kind in ('shift', 'closing') and m.replaced_by_id is null and m.cancelled_at is null and u.role = 'operator'
     union select n.pump_id, c.pump_shift_id, c.checked_by from start_check c join nozzle n on n.id = c.nozzle_id join app_user u on u.id = c.checked_by where c.stock_day_id = $1 and u.role = 'operator'`, [dayId]);
  const seen = new Map<string, number[]>();
  for (const r of rows) seen.set(keyOf(r.pumpId, r.shiftId), [...(seen.get(keyOf(r.pumpId, r.shiftId)) ?? []), r.userId]);
  return seen;
}

/** What a nozzle had sold when its last shift ended */
const soldBeforeShift = (s: NozzleState) => runMeter(s.opening, s.entries.slice(0, s.entries.findLastIndex((e) => e.kind === 'shift') + 1)).sold;

async function needTurn(ctx: Ctx, shiftId: number, day: string): Promise<{ day: Day; turn: Turn }> {
  await needOpenDay(ctx.sql);
  const e = (await entryDay(ctx.sql, ctx.now))!, turn = turnsOf(e.day, e.states, ctx.now, (await getSettings(ctx.sql)).closingTime).find((t) => t.shift?.id === shiftId);
  if (!turn || e.day.day !== day) throw new RuleError('These readings are no longer asked for. Load the page again.');
  if (turn.status === 'read') throw new RuleError('These readings are already saved. If one is wrong, tell the manager.');
  if (turn.status === 'marked') throw new RuleError('This shift is marked as having no readings. The manager can undo that.');
  if (turn.status === 'missed') throw new RuleError('A later shift of this pump has already been read. Tell the manager that these readings are missing.');
  if (turn.status === 'later') throw new RuleError(`This shift starts at ${clock(turn.shift!.starts)} on ${plainDay(day)}.`);
  return { day: e.day, turn };
}

/** R12, R13, R6 and R8. Every nozzle of the pump is read when its shift ends. */
export async function checkShift(ctx: Ctx, shiftId: number, day: string, typed: Record<string, unknown>): Promise<ReadingCheck[]> {
  need(ctx, 'enterReadings');
  const { turn } = await needTurn(ctx, shiftId, day), { averageDays, unusualFactor } = await getSettings(ctx.sql), checks: ReadingCheck[] = [];
  for (const s of turn.states) {
    const c = await checkReading(ctx.sql, s, typed[`nozzle-${s.nozzle.id}`], averageDays, unusualFactor);
    checks.push({ ...c, sold: c.sold == null ? null : round2(c.sold - soldBeforeShift(s)) });
  }
  return checks;
}

export async function saveShift(ctx: Ctx, shiftId: number, day: string, typed: Record<string, unknown>) {
  const checks = await checkShift(ctx, shiftId, day, typed), errors = checks.filter((c) => c.error);
  if (errors.length) throw new RuleError('Check the readings.', Object.fromEntries(errors.map((c) => [`nozzle-${c.nozzleId}`, c.error])));
  const { day: stockDay, turn } = await needTurn(ctx, shiftId, day), first = await needOpenDay(ctx.sql), dayId = stockDay.id || (await dayAfter(ctx, first)).id;
  for (const c of checks) {
    const [{ id }] = await ctx.sql.query<{ id: number }>(
      `insert into meter_entry (nozzle_id, stock_day_id, kind, reading, pump_shift_id, read_at, entered_by, entered_at) values ($1, $2, 'shift', $3, $4, $5, $6, $5) returning id`, [c.nozzleId, dayId, c.value, shiftId, ctx.now, ctx.user.id]);
    await audit(ctx, { action: 'shift reading entered', subject: 'meter_entry', id, new: c.value, summary: `${c.label}, ${c.fuel}, ${plainDay(day)}, ${hours(turn.shift!)}: ${reading(c.value!)}` });
  }
}

const openShift = async (ctx: Ctx, shiftId: number) => {
  need(ctx, 'correctOpenDay');
  const day = await needOpenDay(ctx.sql), turn = turnsOf(day, await nozzleStates(ctx.sql, day), ctx.now, (await getSettings(ctx.sql)).closingTime).find((t) => t.shift?.id === shiftId);
  if (!turn?.shift) throw new RuleError('This shift is not part of the open day. Load the page again.');
  return { day, turn, what: `${turn.name}, ${plainDay(day.day)}` };
};

/** Takes out the readings of a shift that were entered for the wrong shift or by mistake */
export async function cancelShift(ctx: Ctx, shiftId: number, why: unknown) {
  const { day, turn, what } = await openShift(ctx, shiftId), reason = text(why, 'reason', 'Write why they are wrong.');
  if (turn.status !== 'read') throw new RuleError('These readings have already been taken out.');
  await ctx.sql.query('update meter_entry set cancelled_at = $3, cancelled_by = $4, change_reason = $5 where pump_shift_id = $1 and stock_day_id = $2 and replaced_by_id is null and cancelled_at is null', [shiftId, day.id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: 'shift readings taken out', subject: 'pump_shift', id: shiftId, reason, summary: what });
}

export const NO_READINGS = { not_worked: 'The shift did not run', not_read: 'Nobody read the meters' } as const;

/** R15: a shift without readings no longer holds up the close. Anything it sold counts in the next readings of the pump. */
export async function markShift(ctx: Ctx, shiftId: number, input: Record<string, unknown>) {
  const { day, turn, what } = await openShift(ctx, shiftId), why = String(input.why) as keyof typeof NO_READINGS, note = String(input.note ?? '').trim().slice(0, 200) || null;
  if (!(why in NO_READINGS)) throw new RuleError('Choose what happened.', { why: 'Choose what happened.' });
  if (turn.status === 'read') throw new RuleError('This shift has its readings.');
  if (turn.status === 'marked') throw new RuleError('This shift is already marked.');
  if (why === 'not_worked' && (await one(ctx.sql.query('select 1 from handover h join handover_shift s on s.handover_id = h.id where h.stock_day_id = $1 and s.pump_shift_id = $2 and h.cancelled_at is null', [day.id, shiftId])))) {
    throw new RuleError('Money was handed over for this shift. Take that out first, on the Sales and cash page.', { why: 'Money was handed over for it.' });
  }
  if (why === 'not_worked' && (await one(ctx.sql.query('select 1 from credit_slip where stock_day_id = $1 and pump_shift_id = $2 and replaced_by_id is null and cancelled_at is null', [day.id, shiftId])))) {
    throw new RuleError('Fuel was given on credit in this shift. Take those slips out first, on the Sales and cash page.', { why: 'Fuel was given on credit in it.' });
  }
  if (why === 'not_worked' && (await one(ctx.sql.query('select 1 from customer_payment where stock_day_id = $1 and pump_shift_id = $2 and cancelled_at is null', [day.id, shiftId])))) {
    throw new RuleError('Someone paid for earlier fuel in this shift. Take that payment back first, on the Credit customers page.', { why: 'Someone paid in it.' });
  }
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into shift_mark (pump_shift_id, stock_day_id, why, note, marked_by, marked_at) values ($1, $2, $3, $4, $5, $6) returning id', [shiftId, day.id, why, note, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'shift marked without readings', subject: 'shift_mark', id, reason: note, summary: `${what}: ${NO_READINGS[why].toLowerCase()}` });
}

export async function unmarkShift(ctx: Ctx, shiftId: number) {
  const { turn, what } = await openShift(ctx, shiftId);
  if (!turn.shift!.mark) throw new RuleError('This shift is not marked any more.');
  await ctx.sql.query('update shift_mark set cancelled_at = $2, cancelled_by = $3 where id = $1', [turn.shift!.mark.id, ctx.now, ctx.user.id]);
  await audit(ctx, { action: 'shift mark taken out', subject: 'shift_mark', id: turn.shift!.mark.id, summary: what });
}

export type ShiftSales = {
  turn: Turn | null; pumpId: number; pump: string; name: string;
  /** By fuel id. Null when there are no readings: what it sold is then part of the next readings. */
  fuels: Record<number, number> | null;
  /** These litres also cover the shifts before it that have no readings */
  joined: boolean;
};

/** R13: the litres sold in each shift of a day, and anything sold after the last one */
export async function shiftSales(ctx: Ctx, turns: Turn[]): Promise<ShiftSales[]> {
  need(ctx, 'seeStock');
  return turnSales(ctx.sql, turns);
}

/** The same without asking who wants to know. Its litres must not reach an operator's screen. */
export async function turnSales(sql: Sql, turns: Turn[]): Promise<ShiftSales[]> {
  const fuelOf = new Map((await listTanks(sql)).map((t) => [t.id, t.fuelId])), result: ShiftSales[] = [];
  const before = new Map<number, number>(), skipped = new Set<number>();
  const since = (states: NozzleState[], end: (s: NozzleState) => number) => {
    const fuels: Record<number, number> = {};
    for (const s of states) {
      // A nozzle that was added after this shift has no reading in it
      const at = end(s), old = before.get(s.nozzle.id) ?? 0, sold = at < 0 ? old : runMeter(s.opening, s.entries.slice(0, at + 1)).sold, fuel = fuelOf.get(s.nozzle.tankId)!;
      fuels[fuel] = round2((fuels[fuel] ?? 0) + sold - old);
      before.set(s.nozzle.id, sold);
    }
    return fuels;
  };
  for (const turn of turns.filter((t) => t.shift)) {
    const read = turn.status === 'read', fuels = read ? since(turn.states, (s) => s.entries.findIndex((e) => e.pumpShiftId === turn.shift!.id)) : null;
    result.push({ turn, pumpId: turn.pumpId, pump: turn.pump, name: hours(turn.shift!), fuels, joined: read && skipped.has(turn.pumpId) });
    if (read) skipped.delete(turn.pumpId); else skipped.add(turn.pumpId);
  }
  for (const turn of new Map(turns.filter((t) => t.shift).map((t) => [t.pumpId, t])).values()) {
    const fuels = since(turn.states, (s) => s.entries.length - 1);
    if (Object.values(fuels).some((v) => v !== 0)) result.push({ turn: null, pumpId: turn.pumpId, pump: turn.pump, name: 'After the last reading of a shift', fuels, joined: skipped.has(turn.pumpId) });
  }
  return result;
}
