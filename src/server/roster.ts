import { count, parseNumber } from '@/domain/numbers';
import { STATUS_NAMES, tally, wasHere, type Mark, type Status, type Work } from '@/domain/pay';
import { keyOf } from '@/domain/money';
import { addDays, addMonths, at, clock, dayOf, isDay, mondayOf, monthOf, plainDay, shortDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, RuleError, type Ctx } from './context';
import { hours, shiftsFrom, type Shift } from './shifts';
import { lastSentMonth, listStaff, needOpenMonth, needPerson, personOf, termsIn, worksOn, type Person } from './staff';

const runsOn = (s: Shift, day: string) => (s.from == null || s.from <= day) && (s.offFrom == null || s.offFrom > day);
/** Pump 2 and Pump 3 */
const together = (pumps: string[]) => pumps.join(' and ');
const range = (from: string, days: number) => Array.from({ length: days }, (_, i) => addDays(from, i));

// The plan (W3)

type Planned = { id: number; day: string; staffId: number; shiftId: number | null };
const planned = (sql: Sql, from: string, to: string) => sql.query<Planned>(
  'select id, day::text as day, staff_id as "staffId", pump_shift_id as "shiftId" from roster where cancelled_at is null and day between $1 and $2 order by id', [from, to]);

export type PlanCell = { day: string; field: string; staffId: number | null } | null;
export type WeekPlan = {
  monday: string; days: string[]; /** The days that can still change: their salaries are not sent */ open: boolean[];
  /** One row for each shift of a pump. A cell is null on a day without this shift. */
  shifts: { key: string; pump: string; hours: string; starts: string; ends: string; cells: PlanCell[] }[];
  /** People who work by the day */
  others: { person: Person; cells: ({ day: string; field: string; on: boolean } | null)[] }[];
  /** Everyone who works here in this week, and can take a shift */
  people: Person[];
  /** Shifts from today on that nobody has */
  empty: number;
};

export async function weekPlan(ctx: Ctx, day: string): Promise<WeekPlan> {
  need(ctx, 'manageStaff');
  const monday = mondayOf(day), days = range(monday, 7), rows = await planned(ctx.sql, monday, days[6]), sent = await lastSentMonth(ctx.sql), today = dayOf(ctx.now);
  const people = (await listStaff(ctx.sql)).filter((p) => days.some((d) => worksOn(p, d))), shifts = new Map<string, WeekPlan['shifts'][number]>();
  for (const s of await shiftsFrom(ctx.sql, monday)) {
    const key = `${s.pumpId}-${s.starts}-${s.ends}`, row = shifts.get(key) ?? { key, pump: s.pump, hours: hours(s), starts: s.starts, ends: s.ends, cells: days.map(() => null) };
    days.forEach((d, i) => { if (runsOn(s, d)) row.cells[i] = { day: d, field: `shift_${d}_${s.id}`, staffId: rows.find((r) => r.day === d && r.shiftId === s.id)?.staffId ?? null }; });
    if (row.cells.some(Boolean)) shifts.set(key, row);
  }
  const list = [...shifts.values()].sort((a, b) => a.pump.localeCompare(b.pump) || a.starts.localeCompare(b.starts));
  return {
    monday, days, open: days.map((d) => !sent || monthOf(d) > sent), shifts: list, people,
    others: people.filter((p) => !p.atPumps || rows.some((r) => r.staffId === p.id && !r.shiftId)).map((person) => ({
      person, cells: days.map((d) => (worksOn(person, d) ? { day: d, field: `day_${d}_${person.id}`, on: rows.some((r) => r.day === d && r.staffId === person.id && !r.shiftId) } : null)),
    })),
    empty: list.flatMap((r) => r.cells).filter((c) => c && c.day >= today && !c.staffId).length,
  };
}

type NewPlan = { day: string; staffId: number; shiftId: number | null };
const insertPlans = (ctx: Ctx, rows: NewPlan[]) => ctx.sql.query('insert into roster (day, staff_id, pump_shift_id, set_by, set_at) select d, s, p, $4, $5 from unnest($1::date[], $2::int[], $3::int[]) as x(d, s, p)', [rows.map((r) => r.day), rows.map((r) => r.staffId), rows.map((r) => r.shiftId), ctx.user.id, ctx.now]);
const insertPlan = (ctx: Ctx, day: string, staffId: number, shiftId: number | null) => insertPlans(ctx, [{ day, staffId, shiftId }]);
const weekName = (monday: string) => `Week of ${plainDay(monday)}`;

