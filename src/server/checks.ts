import { parseNumber, reading } from '@/domain/numbers';
import { at, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import type { ReadingCheck } from './readings';
import { getSettings } from './settings';
import { entryDay, turnsOf, type Turn } from './shift-readings';
import { hours } from './shifts';
import { dayAfter, listNozzles, listTanks, needOpenDay, tankInUse, type Day } from './station';

/** The check opens this long before a shift starts, and the screen asks for it until this long after */
const AROUND = 60 * 60_000;

export type StartTurn = { turn: Turn; checked: { at: Date; by: string } | null; open: boolean; due: boolean };

/** R10: the check at the start of each shift of a day. It is open until the shift ends, once the shift before it on the same pump is done.
 *  Later than that, it would only be mixed up with the readings at the end. */
export async function startTurns(sql: Sql, day: Day, turns: Turn[], now: Date): Promise<StartTurn[]> {
  const done = await sql.query<{ shiftId: number; at: Date; by: string }>(
    `select distinct on (c.pump_shift_id) c.pump_shift_id as "shiftId", c.checked_at as at, u.name as by from start_check c join app_user u on u.id = c.checked_by where c.stock_day_id = $1 order by c.pump_shift_id, c.id`, [day.id]);
  return turns.filter((t) => t.shift).sort((a, b) => a.shift!.starts.localeCompare(b.shift!.starts) || a.pumpId - b.pumpId).map((turn) => {
    const checked = done.find((c) => c.shiftId === turn.shift!.id) ?? null;
    const waits = turns.some((t) => t.pumpId === turn.pumpId && t.shift && t.shift.ends <= turn.shift!.starts && t.status === 'open');
    const starts = at(day.day, turn.shift!.starts).getTime(), open = !checked && !waits && !turn.due && (turn.status === 'open' || turn.status === 'later') && now.getTime() >= starts - AROUND;
    return { turn, checked, open, due: open && now.getTime() <= starts + AROUND };
  });
}

async function needStart(ctx: Ctx, shiftId: number, day: string) {
  await needOpenDay(ctx.sql);
  const e = (await entryDay(ctx.sql, ctx.now))!, { closingTime } = await getSettings(ctx.sql);
  const start = (await startTurns(ctx.sql, e.day, turnsOf(e.day, e.states, ctx.now, closingTime), ctx.now)).find((s) => s.turn.shift!.id === shiftId);
  if (!start || e.day.day !== day) throw new RuleError('This check is no longer asked for. Load the page again.');
  if (start.checked) throw new RuleError('This check is already saved. If it is wrong, tell the manager.');
  if (!start.open) throw new RuleError('This check can’t be entered now. Load the page again.');
  return { day: e.day, turn: start.turn };
}

/** A number that is not the last one on record is allowed, because it may be right. The last one is not shown, so that people write down what they see. */
export async function checkStart(ctx: Ctx, shiftId: number, day: string, typed: Record<string, unknown>): Promise<ReadingCheck[]> {
  need(ctx, 'enterReadings');
  const { turn } = await needStart(ctx, shiftId, day);
  return turn.states.map((s) => {
    const { nozzle: n } = s, raw = typed[`nozzle-${n.id}`], value = parseNumber(raw);
    return {
      nozzleId: n.id, label: n.label, name: n.name, fuel: n.fuel, code: n.code, value, sold: null,
      error: value != null ? '' : String(raw ?? '').trim() ? 'Use numbers only.' : 'Enter this reading.',
      warn: value != null && value !== s.last ? 'This is different from the last reading. Look at the meter again. If your number is right, save it, and the manager is told.' : '',
    };
  });
}

export async function saveStart(ctx: Ctx, shiftId: number, day: string, typed: Record<string, unknown>): Promise<{ different: boolean }> {
  const checks = await checkStart(ctx, shiftId, day, typed), errors = checks.filter((c) => c.error);
  if (errors.length) throw new RuleError('Check the readings.', Object.fromEntries(errors.map((c) => [`nozzle-${c.nozzleId}`, c.error])));
  const { day: stockDay, turn } = await needStart(ctx, shiftId, day), dayId = stockDay.id || (await dayAfter(ctx, await needOpenDay(ctx.sql))).id;
  for (const c of checks) {
    const last = (await one(ctx.sql.query<{ seq: number; reading: number }>(
      `select m.seq, coalesce(m.new_reading, m.reading)::float8 as reading from meter_entry m left join stock_day d on d.id = m.stock_day_id
       where m.nozzle_id = $1 and m.kind <> 'test' and m.replaced_by_id is null and m.cancelled_at is null and (d.day is null or d.day <= $2)
       order by d.day desc nulls last, (m.kind = 'closing') desc, date_trunc('minute', m.read_at) desc, m.seq desc limit 1`, [c.nozzleId, day])))!;
    const [{ id }] = await ctx.sql.query<{ id: number }>(
      'insert into start_check (pump_shift_id, stock_day_id, nozzle_id, reading, last_reading, last_seq, checked_at, checked_by) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id', [shiftId, dayId, c.nozzleId, c.value, last.reading, last.seq, ctx.now, ctx.user.id]);
    await audit(ctx, { action: c.warn ? 'meter different at the start of a shift' : 'meter checked at the start of a shift', subject: 'start_check', id, old: c.warn ? last.reading : undefined, new: c.value, summary: `${c.label}, ${c.fuel}, ${plainDay(day)}, ${hours(turn.shift!)}: ${reading(c.value!)}${c.warn ? `, last reading ${reading(last.reading)}` : ''}` });
  }
  return { different: checks.some((c) => c.warn) };
}

export type Difference = {
  id: number; label: string; fuel: string; day: string; shift: string; reading: number; at: Date; by: string;
  /** The reading before it, as it stands now. entry is null when that one was taken out. */
  last: number; entry: { id: number; kind: string; day: string | null; closed: boolean; at: Date; by: string } | null;
};

const DIFFERENT = `from start_check c join stock_day d on d.id = c.stock_day_id join pump_shift s on s.id = c.pump_shift_id join app_user u on u.id = c.checked_by
  left join meter_entry e on e.nozzle_id = c.nozzle_id and e.seq = c.last_seq and e.replaced_by_id is null and e.cancelled_at is null
  left join stock_day ed on ed.id = e.stock_day_id left join app_user eu on eu.id = e.entered_by
  where c.cause is null and c.reading <> coalesce(e.new_reading, e.reading, c.last_reading)`;

/** R10: the checks that still differ from the reading before them. Correcting that reading settles one, and so does writing down another cause. */
export async function openDifferences(sql: Sql): Promise<Difference[]> {
  const nozzles = await listNozzles(sql);
  const rows = await sql.query<{ id: number; nozzleId: number; day: string; starts: string; ends: string; reading: number; at: Date; by: string; last: number; entryId: number | null; kind: string; entryDay: string | null; closed: boolean; entryAt: Date; entryBy: string }>(
    `select c.id, c.nozzle_id as "nozzleId", d.day::text as day, s.starts, s.ends, c.reading::float8 as reading, c.checked_at as at, u.name as by, coalesce(e.new_reading, e.reading, c.last_reading)::float8 as last,
       e.id as "entryId", e.kind, ed.day::text as "entryDay", ed.closed_at is not null as closed, e.read_at as "entryAt", eu.name as "entryBy" ${DIFFERENT} order by c.id`);
  return rows.map((r) => {
    const n = nozzles.find((x) => x.id === r.nozzleId)!;
    return { id: r.id, label: n.label, fuel: n.fuel, day: r.day, shift: hours(r), reading: r.reading, at: r.at, by: r.by, last: r.last, entry: r.entryId == null ? null : { id: r.entryId, kind: r.kind, day: r.entryDay, closed: r.closed, at: r.entryAt, by: r.entryBy } };
  });
}

export const countDifferences = async (sql: Sql) => (await sql.query<{ n: number }>(`select count(*)::int as n ${DIFFERENT}`))[0].n;

/** Any cause other than a typing mistake is written down */
export async function settleDifference(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'correctOpenDay');
  const cause = text(why, 'cause', 'Write down why the meter was different.'), d = (await openDifferences(ctx.sql)).find((x) => x.id === id);
  if (!d) throw new RuleError('This has already been settled.');
  await ctx.sql.query('update start_check set cause = $2, settled_at = $3, settled_by = $4 where id = $1', [id, cause, ctx.now, ctx.user.id]);
  await audit(ctx, { action: 'meter difference explained', subject: 'start_check', id, old: d.last, new: d.reading, reason: cause, summary: `${d.label}, ${d.fuel}, ${plainDay(d.day)}, ${d.shift}` });
}

