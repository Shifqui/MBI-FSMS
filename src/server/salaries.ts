import { PAY_METHODS } from '@/domain/credit';
import { money, parseNumber, round2 } from '@/domain/numbers';
import { partOfMonth, salary, tally, type PayKind, type Salary, type Work } from '@/domain/pay';
import { can } from '@/domain/roles';
import { addDays, addMonths, dayOf, isDay, isMonth, monthEnd, monthName, monthOf, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { marksBetween, unmarkedDays } from './roster';
import { getSettings } from './settings';
import { closedMoney, type DayMoney } from './money';
import type { Day } from './station';
import { lastSentMonth, listStaff, needOpenMonth, needPerson, personOf, termsIn, worksOn, type Person } from './staff';

const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// Advances (W9)

export type Advance = { id: number; staffId: number; name: string; rupees: number; givenOn: string; note: string | null; status: 'waiting' | 'approved' | 'refused'; /** Why the manager can’t give it alone */ why: string | null; enteredBy: string; enteredAt: Date; /** False for one that needed no approval, or was not decided yet */ decided: boolean; method: AdvanceMethod };
/** E7: in cash, it comes out of the cash in hand */
type AdvanceMethod = Exclude<keyof typeof PAY_METHODS, 'card'>;
const ADVANCE = `select a.id, a.staff_id as "staffId", s.name, a.rupees::float8 as rupees, a.given_on::text as "givenOn", a.note, a.status, a.why, u.name as "enteredBy", a.entered_at as "enteredAt", a.decided_by is not null as decided, a.method
  from salary_advance a join staff s on s.id = a.staff_id join app_user u on u.id = a.entered_by where a.cancelled_at is null`;

export async function waitingAdvances(ctx: Ctx): Promise<Advance[]> { need(ctx, 'manageStaff'); return ctx.sql.query<Advance>(`${ADVANCE} and a.status = 'waiting' order by a.id`); }
export async function advancesOf(ctx: Ctx, staffId: number): Promise<Advance[]> { need(ctx, 'manageStaff'); return ctx.sql.query<Advance>(`${ADVANCE} and a.staff_id = $1 order by a.given_on desc, a.id desc`, [staffId]); }

/** What each person still has to pay back: approved advances up to a day, minus what salaries already took off */
async function advancesLeft(sql: Sql, upTo: string): Promise<Map<number, number>> {
  const rows = await sql.query<{ id: number; rupees: number }>(
    `select staff_id as id, sum(rupees)::float8 as rupees from (select staff_id, rupees from salary_advance where status = 'approved' and cancelled_at is null and given_on <= $1
       union all select l.staff_id, -l.advance from salary_line l join salary_run r on r.id = l.run_id where r.cancelled_at is null) x group by staff_id`, [upTo]);
  return new Map(rows.map((r) => [r.id, Math.max(0, round2(r.rupees))]));
}
export const advanceLeft = async (sql: Sql, staffId: number, day: string) => (await advancesLeft(sql, day)).get(staffId) ?? 0;

export type Room = { staffId: number; name: string; /** Given in this month, also what still waits for the owner */ taken: number; /** What is left of the salary of this month */ salaryLeft: number; /** What the manager can give without the owner */ alone: number };

/** W9: what each person has taken in the month of a day, and how much more they can take. Nobody without pay is in it. */
export async function advanceRooms(ctx: Ctx, day: string): Promise<Room[]> {
  need(ctx, 'manageStaff');
  const month = monthOf(day), end = monthEnd(month), { advanceLimit } = await getSettings(ctx.sql), lastDay = addDays(month, advanceLimit.days - 1), m = await salaryMonth(ctx, month), left = await advancesLeft(ctx.sql, end), due = await dueMonth(ctx);
  const given = await ctx.sql.query<{ staffId: number; day: string; rupees: number; waiting: boolean }>(
    `select staff_id as "staffId", given_on::text as day, rupees::float8 as rupees, status = 'waiting' as waiting from salary_advance where cancelled_at is null and status <> 'refused' and given_on between $1 and $2`, [month, end]);
  return m.lines.map((l) => {
    const mine = given.filter((g) => g.staffId === l.staffId), sum = (list: typeof given) => round2(list.reduce((a, g) => a + g.rupees, 0));
    // While the salaries of an earlier month are not sent, its advances still come off that month
    const earlier = due && due < month ? 0 : round2((left.get(l.staffId) ?? 0) - sum(mine.filter((g) => !g.waiting)));
    const salaryLeft = m.run ? 0 : Math.max(0, round2(l.net + l.advance - earlier - sum(mine))), early = day <= lastDay ? Math.max(0, round2(advanceLimit.rupees - sum(mine.filter((g) => g.day <= lastDay)))) : Infinity;
    return { staffId: l.staffId, name: l.name, taken: sum(mine), salaryLeft, alone: Math.min(salaryLeft, early) };
  });
}

/** W9: the manager gives an advance within the limits. Anything above them waits for the owner. What the owner enters is approved. */
export async function enterAdvance(ctx: Ctx, input: Record<string, unknown>): Promise<{ name: string; rupees: number; why: string | null }> {
  need(ctx, 'manageStaff');
  const p = await needPerson(ctx.sql, Number(input.staffId) || 0), errors: Record<string, string> = {}, rupees = parseNumber(input.rupees), givenOn = String(input.givenOn ?? ''), note = String(input.note ?? '').trim().slice(0, 200) || null, isOwner = can(ctx.user.role, 'approve'), method = String(input.method ?? 'cash') as AdvanceMethod;
  if (!rupees) errors.rupees = 'Enter the amount.';
  if (!['cash', 'cheque', 'bank'].includes(method)) errors.method = 'Choose how it was given.';
  if (!isDay(givenOn)) errors.givenOn = 'Choose a date.'; else if (givenOn > dayOf(ctx.now)) errors.givenOn = 'This date is in the future.'; else if (!worksOn(p, givenOn)) errors.givenOn = `${p.name} does not work here on this day.`;
  if (Object.keys(errors).length) throw new RuleError('Check the advance.', errors);
  const room = isOwner ? null : (await advanceRooms(ctx, givenOn)).find((r) => r.staffId === p.id), { advanceLimit } = await getSettings(ctx.sql);
  const why = isOwner || (room && rupees! <= room.alone) ? null : !room ? 'The pay is not set yet.' : rupees! > room.salaryLeft ? `${room.salaryLeft ? `Only ${money(room.salaryLeft)}` : 'Nothing'} is left of the salary for ${monthName(monthOf(givenOn))}, so this is paid out of a later one.`
    : `This is more than ${money(advanceLimit.rupees)} in the first ${advanceLimit.days} days of the month.`;
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into salary_advance (staff_id, rupees, given_on, note, status, why, entered_by, entered_at, decided_by, decided_at, method) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id',
    [p.id, rupees, givenOn, note, why ? 'waiting' : 'approved', why, ctx.user.id, ctx.now, isOwner ? ctx.user.id : null, isOwner ? ctx.now : null, method]);
  await audit(ctx, { action: why ? 'salary advance sent to the owner' : 'salary advance entered', subject: 'salary_advance', id, new: rupees, reason: note, approvedBy: isOwner ? ctx.user.id : null, summary: `${p.name}, ${plainDay(givenOn)}: ${money(rupees!)}, ${PAY_METHODS[method].toLowerCase()}${why ? `. ${why}` : ''}` });
  return { name: p.name, rupees: rupees!, why };
}