/** W3: takes over a whole week as it stands on the screen. Only what changed is written. */
export async function savePlan(ctx: Ctx, input: Record<string, unknown>): Promise<{ changed: number }> {
  need(ctx, 'manageStaff');
  if (!isDay(input.monday)) throw new RuleError('Choose a week.');
  const plan = await weekPlan(ctx, input.monday), rows = await planned(ctx.sql, plan.monday, plan.days[6]), errors: Record<string, string> = {}, changes: string[] = [], isOpen = (d: string) => plan.open[plan.days.indexOf(d)];
  const cancel = (find: (r: Planned) => boolean) => ctx.sql.query('update roster set cancelled_at = $2, cancelled_by = $3 where id = any($1::int[])', [rows.filter(find).map((r) => r.id), ctx.now, ctx.user.id]);
  const nameOf = new Map(plan.people.map((p) => [p.id, p.name]));
  for (const row of plan.shifts) for (const c of row.cells) {
    if (!c || !isOpen(c.day) || !(c.field in input)) continue;
    const staffId = Number(input[c.field]) || null, person = plan.people.find((p) => p.id === staffId), shiftId = Number(c.field.split('_')[2]);
    if (staffId === c.staffId) continue;
    if (staffId && (!person || !worksOn(person, c.day))) { errors[c.field] = `${person?.name ?? 'This person'} does not work here on ${plainDay(c.day)}.`; continue; }
    if (c.staffId) await cancel((r) => r.day === c.day && r.shiftId === shiftId);
    if (staffId) await insertPlan(ctx, c.day, staffId, shiftId);
    changes.push(`${shortDay(c.day)}, ${row.pump}, ${row.hours}: ${staffId ? nameOf.get(staffId) : 'nobody'}`);
  }
  for (const row of plan.others) for (const c of row.cells) {
    const on = c && input[c.field] === 'on';
    if (!c || !isOpen(c.day) || on === c.on) continue;
    if (on) await insertPlan(ctx, c.day, row.person.id, null); else await cancel((r) => r.day === c.day && r.staffId === row.person.id && !r.shiftId);
    changes.push(`${shortDay(c.day)}: ${row.person.name} ${on ? 'works' : 'is off'}`);
  }
  if (Object.keys(errors).length) throw new RuleError(Object.values(errors)[0], errors);
  if (changes.length) await audit(ctx, { action: 'shifts planned', subject: 'roster', new: changes, summary: `${weekName(plan.monday)}: ${count(changes.length, 'changes')}` });
  return { changed: changes.length };
}

/** What is still empty in a week and has someone in the other one */
function emptyIn(plan: WeekPlan, like: WeekPlan): NewPlan[] {
  const rows: NewPlan[] = [];
  for (const row of plan.shifts) for (const [i, c] of row.cells.entries()) {
    const staffId = like.shifts.find((r) => r.key === row.key)?.cells[i]?.staffId, person = plan.people.find((p) => p.id === staffId);
    if (c && !c.staffId && plan.open[i] && person && worksOn(person, c.day)) rows.push({ day: c.day, staffId: person.id, shiftId: Number(c.field.split('_')[2]) });
  }
  for (const row of plan.others) for (const [i, c] of row.cells.entries()) {
    if (c && !c.on && plan.open[i] && like.others.find((o) => o.person.id === row.person.id)?.cells[i]?.on) rows.push({ day: c.day, staffId: row.person.id, shiftId: null });
  }
  return rows;
}

/** W3: fills what is still empty in a week from the week before it */
export async function copyWeek(ctx: Ctx, value: unknown): Promise<{ filled: number }> {
  need(ctx, 'manageStaff');
  if (!isDay(value)) throw new RuleError('Choose a week.');
  const plan = await weekPlan(ctx, value), rows = emptyIn(plan, await weekPlan(ctx, addDays(plan.monday, -7)));
  if (!rows.length) throw new RuleError('There is nothing to copy from the week before.');
  await insertPlans(ctx, rows);
  await audit(ctx, { action: 'shifts copied from the week before', subject: 'roster', new: rows.length, summary: `${weekName(plan.monday)}: ${count(rows.length, 'shifts')}` });
  return { filled: rows.length };
}

