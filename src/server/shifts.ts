import { addDays, clock, dayOf, isDay, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, type Ctx } from './context';
import { getSettings } from './settings';
import { openDay } from './station';

export type Shift = { id: number; pumpId: number; pump: string; starts: string; ends: string; from: string | null; offFrom: string | null };
export type DayShift = Shift & { mark: { id: number; why: 'not_worked' | 'not_read'; note: string | null; by: string } | null };

/** 5:00 AM to 1:30 PM */
export const hours = (s: { starts: string; ends: string }) => `${clock(s.starts)} to ${clock(s.ends)}`;

const SHIFT = `s.id, s.pump_id as "pumpId", p.name as pump, s.starts, s.ends, s.from_day::text as "from", s.off_from::text as "offFrom"`;

/** Every shift that runs on this day or starts later */
export const shiftsFrom = (sql: Sql, day: string) =>
  sql.query<Shift>(`select ${SHIFT} from pump_shift s join pump p on p.id = s.pump_id where s.off_from is null or (s.off_from > $1 and s.off_from > coalesce(s.from_day, '0001-01-01')) order by p.id, s.from_day nulls first, s.starts`, [day]);

/** The shifts of a day, in the order they end, with the ones that were marked as having no readings (R15) */
export async function dayShifts(sql: Sql, day: { id: number; day: string }): Promise<DayShift[]> {
  const rows = await sql.query<Shift & { markId: number | null; why: 'not_worked' | 'not_read'; note: string | null; by: string }>(
    `select ${SHIFT}, m.id as "markId", m.why, m.note, u.name as by from pump_shift s join pump p on p.id = s.pump_id
     left join shift_mark m on m.pump_shift_id = s.id and m.stock_day_id = $1 and m.cancelled_at is null left join app_user u on u.id = m.marked_by
     where (s.from_day is null or s.from_day <= $2) and (s.off_from is null or s.off_from > $2) order by s.ends, s.pump_id`, [day.id, day.day]);
  return rows.map(({ markId, why, note, by, ...s }) => ({ ...s, mark: markId == null ? null : { id: markId, why, note, by } }));
}

const MOST = 4;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** R15: the shifts of one pump from a chosen day on. They take the place of every shift it has from that day. */
export async function setShifts(ctx: Ctx, pumpId: number, input: Record<string, unknown>) {
  need(ctx, 'setUp');
  const pump = await one(ctx.sql.query<{ id: number; name: string }>('select id, name from pump where id = $1', [pumpId]));
  if (!pump) throw new RuleError('This pump is not in the list.');
  const day = await openDay(ctx.sql), errors: Record<string, string> = {}, { closingTime } = await getSettings(ctx.sql), typed: { starts: string; ends: string }[] = [];
  // Before the station starts, the shifts count from its first day
  const from = day ? String(input.from ?? '') : null;
  if (day && !isDay(from)) errors.from = 'Choose a date.';
  else if (day && from! < day.day) errors.from = `Choose ${plainDay(day.day)} or later. Earlier days are closed.`;
  for (let i = 1; i <= MOST; i++) {
    const starts = String(input[`starts-${i}`] ?? '').trim(), ends = String(input[`ends-${i}`] ?? '').trim();
    if (!starts && !ends) continue;
    if (!TIME.test(starts)) errors[`starts-${i}`] = 'Enter a time.';
    if (!TIME.test(ends)) errors[`ends-${i}`] = 'Enter a time.';
    else if (TIME.test(starts) && ends <= starts) errors[`ends-${i}`] = 'It has to end after it starts, on the same day.';
    else if (ends > closingTime) errors[`ends-${i}`] = `The day closes at ${clock(closingTime)}, so a shift can’t end after that.`;
    else if (typed.some((s) => starts < s.ends && ends > s.starts)) errors[`starts-${i}`] = 'This overlaps with another shift.';
    typed.push({ starts, ends });
  }
  if (Object.keys(errors).length) throw new RuleError('Check the shift times.', errors);
  const old = (await shiftsFrom(ctx.sql, from ?? dayOf(ctx.now))).filter((s) => s.pumpId === pumpId);
  const kept = old.filter((s) => (s.from == null || (from != null && s.from <= from)) && typed.some((t) => t.starts === s.starts && t.ends === s.ends));
  const gone = old.filter((s) => !kept.includes(s)), added = typed.filter((t) => !kept.some((s) => t.starts === s.starts && t.ends === s.ends));
  for (const s of gone) {
    const used = from && await one(ctx.sql.query<{ day: string }>(
      `select max(d.day)::text as day from stock_day d where d.day >= $2 and (exists (select 1 from meter_entry m where m.stock_day_id = d.id and m.pump_shift_id = $1 and m.replaced_by_id is null and m.cancelled_at is null)
         or exists (select 1 from shift_mark k where k.stock_day_id = d.id and k.pump_shift_id = $1 and k.cancelled_at is null)
         or exists (select 1 from credit_slip c where c.stock_day_id = d.id and c.pump_shift_id = $1 and c.replaced_by_id is null and c.cancelled_at is null)
         or exists (select 1 from customer_payment y where y.stock_day_id = d.id and y.pump_shift_id = $1 and y.cancelled_at is null))`, [s.id, from]));
    if (used && used.day) throw new RuleError(`The shift from ${hours(s)} already has an entry for ${plainDay(used.day)}. Choose ${plainDay(addDays(used.day, 1))} or later.`, { from: 'Choose a later date.' });
    await ctx.sql.query(`update pump_shift set off_from = greatest(coalesce($2::date, '0001-01-01'), coalesce(from_day, '0001-01-01')) where id = $1`, [s.id, from]);
  }
  for (const s of kept) await ctx.sql.query('update pump_shift set off_from = null where id = $1', [s.id]);
  for (const s of added) await ctx.sql.query('insert into pump_shift (pump_id, starts, ends, from_day, set_by, set_at) values ($1, $2, $3, $4, $5, $6)', [pumpId, s.starts, s.ends, from, ctx.user.id, ctx.now]);
  const list = (shifts: { starts: string; ends: string }[]) => [...shifts].sort((a, b) => a.starts.localeCompare(b.starts)).map(hours);
  await audit(ctx, { action: 'shift times changed', subject: 'pump', id: pumpId, old: list(old), new: list(typed), summary: `${pump.name}${from ? `, from ${plainDay(from)}` : ''}: ${list(typed).join('; ') || 'no shifts'}` });
}