const needAdvance = async (ctx: Ctx, id: number) => {
  const a = await one(ctx.sql.query<Advance>(`${ADVANCE} and a.id = $1`, [id]));
  if (!a) throw new RuleError('This advance has already been taken out. Load the page again.');
  return a;
};

export const managerCanUndo = (a: Advance, now: Date) => a.status === 'waiting' || (a.status === 'approved' && !a.decided && dayOf(a.enteredAt) === dayOf(now));

export async function decideAdvance(ctx: Ctx, id: number, approve: boolean) {
  need(ctx, 'approve');
  const a = await needAdvance(ctx, id);
  if (a.status !== 'waiting') throw new RuleError('This advance has already been decided.');
  await ctx.sql.query('update salary_advance set status = $2, decided_by = $3, decided_at = $4 where id = $1', [id, approve ? 'approved' : 'refused', ctx.user.id, ctx.now]);
  await audit(ctx, { action: `salary advance ${approve ? 'approved' : 'refused'}`, subject: 'salary_advance', id, new: a.rupees, approvedBy: approve ? ctx.user.id : null, summary: `${a.name}, ${plainDay(a.givenOn)}: ${money(a.rupees)}, entered by ${a.enteredBy}` });
}

/** Entered wrong: the manager takes it out while it waits, or on the same day when it needed no approval. The owner can until a salary has taken it off. */
export async function cancelAdvance(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'manageStaff');
  const reason = text(why, 'reason', 'Write why it is taken out.'), a = await needAdvance(ctx, id);
  if (a.status === 'refused') throw new RuleError('This advance was refused, so it does not count.');
  if (a.status === 'approved' && !can(ctx.user.role, 'approve') && !managerCanUndo(a, ctx.now)) throw new RuleError(`${a.decided ? 'The owner has approved this advance' : 'This advance was entered on an earlier day'}. Only the owner can take it out.`);
  if (a.status === 'approved' && (await advanceLeft(ctx.sql, a.staffId, '9999-12-31')) < a.rupees) throw new RuleError('A salary has already taken off this advance, or a part of it. Take that month’s salaries back first.');
  await ctx.sql.query('update salary_advance set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1', [id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: 'salary advance taken out', subject: 'salary_advance', id, old: a.rupees, reason, summary: `${a.name}, ${plainDay(a.givenOn)}: ${money(a.rupees)}` });
}