export const REPEAT_WEEKS = [1, 4, 8, 12];
/** W3: the same plan for the weeks after this one, for a plan that stays as it is for a long time. Shifts that already have someone are left alone. */
export async function repeatWeek(ctx: Ctx, input: Record<string, unknown>): Promise<{ filled: number; upTo: string }> {
  need(ctx, 'manageStaff');
  const weeks = Number(input.weeks);
  if (!isDay(input.monday)) throw new RuleError('Choose a week.');
  if (!REPEAT_WEEKS.includes(weeks)) throw new RuleError('Choose for how long.', { weeks: 'Choose for how long.' });
  const like = await weekPlan(ctx, input.monday), rows: NewPlan[] = [], upTo = addDays(like.monday, weeks * 7 + 6);
  for (let n = 1; n <= weeks; n++) rows.push(...emptyIn(await weekPlan(ctx, addDays(like.monday, n * 7)), like));
  if (!rows.length) throw new RuleError('There is nothing to fill in. This week has no plan yet, or the weeks after it are already planned.');
  await insertPlans(ctx, rows);
  await audit(ctx, { action: 'shifts repeated', subject: 'roster', new: rows.length, summary: `${weekName(like.monday)}, up to ${plainDay(upTo)}: ${count(rows.length, 'shifts')}` });
  return { filled: rows.length, upTo };
}

/** The account of the person who is planned for each shift of a day, by keyOf(). For the money of a shift that nobody has read as an operator. */
export async function plannedUsers(sql: Sql, day: string): Promise<Map<string, number>> {
  const rows = await sql.query<{ pumpId: number; shiftId: number; userId: number }>(
    `select x.pump_id as "pumpId", x.id as "shiftId", s.user_id as "userId" from roster r join pump_shift x on x.id = r.pump_shift_id join staff s on s.id = r.staff_id where r.cancelled_at is null and s.user_id is not null and r.day = $1`, [day]);
  return new Map(rows.map((r) => [keyOf(r.pumpId, r.shiftId), r.userId]));
}

// Attendance (W4)

type Row = Mark & { id: number; staffId: number; place: string | null };
const ROW = `select id, staff_id as "staffId", day::text as day, starts, ends, place, status, overtime_hours::float8 as overtime from attendance where replaced_by_id is null and cancelled_at is null`;
/** Everything that is marked from one day to another */
export const marksBetween = (sql: Sql, from: string, to: string, staffId: number | null = null) => sql.query<Row>(`${ROW} and day between $1 and $2 and ($3::int is null or staff_id = $3) order by day, starts nulls first, staff_id`, [from, to, staffId]);

/** One shift of one person on one day */
export type Turn = {
  /** Names the fields of the form */
  key: string; staffId: number; name: string; job: string; starts: string | null; ends: string | null;
  /** Pump 2 and Pump 3, 7:00 AM to 11:00 AM, or Whole day */
  what: string; place: string | null; planned: boolean;
  /** What is on record, or null */
  status: Status | null; overtime: number;
  /** What the form starts with */
  suggest: Status | null; hint: string | null;
  /** Its time has come */
  begun: boolean;
  /** Whether the owner has set paid leave, and pay for overtime, for this person */
  leave: boolean; overtimePaid: boolean;
};
const whatOf = (place: string | null, starts: string | null, ends: string | null) => (starts ? `${place ? `${place}, ` : ''}${hours({ starts, ends: ends! })}` : 'Whole day');
const turnKey = (staffId: number, starts: string | null) => `${staffId}_${starts?.replace(':', '') ?? 'day'}`;

/** The shifts of a day that a person can be marked for: one for each time, with the pumps that run then */
export async function timesOn(sql: Sql, day: string): Promise<{ value: string; text: string; starts: string | null; ends: string | null; place: string | null }[]> {
  const shifts = (await shiftsFrom(sql, day)).filter((s) => runsOn(s, day)), times = Map.groupBy(shifts, (s) => `${s.starts}-${s.ends}`);
  return [...[...times].map(([value, list]) => ({ value, starts: list[0].starts, ends: list[0].ends, place: together(list.map((s) => s.pump)) })).sort((a, b) => a.value.localeCompare(b.value)), { value: 'day', starts: null, ends: null, place: null }]
    .map((t) => ({ ...t, text: whatOf(t.place, t.starts, t.ends) }));
}