export type Water = { tankId: number; depth: number; day: string; dayId: number; at: Date; by: string };
/** The newest water depth of each tank */
export const latestWater = (sql: Sql) =>
  sql.query<Water>(`select distinct on (w.tank_id) w.tank_id as "tankId", w.depth_cm::float8 as depth, d.day::text as day, d.id as "dayId", w.checked_at as at, u.name as by
    from water_check w join stock_day d on d.id = w.stock_day_id join app_user u on u.id = w.checked_by order by w.tank_id, d.day desc, w.id desc`);

/** R4 and R11: the manager checks every tank for water at the close */
export async function saveWater(ctx: Ctx, input: Record<string, unknown>): Promise<{ over: string[] }> {
  need(ctx, 'closeDay');
  const day = await needOpenDay(ctx.sql), tanks = (await listTanks(ctx.sql)).filter((t) => tankInUse(t, day.day)), errors: Record<string, string> = {}, { waterLimit } = await getSettings(ctx.sql), over: string[] = [];
  const depths = tanks.map((t) => {
    const v = parseNumber(input[`water-${t.id}`]);
    if (v == null) errors[`water-${t.id}`] = 'Enter the depth, or 0 when there is no water.';
    else if (v > 100) errors[`water-${t.id}`] = 'This is too deep. Enter centimetres.';
    return { t, v };
  });
  if (Object.keys(errors).length) throw new RuleError('Enter the water depth of every tank.', errors);
  for (const { t, v } of depths) {
    const [{ id }] = await ctx.sql.query<{ id: number }>('insert into water_check (tank_id, stock_day_id, depth_cm, checked_at, checked_by) values ($1, $2, $3, $4, $5) returning id', [t.id, day.id, v, ctx.now, ctx.user.id]);
    if (v! > waterLimit) over.push(t.name);
    await audit(ctx, { action: 'water checked', subject: 'water_check', id, new: v, summary: `${t.name}, ${t.fuel}, ${plainDay(day.day)}: ${v} cm${v! > waterLimit ? `, above ${waterLimit} cm` : ''}` });
  }
  return { over };
}