// Extra lines (W8)

export type Extra = { id: number; staffId: number; month: string; rupees: number; reason: string };
const extrasIn = (sql: Sql, month: string) => sql.query<Extra>('select id, staff_id as "staffId", month::text as month, rupees::float8 as rupees, reason from salary_extra where cancelled_at is null and month = $1 order by id', [month]);

/** W8: a bonus, or something that is taken off */
export async function addExtra(ctx: Ctx, input: Record<string, unknown>): Promise<{ name: string }> {
  need(ctx, 'manageStaff');
  const month = String(input.month ?? ''), p = await needPerson(ctx.sql, Number(input.staffId) || 0), errors: Record<string, string> = {}, v = parseNumber(input.rupees), reason = String(input.reason ?? '').trim();
  if (!isMonth(month) || month > monthOf(dayOf(ctx.now))) throw new RuleError('Choose a month.');
  if (!worksIn(p, month)) errors.staffId = `${p.name} did not work here in ${monthName(month)}.`;
  if (!v) errors.rupees = 'Enter the amount.';
  if (input.direction !== 'plus' && input.direction !== 'minus') errors.direction = 'Choose one.';
  if (!reason) errors.reason = 'Write what it is for. It is printed on the salary slip.'; else if (reason.length > 80) errors.reason = 'Use 80 characters or fewer.';
  if (Object.keys(errors).length) throw new RuleError('Some details are missing or wrong.', errors);
  await needOpenMonth(ctx.sql, month);
  const rupees = input.direction === 'plus' ? v! : -v!;
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into salary_extra (staff_id, month, rupees, reason, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6) returning id', [p.id, month, rupees, reason, ctx.user.id, ctx.now]);
  await audit(ctx, { action: rupees > 0 ? 'added to a salary' : 'taken off a salary', subject: 'salary_extra', id, new: rupees, reason, summary: `${p.name}, ${monthName(month)}: ${money(rupees)}` });
  return { name: p.name };
}

export async function cancelExtra(ctx: Ctx, id: number) {
  need(ctx, 'manageStaff');
  const x = await one(ctx.sql.query<Extra & { name: string }>('select e.id, e.month::text as month, e.rupees::float8 as rupees, e.reason, s.name from salary_extra e join staff s on s.id = e.staff_id where e.id = $1 and e.cancelled_at is null', [id]));
  if (!x) throw new RuleError('This has already been taken out.');
  await needOpenMonth(ctx.sql, x.month);
  await ctx.sql.query('update salary_extra set cancelled_at = $2, cancelled_by = $3 where id = $1', [id, ctx.now, ctx.user.id]);
  await audit(ctx, { action: 'extra line taken out', subject: 'salary_extra', id, old: x.rupees, reason: x.reason, summary: `${x.name}, ${monthName(x.month)}: ${money(x.rupees)}` });
}

// The salaries of a month

