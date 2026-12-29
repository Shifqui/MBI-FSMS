import { firstBreak, runMeter, type MeterEntry } from '@/domain/meters';
import { parseNumber, reading, round2 } from '@/domain/numbers';
import { dayOf, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { getSettings } from './settings';
import { dayShifts, type DayShift } from './shifts';
import { dayAfter, inUse, listNozzles, listTanks, needOpenDay, tankInUse, type Day, type Nozzle } from './station';

export type EntryRow = MeterEntry & {
  id: number; seq: number; nozzleId: number; stockDayId: number | null; deliveryId: number | null; pumpShiftId: number | null; readAt: Date; note: string | null; enteredBy: string; changeReason: string | null;
};

const ENTRY = `m.id, m.seq, m.nozzle_id as "nozzleId", m.stock_day_id as "stockDayId", m.kind, m.reading::float8 as reading, m.new_reading::float8 as "newReading",
  m.test_litres::float8 as "testLitres", m.delivery_id as "deliveryId", m.pump_shift_id as "pumpShiftId", m.read_at as "readAt", m.note, u.name as "enteredBy", m.change_reason as "changeReason"`;
const LIVE = 'm.replaced_by_id is null and m.cancelled_at is null';

/**
 * A day's live meter entries in the order they happened. The closing reading comes last, whenever it was typed in.
 * A delivery can be typed in after shift readings that came later, so the time counts first. It has no seconds, so within a minute the order of typing counts.
 */
export const dayEntries = (sql: Sql, dayId: number) =>
  sql.query<EntryRow>(`select ${ENTRY} from meter_entry m join app_user u on u.id = m.entered_by where m.stock_day_id = $1 and ${LIVE} order by (m.kind = 'closing'), date_trunc('minute', m.read_at), m.seq`, [dayId]);

/** R1 and R5: a day opens with the last number each meter showed on the days before it, or with the nozzle's starting reading */
export async function openingReadings(sql: Sql, day: string): Promise<Map<number, number>> {
  const rows = await sql.query<{ nozzleId: number; reading: number }>(
    `select distinct on (m.nozzle_id) m.nozzle_id as "nozzleId", coalesce(m.new_reading, m.reading)::float8 as reading
     from meter_entry m left join stock_day d on d.id = m.stock_day_id
     where m.kind <> 'test' and ${LIVE} and (d.day is null or d.day < $1)
     order by m.nozzle_id, d.day desc nulls last, (m.kind = 'closing') desc, date_trunc('minute', m.read_at) desc, m.seq desc`, [day]);
  return new Map(rows.map((r) => [r.nozzleId, r.reading]));
}

/** What a nozzle normally sells in a day: its recent closed days, or its share of the tank's normal sales until there are enough (L3, R8) */
export async function usualDaily(sql: Sql, nozzle: Nozzle, averageDays: number): Promise<number> {
  const [r] = await sql.query<{ n: number; avg: number | null }>(
    `select count(*)::int as n, avg(sold)::float8 as avg from (select r.sold from daily_nozzle_result r join stock_day d on d.id = r.stock_day_id
     where r.nozzle_id = $1 and r.replaced_by_id is null order by d.day desc limit $2) x`, [nozzle.id, averageDays]);
  if (r.n >= averageDays && r.avg) return r.avg;
  const tank = (await listTanks(sql)).find((t) => t.id === nozzle.tankId)!, nozzles = await listNozzles(sql);
  const sameFuel = (await listTanks(sql)).filter((t) => t.fuelId === tank.fuelId && !t.offFrom).map((t) => t.id);
  return tank.normalDaily / Math.max(1, nozzles.filter((n) => sameFuel.includes(n.tankId) && !n.offFrom).length);
}

export type NozzleState = {
  nozzle: Nozzle; opening: number; entries: EntryRow[];
  /** Only for a pump without shifts: the reading at the close */
  closing: EntryRow | null;
  /** The last number the meter showed, without a closing reading and with it */
  floor: number; last: number;
  /** The shifts of this nozzle's pump on this day, and the ones that have readings */
  shifts: DayShift[]; read: Set<number>;
  /** R14: every shift has its readings or is marked, so the last number is the closing reading */
  complete: boolean;
  /** Nothing more can be read on this day. A shift that was missed can still wait for the manager to mark it. */
  finished: boolean;
};

/** Where every nozzle in use stands on a day */
export async function nozzleStates(sql: Sql, day: Day): Promise<NozzleState[]> {
  const [entries, openings, nozzles, shifts] = [await dayEntries(sql, day.id), await openingReadings(sql, day.day), await listNozzles(sql), await dayShifts(sql, day)];
  const read = new Set(entries.flatMap((e) => e.pumpShiftId ?? []));
  return nozzles.filter((n) => inUse(n, day.day) && openings.has(n.id)).map((nozzle) => {
    const mine = entries.filter((e) => e.nozzleId === nozzle.id), opening = openings.get(nozzle.id)!;
    const closing = mine.find((e) => e.kind === 'closing') ?? null, turns = shifts.filter((s) => s.pumpId === nozzle.pumpId), settled = (s: DayShift) => read.has(s.id) || !!s.mark;
    return {
      nozzle, opening, entries: mine, closing, floor: runMeter(opening, mine.filter((e) => e.kind !== 'closing')).floor, last: runMeter(opening, mine).floor, shifts: turns, read,
      complete: !!closing || (turns.length > 0 && turns.every(settled)),
      finished: !!closing || (turns.length > 0 && turns.every((s, i) => settled(s) || turns.slice(i + 1).some((x) => read.has(x.id)))),
    };
  });
}

export type ReadingCheck = { nozzleId: number; label: string; name: string; fuel: string; code: string; value: number | null; sold: number | null; error: string; warn: string };

export async function checkReading(sql: Sql, s: NozzleState, typed: unknown, averageDays: number, factor: number): Promise<ReadingCheck> {
  const { nozzle: n, floor } = s, value = parseNumber(typed);
  const base = { nozzleId: n.id, label: n.label, name: n.name, fuel: n.fuel, code: n.code, value, sold: null, error: '', warn: '' };
  if (!String(typed ?? '').trim()) return { ...base, error: 'Enter this reading.' };
  if (value == null) return { ...base, error: 'Use numbers only.' };
  if (value < floor) {
    const last = s.entries.filter((e) => e.kind !== 'closing' && e.kind !== 'test').at(-1)?.kind, at = last === 'delivery' ? 'the delivery' : last === 'shift' ? 'the end of the last shift' : null;
    return { ...base, error: at ? `Lower than the reading at ${at}, ${reading(floor)}. Check the meter. If that reading was wrong, ask the manager to correct it.` : 'Lower than the last reading. Check the meter.' };
  }
  const rest = s.entries.filter((e) => e.kind !== 'closing');
  const sold = runMeter(s.opening, [...rest, { kind: 'closing', reading: value, newReading: null, testLitres: null }]).sold;
  const usual = await usualDaily(sql, n, averageDays);
  return { ...base, sold, warn: sold > factor * usual ? `More than ${factor} times the usual amount. Check the meter, or save it if it is right.` : '' };
}

async function pumpStates(ctx: Ctx, pumpId: number) {
  const day = await needOpenDay(ctx.sql);
  if (day.day > dayOf(ctx.now)) throw new RuleError(`Closing readings for ${plainDay(day.day)} can be entered on that day.`);
  const states = (await nozzleStates(ctx.sql, day)).filter((s) => s.nozzle.pumpId === pumpId && !s.closing);
  if (states[0]?.shifts.length) throw new RuleError('This pump is read at the end of each shift.');
  if (!states.length) throw new RuleError('This pump’s readings are already saved. If one is wrong, tell the manager.');
  return { day, states };
}

/** R6 and R8, for a pump without shifts. The person sees each reading once more before it is saved, because C2 makes it final. */
export async function checkClosing(ctx: Ctx, pumpId: number, typed: Record<string, unknown>): Promise<ReadingCheck[]> {
  need(ctx, 'enterReadings');
  const { states } = await pumpStates(ctx, pumpId), { averageDays, unusualFactor } = await getSettings(ctx.sql);
  const checks: ReadingCheck[] = [];
  for (const s of states) checks.push(await checkReading(ctx.sql, s, typed[`nozzle-${s.nozzle.id}`], averageDays, unusualFactor));
  return checks;
}

export async function saveClosing(ctx: Ctx, pumpId: number, typed: Record<string, unknown>) {
  const checks = await checkClosing(ctx, pumpId, typed), errors = checks.filter((c) => c.error);
  if (errors.length) throw new RuleError('Check the readings.', Object.fromEntries(errors.map((c) => [`nozzle-${c.nozzleId}`, c.error])));
  const day = await needOpenDay(ctx.sql);
  for (const c of checks) {
    const [{ id }] = await ctx.sql.query<{ id: number }>(
      `insert into meter_entry (nozzle_id, stock_day_id, kind, reading, read_at, entered_by, entered_at) values ($1, $2, 'closing', $3, $4, $5, $4) returning id`, [c.nozzleId, day.id, c.value, ctx.now, ctx.user.id]);
    await audit(ctx, { action: 'closing reading entered', subject: 'meter_entry', id, new: c.value, summary: `${c.label}, ${c.fuel}, ${plainDay(day.day)}: ${reading(c.value!)}` });
  }
}

/** Readings and tests still make sense after a change: nothing runs backwards, today or the day after */
export async function checkRuns(sql: Sql, nozzleId: number, days: Day[]) {
  for (const day of days) {
    const opening = (await openingReadings(sql, day.day)).get(nozzleId), entries = (await dayEntries(sql, day.id)).filter((e) => e.nozzleId === nozzleId);
    if (opening == null) continue;
    const wrong = firstBreak(opening, entries);
    if (wrong) {
      const i = entries.indexOf(wrong), before = runMeter(opening, entries.slice(0, i)).floor;
      const message = `This does not fit with the readings around it: ${reading(wrong.reading!)} comes after ${reading(before)} on ${plainDay(day.day)}.`;
      throw new RuleError(message, { value: message });
    }
  }
}

const daysFrom = (sql: Sql, dayId: number) =>
  sql.query<Day>('select id, day::text as day, closed_at as "closedAt" from stock_day where day >= (select day from stock_day where id = $1) order by day limit 2', [dayId]);

const findEntry = (sql: Sql, id: number) =>
  one(sql.query<EntryRow & { closedAt: Date | null; day: string }>(
    `select ${ENTRY}, d.closed_at as "closedAt", d.day::text as day from meter_entry m join app_user u on u.id = m.entered_by join stock_day d on d.id = m.stock_day_id where m.id = $1 and ${LIVE}`, [id]));

/** Puts a corrected reading in the place of a wrong one. The wrong one stays on record (C1). */
export async function replaceReading(ctx: Ctx, entryId: number, value: number, reason: string) {
  const old = await findEntry(ctx.sql, entryId);
  if (!old || old.reading == null) throw new RuleError('This reading has already been corrected. Load the page again.');
  // The old row steps aside first, because only one closing reading may be live
  await ctx.sql.query('update meter_entry set replaced_by_id = id where id = $1', [old.id]);
  const [{ id }] = await ctx.sql.query<{ id: number }>(
    `insert into meter_entry (seq, nozzle_id, stock_day_id, kind, reading, new_reading, delivery_id, pump_shift_id, read_at, note, entered_by, entered_at, change_reason)
     select seq, nozzle_id, stock_day_id, kind, $2, new_reading, delivery_id, pump_shift_id, read_at, note, $3, $4, $5 from meter_entry where id = $1 returning id`,
    [old.id, value, ctx.user.id, ctx.now, reason]);
  await ctx.sql.query('update meter_entry set replaced_by_id = $2 where id = $1', [old.id, id]);
  await checkRuns(ctx.sql, old.nozzleId, await daysFrom(ctx.sql, old.stockDayId!));
  return { id, old };
}

/** C2 and C10: a typing mistake in a closing, delivery or shift reading, only until the day is closed */
export async function correctReading(ctx: Ctx, entryId: number, typed: unknown, why: unknown) {
  need(ctx, 'correctOpenDay');
  const value = parseNumber(typed);
  if (value == null) throw new RuleError('Enter the reading on the meter.', { value: 'Enter the reading on the meter.' });
  const reason = text(why, 'reason', 'Write what went wrong.'), entry = await findEntry(ctx.sql, entryId);
  if (!entry || !['closing', 'delivery', 'shift'].includes(entry.kind)) throw new RuleError('This reading can’t be corrected here.');
  if (entry.closedAt) throw new RuleError('This day is closed, so the reading is final.');
  const { id, old } = await replaceReading(ctx, entryId, value, reason);
  const n = (await listNozzles(ctx.sql)).find((x) => x.id === old.nozzleId)!;
  await audit(ctx, { action: 'reading corrected', subject: 'meter_entry', id, old: old.reading, new: value, reason, summary: `${n.label}, ${n.fuel}, ${plainDay(entry.day)}${old.kind === 'delivery' ? ', at the delivery' : old.kind === 'shift' ? ', at the end of a shift' : ''}: ${reading(old.reading!)} to ${reading(value)}` });
}

export const METER_EVENTS = { test: 'Meter test', replaced: 'Meter replaced', reset: 'Meter reset', rolled_over: 'Meter passed its highest number' } as const;

/** R6 and R7: a test, or a meter that starts again from another number */
export async function recordMeterEvent(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, 'correctOpenDay');
  const kind = String(input.kind) as keyof typeof METER_EVENTS;
  if (!(kind in METER_EVENTS)) throw new RuleError('Choose what happened.', { kind: 'Choose what happened.' });
  const first = await needOpenDay(ctx.sql), state = (await nozzleStates(ctx.sql, first)).find((s) => s.nozzle.id === Number(input.nozzleId));
  if (!state) throw new RuleError('Choose a nozzle.', { nozzleId: 'Choose a nozzle.' });
  const n = state.nozzle, note = String(input.note ?? '').trim().slice(0, 200) || null;
  // A test needs no reading, so it can still be added to the day that is being closed
  const day = kind !== 'test' && state.closing ? await dayAfter(ctx, first) : first;
  let summary: string, id: number;
  if (kind === 'test') {
    const v = parseNumber(input.testLitres);
    if (!v) throw new RuleError('Enter the litres.', { testLitres: 'Enter the litres that were poured back.' });
    if (v > 1000) throw new RuleError('Check the litres.', { testLitres: 'This is too much for a meter test.' });
    [{ id }] = await ctx.sql.query<{ id: number }>(`insert into meter_entry (nozzle_id, stock_day_id, kind, test_litres, read_at, note, entered_by, entered_at) values ($1, $2, 'test', $3, $4, $5, $6, $4) returning id`, [n.id, day.id, v, ctx.now, note, ctx.user.id]);
    summary = `${n.label}, ${n.fuel}, ${plainDay(day.day)}: ${v} L poured back`;
  } else {
    const last = parseNumber(input.oldReading), next = parseNumber(input.newReading), errors: Record<string, string> = {};
    if (last == null) errors.oldReading = 'Enter the last number it showed.';
    if (next == null) errors.newReading = 'Enter the number it starts from.';
    if (Object.keys(errors).length) throw new RuleError('Enter both readings.', errors);
    const floor = day.id === first.id ? state.floor : state.closing!.reading!;
    if (last! < floor) throw new RuleError('Check the old reading.', { oldReading: `Lower than the last reading, ${reading(floor)}.` });
    [{ id }] = await ctx.sql.query<{ id: number }>(`insert into meter_entry (nozzle_id, stock_day_id, kind, reading, new_reading, read_at, note, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $6) returning id`, [n.id, day.id, kind, last, next, ctx.now, note, ctx.user.id]);
    summary = `${n.label}, ${n.fuel}, ${plainDay(day.day)}: stopped at ${reading(last!)}, starts from ${reading(next!)}`;
    await checkRuns(ctx.sql, n.id, [day]);
  }
  await audit(ctx, { action: METER_EVENTS[kind].toLowerCase(), subject: 'meter_entry', id, summary, reason: note });
}