/** W4: who was planned, who is marked, and who handed over the money of a shift without being planned for it */
export async function attendanceOn(ctx: Ctx, day: string): Promise<Turn[]> {
  need(ctx, 'manageStaff');
  const { sql, now } = ctx, people = new Map((await listStaff(sql)).map((p) => [p.id, p])), shifts = new Map((await shiftsFrom(sql, day)).filter((s) => runsOn(s, day)).map((s) => [s.id, s])), marks = await marksBetween(sql, day, day), terms = await termsIn(sql, monthOf(day)), turns = new Map<string, Turn>();
  const put = (staffId: number, starts: string | null, ends: string | null, pumps: string[], more: Partial<Turn>) => {
    const p = people.get(staffId)!, key = turnKey(staffId, starts), place = pumps.length ? together(pumps) : null, mark = marks.find((m) => m.staffId === staffId && m.starts === starts);
    if (!turns.has(key)) turns.set(key, { key, staffId, name: p.name, job: p.job, starts, ends, place, what: whatOf(place, starts, ends), planned: false, status: mark?.status ?? null, overtime: mark?.overtime ?? 0, suggest: 'present', hint: null, begun: now >= at(day, starts ?? '00:00'), leave: !!terms.get(staffId)?.leaveDays || mark?.status === 'leave', overtimePaid: !!terms.get(staffId)?.overtimeRate || !!mark?.overtime, ...more });
  };
  const rows = (await planned(sql, day, day)).filter((r) => !r.shiftId || shifts.has(r.shiftId));
  const handed = await sql.query<{ staffId: number; shiftId: number }>(
    `select p.id as "staffId", s.pump_shift_id as "shiftId" from handover h join handover_shift s on s.handover_id = h.id join stock_day d on d.id = h.stock_day_id join staff p on p.user_id = h.operator_id where h.cancelled_at is null and s.pump_shift_id is not null and d.day = $1 order by s.id`, [day]);
  const byTime = (list: { staffId: number; shiftId: number | null }[]) => Map.groupBy(list.filter((r) => r.shiftId && shifts.has(r.shiftId)), (r) => turnKey(r.staffId, shifts.get(r.shiftId!)!.starts));
  for (const list of byTime(rows).values()) {
    const mine = list.map((r) => shifts.get(r.shiftId!)!).sort((a, b) => a.pumpId - b.pumpId), others = handed.filter((h) => mine.some((s) => s.id === h.shiftId)), someone = others.length > 0 && !others.some((h) => h.staffId === list[0].staffId);
    put(list[0].staffId, mine[0].starts, mine[0].ends, mine.map((s) => s.pump), { planned: true, ...(someone ? { suggest: null, hint: `${people.get(others[0].staffId)!.name} handed over the money of this shift.` } : {}) });
  }
  for (const r of rows) if (!r.shiftId) put(r.staffId, null, null, [], { planned: true });
  for (const m of marks) put(m.staffId, m.starts, m.ends, m.place ? [m.place] : [], {});
  for (const list of byTime(handed).values()) { const mine = list.map((r) => shifts.get(r.shiftId!)!); put(list[0].staffId, mine[0].starts, mine[0].ends, mine.map((s) => s.pump), { suggest: null, hint: 'Not in the plan, but handed over the money of this shift.' }); }
  return [...turns.values()].sort((a, b) => (a.starts ?? '').localeCompare(b.starts ?? '') || a.name.localeCompare(b.name));
}

const MOST_OVERTIME = 16;
function overtimeOf(raw: unknown, status: Status, field: string, errors: Record<string, string>): number {
  const v = String(raw ?? '').trim() ? parseNumber(raw) : 0;
  if (v == null || v > MOST_OVERTIME) errors[field] = `Enter the hours, up to ${MOST_OVERTIME}.`;
  else if (v && !wasHere(status)) errors[field] = 'Only for someone who was at work.';
  return v ?? 0;
}