const worksIn = (p: Person, month: string) => p.startedOn <= monthEnd(month) && (!p.leftOn || p.leftOn >= month);

export type SalaryPayment = { id: number; method: Exclude<keyof typeof PAY_METHODS, 'card'>; reference: string | null; paidOn: string; enteredBy: string; enteredAt: Date };
export type Line = Salary & Work & {
  /** Null until the salaries are sent */
  id: number | null; staffId: number; name: string; job: string; epfNo: string | null; kind: PayKind; rate: number; overtimeRate: number; /** For each day the person comes, for refreshments */ dayRate: number; extras: Extra[]; payment: SalaryPayment | null;
};
export type Run = { id: number; month: string; sentBy: string; sentAt: Date; approvedBy: string | null; approvedAt: Date | null };
export type Month = {
  month: string; run: Run | null; lines: Line[];
  /** What stands in the way of sending them. Empty once they are sent. */
  blockers: string[];
  /** Why they were taken back or sent back last, while they are not sent again */
  back: { by: string; reason: string } | null;
};

const RUN = `select r.id, r.month::text as month, s.name as "sentBy", r.sent_at as "sentAt", a.name as "approvedBy", r.approved_at as "approvedAt" from salary_run r join app_user s on s.id = r.sent_by left join app_user a on a.id = r.approved_by where r.cancelled_at is null`;
export async function waitingRun(ctx: Ctx): Promise<Run | null> { need(ctx, 'manageStaff'); return one(ctx.sql.query<Run>(`${RUN} and r.approved_at is null order by r.month limit 1`)); }

const NUMBERS = { rate: 'rate', days: 'days', shifts: 'shifts', leaveDays: 'leave_days', leaveShifts: 'leave_shifts', absentDays: 'absent_days', coverDays: 'cover_days', presentDays: 'present_days', overtimeHours: 'overtime_hours', overtimeRate: 'overtime_rate', dayRate: 'day_rate', base: 'base', allowance: 'allowance', cover: 'cover', overtime: 'overtime', dayAllowance: 'day_allowance',
  plus: 'plus', minus: 'minus', epfBase: 'epf_base', epfStaff: 'epf_staff', epfStation: 'epf_station', etf: 'etf', short: 'short', advance: 'advance', net: 'net' } as const;

type SavedLine = Omit<Line, 'extras' | 'payment'> & { month: string; payId: number | null; method: SalaryPayment['method']; reference: string | null; paidOn: string; paidBy: string; paidAt: Date };
async function savedLines(sql: Sql, where: string, params: unknown[]): Promise<(Line & { month: string })[]> {
  const rows = await sql.query<SavedLine>(
    `select l.id, l.staff_id as "staffId", s.name, l.job, s.epf_no as "epfNo", l.kind, r.month::text as month, ${Object.entries(NUMBERS).map(([k, c]) => `l.${c}::float8 as "${k}"`).join(', ')},
       p.id as "payId", p.method, p.reference, p.paid_on::text as "paidOn", u.name as "paidBy", p.entered_at as "paidAt"
     from salary_line l join salary_run r on r.id = l.run_id join staff s on s.id = l.staff_id left join salary_payment p on p.salary_line_id = l.id and p.cancelled_at is null left join app_user u on u.id = p.entered_by
     where r.cancelled_at is null and ${where} order by r.month desc, s.at_pumps desc, lower(s.name)`, params);
  const extras = new Map<string, Extra[]>();
  for (const m of new Set(rows.map((r) => r.month))) extras.set(m, await extrasIn(sql, m));
  return rows.map(({ payId, method, reference, paidOn, paidBy, paidAt, ...l }) => ({ ...l, extras: extras.get(l.month)!.filter((x) => x.staffId === l.staffId), payment: payId == null ? null : { id: payId, method, reference, paidOn, enteredBy: paidBy, enteredAt: paidAt } }));
}