export async function cancelMeterEvent(ctx: Ctx, entryId: number, why: unknown) {
  need(ctx, 'correctOpenDay');
  const reason = text(why, 'reason', 'Write what went wrong.'), entry = await findEntry(ctx.sql, entryId);
  if (!entry || !(entry.kind in METER_EVENTS)) throw new RuleError('This entry has already been taken out.');
  if (entry.closedAt) throw new RuleError('This day is closed.');
  await ctx.sql.query('update meter_entry set cancelled_at = $2, cancelled_by = $3, change_reason = $4 where id = $1', [entryId, ctx.now, ctx.user.id, reason]);
  const days = await daysFrom(ctx.sql, entry.stockDayId!);
  await checkRuns(ctx.sql, entry.nozzleId, days);
  const n = (await listNozzles(ctx.sql)).find((x) => x.id === entry.nozzleId)!;
  await audit(ctx, { action: 'meter entry taken out', subject: 'meter_entry', id: entryId, reason, summary: `${n.label}, ${n.fuel}, ${plainDay(entry.day)}: ${METER_EVENTS[entry.kind as keyof typeof METER_EVENTS].toLowerCase()}` });
}

/** S1: kept as a record only */
export async function saveDip(ctx: Ctx, tankId: number, typed: unknown) {
  need(ctx, 'enterReadings');
  const depth = parseNumber(typed), day = await needOpenDay(ctx.sql);
  if (depth == null) throw new RuleError('Enter the number on the dipstick.', { depth: 'Enter the number on the dipstick.' });
  const tank = (await listTanks(ctx.sql)).find((t) => t.id === tankId && tankInUse(t, day.day));
  if (!tank) throw new RuleError('This tank is not in use.');
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into dip (tank_id, stock_day_id, depth, dipped_at, entered_by, entered_at) values ($1, $2, $3, $4, $5, $4) returning id', [tankId, day.id, depth, ctx.now, ctx.user.id]);
  await audit(ctx, { action: 'dip entered', subject: 'dip', id, new: depth, summary: `${tank.name}, ${tank.fuel}, ${plainDay(day.day)}: ${round2(depth)} on the dipstick` });
}

export const dayDips = (sql: Sql, dayId: number) =>
  sql.query<{ id: number; tankId: number; depth: number; at: Date }>('select distinct on (tank_id) id, tank_id as "tankId", depth::float8 as depth, dipped_at as at from dip where stock_day_id = $1 order by tank_id, id desc', [dayId]);