async function put(ctx: Ctx, day: string, t: Pick<Turn, 'staffId' | 'starts' | 'ends' | 'place'>, status: Status, overtime: number) {
  const [old] = await ctx.sql.query<{ id: number }>('update attendance set replaced_by_id = id where staff_id = $1 and day = $2 and starts is not distinct from $3 and replaced_by_id is null and cancelled_at is null returning id', [t.staffId, day, t.starts]);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into attendance (staff_id, day, starts, ends, place, status, overtime_hours, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id', [t.staffId, day, t.starts, t.ends, t.place, status, overtime, ctx.user.id, ctx.now]);
  if (old) await ctx.sql.query('update attendance set replaced_by_id = $2 where id = $1', [old.id, id]);
}

/** W14: paid leave in the year of a day, next to what the person gets. left is null while the owner has not set it. */
export async function leaveOf(sql: Sql, staffId: number, day: string): Promise<{ used: number; left: number | null }> {
  const year = day.slice(0, 4), used = tally(await marksBetween(sql, `${year}-01-01`, `${year}-12-31`, staffId)).leaveDays, terms = (await termsIn(sql, monthOf(day))).get(staffId);
  return { used, left: terms ? Math.round((terms.leaveDays - used) * 100) / 100 : null };
}
async function checkLeave(ctx: Ctx, day: string, list: { staffId: number; name: string; field: string }[]) {
  const errors: Record<string, string> = {};
  for (const p of list) { const { left } = await leaveOf(ctx.sql, p.staffId, day); if (left != null && left < 0) errors[p.field] = `${p.name} has no paid leave left this year.`; }
  if (Object.keys(errors).length) throw new RuleError(`${Object.values(errors).join(' ')} Choose something else, or ask the owner to give more days.`, errors);
}

const words = (name: string, what: string, status: Status, overtime: number) => `${name}, ${what}: ${STATUS_NAMES[status].toLowerCase()}${overtime ? `, ${count(overtime, 'hours')} overtime` : ''}`;

/** W4: takes over the attendance of a day as it stands on the screen. Shifts that have not begun yet are left out. */
export async function saveAttendance(ctx: Ctx, input: Record<string, unknown>): Promise<{ day: string; saved: number }> {
  need(ctx, 'manageStaff');
  const day = String(input.day ?? '');
  if (!isDay(day) || day > dayOf(ctx.now)) throw new RuleError('Choose today or an earlier day.');
  await needOpenMonth(ctx.sql, day);
  const errors: Record<string, string> = {}, changes: string[] = [], onLeave: { staffId: number; name: string; field: string }[] = [];
  for (const t of (await attendanceOn(ctx, day)).filter((x) => x.begun)) {
    const field = `status-${t.key}`, raw = String(input[field] ?? ''), over = `overtime-${t.key}`;
    if (!(field in input)) continue;
    // Someone who is not in the plan can be left out, or taken out again
    if (raw === 'none' && !t.planned) {
      if (t.status) { await ctx.sql.query('update attendance set cancelled_at = $4, cancelled_by = $5 where staff_id = $1 and day = $2 and starts is not distinct from $3 and replaced_by_id is null and cancelled_at is null', [t.staffId, day, t.starts, ctx.now, ctx.user.id]); changes.push(`${t.name}, ${t.what}: taken out`); }
      continue;
    }
    if (!Object.hasOwn(STATUS_NAMES, raw)) { errors[field] = 'Choose one.'; continue; }
    const status = raw as Status, overtime = over in input ? overtimeOf(input[over], status, over, errors) : wasHere(status) ? t.overtime : 0;
    if (status === 'cover' && t.planned) { errors[field] = 'This is their own shift in the plan.'; continue; }
    if (status === t.status && overtime === t.overtime) continue;
    if (over in errors) continue;
    await put(ctx, day, t, status, overtime);
    if (status === 'leave') onLeave.push({ staffId: t.staffId, name: t.name, field });
    changes.push(words(t.name, t.what, status, overtime));
  }
  if (Object.keys(errors).length) throw new RuleError('Check the attendance.', errors);
  await checkLeave(ctx, day, onLeave);
  if (changes.length) await audit(ctx, { action: 'attendance marked', subject: 'attendance', new: changes, summary: `${shortDay(day)}: ${changes.length === 1 ? changes[0] : `${changes.length} shifts`}` });
  return { day, saved: changes.length };
}

/** W4: someone who was not in the plan, or whose shift someone else took */
export async function addAttendance(ctx: Ctx, input: Record<string, unknown>): Promise<{ name: string; day: string }> {
  need(ctx, 'manageStaff');
  const day = String(input.day ?? ''), errors: Record<string, string> = {}, person = (await listStaff(ctx.sql)).find((p) => p.id === Number(input.staffId)), status = String(input.status ?? '') as Status;
  if (!isDay(day) || day > dayOf(ctx.now)) throw new RuleError('Choose today or an earlier day.');
  await needOpenMonth(ctx.sql, day);
  const time = (await timesOn(ctx.sql, day)).find((t) => t.value === input.time);
  if (!person) errors.staffId = 'Choose a person.'; else if (!worksOn(person, day)) errors.staffId = `${person.name} does not work here on ${plainDay(day)}.`;
  if (!time) errors.time = 'Choose a shift.'; else if (time.starts && ctx.now < at(day, time.starts)) errors.time = `This shift starts at ${clock(time.starts)}.`;
  if (!Object.hasOwn(STATUS_NAMES, status)) errors.status = 'Choose one.';
  const overtime = overtimeOf(input.overtime, status, 'overtime', errors);
  if (person && time && (await attendanceOn(ctx, day)).some((t) => t.staffId === person.id && t.starts === time.starts && (t.planned || t.status))) errors.staffId = `${person.name} is already in the list for this shift.`;
  if (Object.keys(errors).length) throw new RuleError('Some details are missing or wrong.', errors);
  await put(ctx, day, { staffId: person!.id, starts: time!.starts, ends: time!.ends, place: time!.place }, status, overtime);
  if (status === 'leave') await checkLeave(ctx, day, [{ staffId: person!.id, name: person!.name, field: 'status' }]);
  await audit(ctx, { action: 'attendance marked', subject: 'attendance', new: [words(person!.name, time!.text, status, overtime)], summary: `${shortDay(day)}: ${words(person!.name, time!.text, status, overtime)}` });
  return { name: person!.name, day };
}

/** Days before a day on which someone was planned and is not marked yet. Without a first day, only those whose salaries are not sent, because the others can’t change. */
export async function unmarkedDays(sql: Sql, before: string, from: string | null = null): Promise<string[]> {
  return (await sql.query<{ day: string }>(
    `select distinct r.day::text as day from roster r left join pump_shift x on x.id = r.pump_shift_id
     where r.cancelled_at is null and r.day < $2 and r.day >= coalesce($1::date, (select (max(month) + interval '1 month')::date from salary_run where cancelled_at is null), r.day) and (x.id is null or ((x.from_day is null or x.from_day <= r.day) and (x.off_from is null or x.off_from > r.day)))
       and not exists (select 1 from attendance a where a.staff_id = r.staff_id and a.day = r.day and a.starts is not distinct from x.starts and a.replaced_by_id is null and a.cancelled_at is null) order by 1`, [from, before])).map((r) => r.day);
}

// What a person sees of their own work (W13)

export type OwnWork = { person: Person; shifts: { day: string; what: string }[]; month: Work; leave: { used: number; left: number | null } };
const AHEAD = 14;
export async function ownWork(ctx: Ctx): Promise<OwnWork | null> {
  need(ctx, 'seeOwnWork');
  const person = await personOf(ctx.sql, ctx.user.id), today = dayOf(ctx.now);
  if (!person) return null;
  const month = monthOf(today), shifts = new Map((await shiftsFrom(ctx.sql, today)).map((s) => [s.id, s]));
  const mine = (await planned(ctx.sql, today, addDays(today, AHEAD - 1))).filter((r) => r.staffId === person.id && (!r.shiftId || (shifts.has(r.shiftId) && runsOn(shifts.get(r.shiftId)!, r.day))));
  const turns = [...Map.groupBy(mine, (r) => `${r.day}_${r.shiftId ? shifts.get(r.shiftId)!.starts : ''}`)].sort(([a], [b]) => a.localeCompare(b)).map(([, list]) => {
    const own = list.flatMap((r) => (r.shiftId ? [shifts.get(r.shiftId)!] : [])).sort((a, b) => a.pumpId - b.pumpId);
    return { day: list[0].day, what: whatOf(together(own.map((s) => s.pump)), own[0]?.starts ?? null, own[0]?.ends ?? null) };
  });
  return { person, shifts: turns, month: tally(await marksBetween(ctx.sql, month, addDays(addMonths(month, 1), -1), person.id)), leave: await leaveOf(ctx.sql, person.id, today) };
}

/** For the page of one person */
export async function workOf(ctx: Ctx, staffId: number, month: string): Promise<{ marks: Row[]; work: Work; leave: { used: number; left: number | null } }> {
  need(ctx, 'manageStaff');
  await needPerson(ctx.sql, staffId);
  const marks = await marksBetween(ctx.sql, month, addDays(addMonths(month, 1), -1), staffId);
  return { marks, work: tally(marks), leave: await leaveOf(ctx.sql, staffId, dayOf(ctx.now)) };
}
export const markText = (m: Pick<Row, 'place' | 'starts' | 'ends'>) => whatOf(m.place, m.starts, m.ends);