/** The salaries as they are now: worked out from the attendance until they are sent, and as they were sent after that */
export async function salaryMonth(ctx: Ctx, month: string): Promise<Month> {
  need(ctx, 'manageStaff');
  const { sql } = ctx, run = await one(sql.query<Run>(`${RUN} and r.month = $1`, [month]));
  if (run) return { month, run, lines: await savedLines(sql, 'l.run_id = $1', [run.id]), blockers: [], back: null };
  const end = monthEnd(month), people = (await listStaff(sql)).filter((p) => worksIn(p, month)), terms = await termsIn(sql, month), marks = Map.groupBy(await marksBetween(sql, month, end), (m) => m.staffId), extras = await extrasIn(sql, month), left = await advancesLeft(sql, end), { payRules, shortFromSalary, moneyLimit } = await getSettings(sql), shorts = shortFromSalary ? await shortsLeft(ctx, month, moneyLimit) : new Map<number, number>();
  const lines = people.filter((p) => terms.has(p.id)).map((p): Line => {
    const t = terms.get(p.id)!, work = tally(marks.get(p.id) ?? []), mine = extras.filter((x) => x.staffId === p.id), sum = (sign: 1 | -1) => round2(mine.reduce((a, x) => a + Math.max(0, x.rupees * sign), 0));
    const s = salary({ pay: t, work, part: partOfMonth(month, p.startedOn, p.leftOn), plus: sum(1), minus: sum(-1), short: shorts.get(p.id) ?? 0, owed: left.get(p.id) ?? 0, rules: payRules });
    return { ...work, ...s, id: null, staffId: p.id, name: p.name, job: p.job, epfNo: p.epfNo, kind: t.kind, rate: t.rupees, overtimeRate: t.overtimeRate, dayRate: t.dayAllowance, extras: mine, payment: null };
  });
  const back = await one(sql.query<{ by: string; reason: string }>('select u.name as by, r.cancel_reason as reason from salary_run r join app_user u on u.id = r.cancelled_by where r.month = $1 and r.cancelled_at is not null order by r.id desc limit 1', [month]));
  return { month, run: null, lines, blockers: await blockers(ctx, month, people, new Set(terms.keys()), lines, shortFromSalary), back };
}

/** W15: what each operator was short on closed days. A shift that is short by more than the limit counts in full, and any other counts for nothing. Less than a rupee is rounding. Shifts of two people that can only be checked together belong to neither. */
export function shortOf(days: (Pick<DayMoney, 'checks'> & { limit: number })[]): Map<number, number> {
  const short = new Map<number, number>();
  for (const d of days) for (const c of d.checks) {
    const who = [...new Set(c.handovers.map((h) => h.operatorId))], missing = -(c.difference ?? 0);
    if (missing >= 1 && missing > d.limit && who.length === 1) short.set(who[0], round2((short.get(who[0]) ?? 0) + missing));
  }
  return short;
}

/** B7: what the salaries of a month cost the station, with its EPF and ETF, before advances and money short. byMonth: for the people who are paid by the month. */
export async function salaryCost(ctx: Ctx, month: string): Promise<{ sent: boolean; byMonth: number; byWork: number }> {
  const { run, lines } = await salaryMonth(ctx, month), cost = (list: Line[]) => round2(list.reduce((a, l) => a + l.base + l.allowance + l.cover + l.overtime + l.dayAllowance + l.plus - l.minus + l.epfStation + l.etf, 0));
  return { sent: !!run, byMonth: cost(lines.filter((l) => l.kind === 'month')), byWork: cost(lines.filter((l) => l.kind !== 'month')) };
}

/** B7 and W15: how much of the money that was short on these days comes off salaries. A month that is sent keeps the limit it was sent with. */
export async function shortTakenOff(ctx: Ctx, days: DayMoney[]): Promise<number> {
  need(ctx, 'manageStaff');
  const { shortFromSalary, moneyLimit } = await getSettings(ctx.sql), sent = new Map((await ctx.sql.query<{ month: string; limit: number | null }>('select month::text as month, short_limit::float8 as limit from salary_run where cancelled_at is null')).map((r) => [r.month, r.limit]));
  const found = shortOf(days.flatMap((d) => { const month = monthOf(d.day.day), limit = sent.has(month) ? sent.get(month)! : shortFromSalary ? moneyLimit : null; return limit == null ? [] : [{ checks: d.checks, limit }]; }));
  const paid = new Set((await listStaff(ctx.sql)).map((p) => p.userId));
  return round2([...found].reduce((a, [id, rupees]) => a + (paid.has(id) ? rupees : 0), 0));
}

/** W15: what each person was short, minus what salaries already took off. Earlier months are worked out again with the limit they were sent with, so a slip that is found late gives the money back. */
async function shortsLeft(ctx: Ctx, month: string, limit: number): Promise<Map<number, number>> {
  const days = await ctx.sql.query<Day & { limit: number }>(
    `select d.id, d.day::text as day, d.closed_at as "closedAt", coalesce(r.short_limit, $3)::float8 as limit from stock_day d left join salary_run r on r.cancelled_at is null and r.short_limit is not null and r.month < $1 and r.month = date_trunc('month', d.day)::date
     where d.closed_at is not null and (d.day between $1 and $2 or r.id is not null) order by d.day`, [month, monthEnd(month), limit]);
  const limits = new Map(days.map((d) => [d.id, d.limit])), found = shortOf((await closedMoney(ctx, days)).map((d) => ({ checks: d.checks, limit: limits.get(d.day.id)! }))), taken = new Map((await ctx.sql.query<{ id: number; rupees: number }>('select l.staff_id as id, sum(l.short)::float8 as rupees from salary_line l join salary_run r on r.id = l.run_id where r.cancelled_at is null group by 1')).map((r) => [r.id, r.rupees]));
  return new Map((await listStaff(ctx.sql)).filter((p) => p.userId).map((p) => [p.id, round2((found.get(p.userId!) ?? 0) - (taken.get(p.id) ?? 0))]));
}

/** W10: what has to be settled before the salaries of a month can be sent */
async function blockers(ctx: Ctx, month: string, people: Person[], paid: Set<number>, lines: Line[], shortFromSalary: boolean): Promise<string[]> {
  const { sql, now } = ctx, found: string[] = [], end = monthEnd(month), today = dayOf(now), next = addMonths(month, 1), sent = await lastSentMonth(sql);
  if (sent && month > addMonths(sent, 1)) found.push(`The salaries of ${monthName(addMonths(sent, 1))} come first.`);
  if (sent && month < sent) found.push(`The salaries of ${monthName(sent)} are already sent, so an earlier month can’t be sent any more.`);
  if (today <= end) found.push(`${monthName(month)} is not over yet.`);
  if (!people.length) found.push('Nobody on the staff list worked here in this month.');
  const unpaid = people.filter((p) => !paid.has(p.id)).map((p) => p.name), unmarked = await unmarkedDays(sql, today < next ? today : next, month);
  if (unpaid.length) found.push(`The owner has not set the pay of ${list(unpaid)} for this month.`);
  if (unmarked.length) found.push(`Attendance is not marked yet for ${unmarked.length > 5 ? `${unmarked.length} days, the first on ${plainDay(unmarked[0])}` : list(unmarked.map(plainDay))}.`);
  const waiting = (await waitingAdvances(ctx)).filter((a) => a.givenOn <= end);
  if (waiting.length) found.push(`An advance for ${list([...new Set(waiting.map((a) => a.name))])} is waiting for the owner.`);
  if (shortFromSalary && today > end) {
    const [{ first, last }] = await sql.query<{ first: string | null; last: string | null }>('select min(day)::text as first, max(day) filter (where closed_at is not null)::text as last from stock_day');
    if (first && first <= end && (!last || last < end)) found.push(`${last ? `The last closed day is ${plainDay(last)}` : 'No day is closed yet'}. Close the days of ${monthName(month)} first, because money short comes off the salary.`);
  }
  const below = lines.filter((l) => l.net < 0).map((l) => l.name);
  if (below.length) found.push(`More is taken off than ${list(below)} earned.`);
  return found;
}

export const totalOf = (lines: Line[], key: 'net' | 'epfStaff' | 'epfStation' | 'etf' | 'short' | 'advance') => round2(lines.reduce((a, l) => a + l[key], 0));

/** W10: the manager sends the salaries of a month to the owner. What the owner sends is approved at once. */
export async function sendSalaries(ctx: Ctx, month: unknown): Promise<{ waiting: boolean; month: string }> {
  need(ctx, 'manageStaff');
  if (!isMonth(month)) throw new RuleError('Choose a month.');
  const m = await salaryMonth(ctx, month), waiting = !can(ctx.user.role, 'approve'), { shortFromSalary, moneyLimit } = await getSettings(ctx.sql);
  if (m.run) throw new RuleError('These salaries are already sent. Load the page again.');
  if (m.blockers.length) throw new RuleError(m.blockers.join(' '));
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into salary_run (month, short_limit, sent_by, sent_at, approved_by, approved_at) values ($1, $2, $3, $4, $5, $6) returning id', [month, shortFromSalary ? moneyLimit : null, ctx.user.id, ctx.now, waiting ? null : ctx.user.id, waiting ? null : ctx.now]);
  const columns = Object.entries(NUMBERS);
  for (const l of m.lines) {
    const values = l as unknown as Record<string, number>;
    await ctx.sql.query(`insert into salary_line (run_id, staff_id, job, kind, ${columns.map(([, c]) => c).join(', ')}) values ($1, $2, $3, $4, ${columns.map((_, i) => `$${i + 5}`).join(', ')})`, [id, l.staffId, l.job, l.kind, ...columns.map(([k]) => values[k])]);
  }
  await audit(ctx, { action: waiting ? 'salaries sent to the owner' : 'salaries approved', subject: 'salary_run', id, approvedBy: waiting ? null : ctx.user.id, new: Object.fromEntries(m.lines.map((l) => [l.name, l.net])), summary: `${monthName(month)}: ${m.lines.length} people, ${money(totalOf(m.lines, 'net'))}` });
  return { waiting, month };
}

const needRun = async (ctx: Ctx, id: number) => {
  const run = await one(ctx.sql.query<Run>(`${RUN} and r.id = $1`, [id]));
  if (!run) throw new RuleError('These salaries have been taken back. Load the page again.');
  return run;
};

export async function approveSalaries(ctx: Ctx, id: number): Promise<Run> {
  need(ctx, 'approve');
  const run = await needRun(ctx, id);
  if (run.approvedAt) throw new RuleError('These salaries are already approved.');
  await ctx.sql.query('update salary_run set approved_by = $2, approved_at = $3 where id = $1', [id, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'salaries approved', subject: 'salary_run', id, approvedBy: ctx.user.id, summary: `${monthName(run.month)}: ${money(totalOf(await savedLines(ctx.sql, 'l.run_id = $1', [id]), 'net'))}, sent by ${run.sentBy}` });
  return run;
}

/** W11: the manager takes them back while they wait. The owner sends them back, also after approving them, until the first one is paid. */
export async function takeBackSalaries(ctx: Ctx, id: number, why: unknown): Promise<Run> {
  need(ctx, 'manageStaff');
  const reason = text(why, 'reason', 'Write what is wrong.'), run = await needRun(ctx, id);
  if (run.approvedAt && !can(ctx.user.role, 'approve')) throw new RuleError('The owner has approved these salaries. Only the owner can send them back.');
  if (await one(ctx.sql.query('select 1 from salary_payment p join salary_line l on l.id = p.salary_line_id where l.run_id = $1 and p.cancelled_at is null', [id]))) throw new RuleError('A salary of this month is already paid. Put a mistake right in the next month, with an extra line.');
  const sent = await lastSentMonth(ctx.sql);
  if (sent && sent > run.month) throw new RuleError(`The salaries of ${monthName(sent)} are already sent. Take those back first.`);
  await ctx.sql.query('update salary_run set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1', [id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: ctx.user.role === 'owner' ? 'salaries sent back' : 'salaries taken back', subject: 'salary_run', id, reason, summary: monthName(run.month) });
  return run;
}

/** W12: only approved salaries are paid. One entry can cover several people who are paid the same way on the same day. */
export async function paySalaries(ctx: Ctx, id: number, input: Record<string, unknown>): Promise<{ names: string[]; rupees: number }> {
  need(ctx, 'manageStaff');
  const run = await needRun(ctx, id), errors: Record<string, string> = {}, method = String(input.method ?? ''), paidOn = String(input.paidOn ?? ''), reference = String(input.reference ?? '').trim().slice(0, 60) || null;
  if (!run.approvedAt) throw new RuleError('The owner has not approved these salaries yet.');
  const chosen = (await savedLines(ctx.sql, 'l.run_id = $1', [id])).filter((l) => input[`line-${l.id}`] === 'on');
  if (!chosen.length) errors.lines = 'Choose who was paid.';
  if (chosen.some((l) => l.payment)) throw new RuleError('One of these salaries is already paid. Load the page again.');
  if (!Object.hasOwn(PAY_METHODS, method) || method === 'card') errors.method = 'Choose how it was paid.'; else if (method === 'cheque' && !reference) errors.reference = 'Enter the cheque number.';
  if (!isDay(paidOn)) errors.paidOn = 'Choose a date.'; else if (paidOn > dayOf(ctx.now)) errors.paidOn = 'This date is in the future.'; else if (paidOn < run.month) errors.paidOn = 'This is before the month these salaries are for.';
  if (Object.keys(errors).length) throw new RuleError('Check the payment.', errors);
  for (const l of chosen) {
    const [{ id: payId }] = await ctx.sql.query<{ id: number }>('insert into salary_payment (salary_line_id, method, reference, paid_on, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6) returning id', [l.id, method, reference, paidOn, ctx.user.id, ctx.now]);
    await audit(ctx, { action: 'salary paid', subject: 'salary_payment', id: payId, new: l.net, summary: `${l.name}, ${monthName(run.month)}: ${money(l.net)}, ${PAY_METHODS[method as SalaryPayment['method']].toLowerCase()}${reference ? ` ${reference}` : ''}, ${plainDay(paidOn)}` });
  }
  return { names: chosen.map((l) => l.name), rupees: totalOf(chosen, 'net') };
}

/** Entered wrong. The manager can do this on the same day, and the owner later. */
export async function cancelSalaryPayment(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'manageStaff');
  const reason = text(why, 'reason', 'Write what went wrong.'), l = (await savedLines(ctx.sql, 'p.id = $1', [id]))[0];
  if (!l) throw new RuleError('This payment has already been taken out.');
  const earlier = dayOf(l.payment!.enteredAt) !== dayOf(ctx.now);
  if (earlier && !can(ctx.user.role, 'approve')) throw new RuleError('This payment was entered on an earlier day. Only the owner can take it out.');
  await ctx.sql.query('update salary_payment set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1', [id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: 'salary payment taken out', subject: 'salary_payment', id, old: l.net, reason, approvedBy: earlier ? ctx.user.id : null, summary: `${l.name}, ${monthName(l.month)}: ${money(l.net)}` });
}

// Salary slips (W13)

export type SlipRow = Line & { month: string; approved: boolean };
const withApproval = async (sql: Sql, rows: (Line & { month: string })[]): Promise<SlipRow[]> => {
  const approved = new Set((await sql.query<{ month: string }>('select month::text as month from salary_run where cancelled_at is null and approved_at is not null')).map((r) => r.month));
  return rows.map((l) => ({ ...l, approved: approved.has(l.month) }));
};
export async function salariesOf(ctx: Ctx, staffId: number): Promise<SlipRow[]> { need(ctx, 'manageStaff'); return withApproval(ctx.sql, await savedLines(ctx.sql, 'l.staff_id = $1', [staffId])); }

/** W13: a person sees their own salaries once the owner has approved them, and nobody else’s */
export async function ownSalaries(ctx: Ctx): Promise<SlipRow[]> {
  need(ctx, 'seeOwnWork');
  const p = await personOf(ctx.sql, ctx.user.id);
  return p ? withApproval(ctx.sql, await savedLines(ctx.sql, 'l.staff_id = $1 and r.approved_at is not null', [p.id])) : [];
}
export async function findSalarySlip(ctx: Ctx, id: number): Promise<SlipRow | null> {
  need(ctx, 'seeOwnWork');
  if (!can(ctx.user.role, 'manageStaff')) return (await ownSalaries(ctx)).find((l) => l.id === id) ?? null;
  return (await withApproval(ctx.sql, await savedLines(ctx.sql, 'l.id = $1', [id])))[0] ?? null;
}

/** The first month that is over and whose salaries are not sent yet, or null. A month before the station started in this system is never due. */
export async function dueMonth(ctx: Ctx): Promise<string | null> {
  const last = addMonths(dayOf(ctx.now), -1), sent = await lastSentMonth(ctx.sql);
  if (sent) return sent < last ? addMonths(sent, 1) : null;
  const [{ first }] = await ctx.sql.query<{ first: string | null }>('select min(day)::text as first from stock_day');
  return first && monthOf(first) <= last && (await listStaff(ctx.sql)).some((p) => worksIn(p, last)) ? last : null;
}
