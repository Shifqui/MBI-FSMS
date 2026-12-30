import { money, parseNumber } from '@/domain/numbers';
import { PAY_KINDS, PAY_UNITS, type PayKind } from '@/domain/pay';
import { ROLE_NAMES, type Role } from '@/domain/roles';
import { addMonths, dayOf, isDay, isMonth, longDay, monthEnd, monthName, monthOf } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, type Ctx } from './context';

export type Person = {
  id: number; name: string; job: string; /** Works in the shifts of the pumps, or by the day */ atPumps: boolean; phone: string | null; epfNo: string | null;
  userId: number | null; /** The name of the account they sign in with */ account: string | null; startedOn: string; leftOn: string | null;
};
const PERSON = `select s.id, s.name, s.job, s.at_pumps as "atPumps", s.phone, s.epf_no as "epfNo", s.user_id as "userId", u.username as account, s.started_on::text as "startedOn", s.left_on::text as "leftOn" from staff s left join app_user u on u.id = s.user_id`;

/** People who work at the pumps first, and those who left last. No pay in it. */
export const listStaff = (sql: Sql) => sql.query<Person>(`${PERSON} order by s.left_on is not null, s.at_pumps desc, lower(s.name)`);
export const personOf = (sql: Sql, userId: number) => one(sql.query<Person>(`${PERSON} where s.user_id = $1`, [userId]));
export const findPerson = (sql: Sql, id: number) => one(sql.query<Person>(`${PERSON} where s.id = $1`, [id]));
export async function needPerson(sql: Sql, id: number): Promise<Person> {
  const p = await findPerson(sql, id);
  if (!p) throw new RuleError('This person is not in the staff list.', { staffId: 'Choose a person.' });
  return p;
}
export const worksOn = (p: Pick<Person, 'startedOn' | 'leftOn'>, day: string) => p.startedOn <= day && (!p.leftOn || p.leftOn >= day);

/** W10: the last month whose salaries are with the owner or approved. It and the months before it stay as they are. */
export const lastSentMonth = async (sql: Sql) => (await sql.query<{ month: string | null }>('select max(month)::text as month from salary_run where cancelled_at is null'))[0].month;
export async function needOpenMonth(sql: Sql, day: string, field?: string) {
  const sent = await lastSentMonth(sql);
  if (sent && monthOf(day) <= sent) {
    const message = `The salaries of ${monthName(sent)} are already sent, so nothing up to ${longDay(monthEnd(sent))} can change. Take those salaries back first.`;
    throw new RuleError(message, field ? { [field]: 'Choose a later date.' } : {});
  }
}

/** Accounts that belong to nobody on the staff list yet. except: the person whose details are being changed. */
export const freeAccounts = (sql: Sql, except = 0) => sql.query<{ id: number; name: string; role: Role }>(
  'select id, name, role from app_user u where active and not exists (select 1 from staff s where s.user_id = u.id and s.id <> $1) order by name', [except]);
export const accountName = (a: { name: string; role: Role }) => `${a.name}, ${ROLE_NAMES[a.role].toLowerCase()}`;

async function details(ctx: Ctx, input: Record<string, unknown>, old: Person | null) {
  const errors: Record<string, string> = {}, get = (key: string, max: number, message = '') => {
    const v = String(input[key] ?? '').trim();
    if (!v && message) errors[key] = message; else if (v.length > max) errors[key] = `Use ${max} characters or fewer.`;
    return v || null;
  };
  const name = get('name', 80, 'Enter the name.'), job = get('job', 60, 'Enter the job, such as pumper or accountant.'), phone = get('phone', 40), epfNo = get('epfNo', 30), startedOn = String(input.startedOn ?? ''), userId = Number(input.userId) || null;
  if (input.works !== 'pumps' && input.works !== 'day') errors.works = 'Choose how this person works.';
  if (!isDay(startedOn)) errors.startedOn = 'Choose a date.';
  else if (old?.leftOn && startedOn > old.leftOn) errors.startedOn = `This is after the last working day, ${longDay(old.leftOn)}.`;
  if (name && (await one(ctx.sql.query('select 1 from staff where lower(name) = lower($1) and id <> $2', [name, old?.id ?? 0])))) errors.name = 'This name is already in the list. Add something that tells the two apart.';
  if (userId && userId !== old?.userId && !(await freeAccounts(ctx.sql, old?.id)).some((a) => a.id === userId)) errors.userId = 'This account belongs to someone else on the list.';
  if (Object.keys(errors).length) throw new RuleError('Some details are missing or wrong.', errors);
  return { name: name!, job: job!, atPumps: input.works === 'pumps', phone, epfNo, userId, startedOn };
}

/** W1 */
export async function addPerson(ctx: Ctx, input: Record<string, unknown>): Promise<{ id: number; name: string }> {
  need(ctx, 'manageStaff');
  const d = await details(ctx, input, null);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into staff (name, job, at_pumps, phone, epf_no, user_id, started_on, added_by, added_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id',
    [d.name, d.job, d.atPumps, d.phone, d.epfNo, d.userId, d.startedOn, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'staff added', subject: 'staff', id, new: d, summary: `${d.name}, ${d.job}, from ${longDay(d.startedOn)}` });
  return { id, name: d.name };
}

export async function changePerson(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'manageStaff');
  const old = await needPerson(ctx.sql, id), d = await details(ctx, input, old);
  if (d.startedOn !== old.startedOn) await needOpenMonth(ctx.sql, d.startedOn < old.startedOn ? d.startedOn : old.startedOn, 'startedOn');
  await ctx.sql.query('update staff set name = $2, job = $3, at_pumps = $4, phone = $5, epf_no = $6, user_id = $7, started_on = $8 where id = $1', [id, d.name, d.job, d.atPumps, d.phone, d.epfNo, d.userId, d.startedOn]);
  await audit(ctx, { action: 'staff changed', subject: 'staff', id, old: { name: old.name, job: old.job, atPumps: old.atPumps, phone: old.phone, epfNo: old.epfNo, userId: old.userId, startedOn: old.startedOn }, new: d, summary: `${d.name}, ${d.job}` });
}

/** W1: the last working day, or none when the person comes back or it was a mistake */
export async function setLastDay(ctx: Ctx, id: number, value: unknown): Promise<Person> {
  need(ctx, 'manageStaff');
  const p = await needPerson(ctx.sql, id), leftOn = String(value ?? '') || null;
  if (leftOn && !isDay(leftOn)) throw new RuleError('Choose a date.', { leftOn: 'Choose a date.' });
  if (leftOn === p.leftOn) throw new RuleError(leftOn ? 'This is already the last working day.' : 'Choose a date.', { leftOn: leftOn ? 'This is already on record.' : 'Choose a date.' });
  if (leftOn && leftOn < p.startedOn) throw new RuleError('This is before the first working day.', { leftOn: `They started on ${longDay(p.startedOn)}.` });
  // The first day on which something changes
  const from = [leftOn, p.leftOn].filter((d) => d != null).sort()[0]!;
  await needOpenMonth(ctx.sql, from, 'leftOn');
  if (leftOn && (await one(ctx.sql.query('select 1 from attendance where staff_id = $1 and day > $2 and replaced_by_id is null and cancelled_at is null', [id, leftOn])))) {
    throw new RuleError(`${p.name} has attendance after this day.`, { leftOn: 'Attendance is marked after this day.' });
  }
  await ctx.sql.query('update staff set left_on = $2 where id = $1', [id, leftOn]);
  if (leftOn) await ctx.sql.query('update roster set cancelled_at = $3, cancelled_by = $4 where staff_id = $1 and day > $2 and cancelled_at is null', [id, leftOn, ctx.now, ctx.user.id]);
  await audit(ctx, { action: leftOn ? 'last working day set' : 'works here again', subject: 'staff', id, old: p.leftOn, new: leftOn, summary: leftOn ? `${p.name}, ${longDay(leftOn)}` : p.name });
  return { ...p, leftOn };
}

// Pay

export type Terms = { id: number; staffId: number; from: string; kind: PayKind; rupees: number; allowance: number; dayAllowance: number; overtimeRate: number; epf: boolean; leaveDays: number; setBy: string };
const TERMS = `select p.id, p.staff_id as "staffId", p.from_month::text as "from", p.kind, p.rupees::float8 as rupees, p.allowance::float8 as allowance, p.day_allowance::float8 as "dayAllowance", p.overtime_rate::float8 as "overtimeRate", p.epf, p.leave_days::float8 as "leaveDays", u.name as "setBy"
  from staff_pay p join app_user u on u.id = p.set_by where p.replaced_by_id is null`;

/** W2: what everyone earns in a month. It must not reach the screen of anyone else than the manager, the owner and the person (W13). */
export async function termsIn(sql: Sql, month: string): Promise<Map<number, Terms>> {
  const rows = await sql.query<Terms>(`select distinct on (x."staffId") x.* from (${TERMS}) x where x."from" <= $1 order by x."staffId", x."from" desc`, [month]);
  return new Map(rows.map((t) => [t.staffId, t]));
}
export async function termsOf(ctx: Ctx, staffId: number): Promise<Terms[]> {
  need(ctx, 'manageStaff');
  return ctx.sql.query<Terms>(`${TERMS} and p.staff_id = $1 order by p.from_month desc`, [staffId]);
}
/** Rs 45,000 a month, plus Rs 5,000 allowance a month and Rs 300 a day for refreshments */
export const payText = (t: Pick<Terms, 'kind' | 'rupees' | 'allowance' | 'dayAllowance'>) => {
  const more = [...(t.allowance ? [`${money(t.allowance)} allowance a month`] : []), ...(t.dayAllowance ? [`${money(t.dayAllowance)} a day for refreshments`] : [])];
  return `${money(t.rupees)} ${PAY_UNITS[t.kind]}${more.length ? `, plus ${more.join(' and ')}` : ''}`;
};

/** W2: only the owner sets what a person earns, from the start of a month whose salaries are not sent yet */
export async function setPay(ctx: Ctx, staffId: number, input: Record<string, unknown>): Promise<{ name: string; from: string }> {
  need(ctx, 'setPay');
  const p = await needPerson(ctx.sql, staffId), errors: Record<string, string> = {}, kind = String(input.kind ?? '') as PayKind, from = String(input.from ?? '');
  const read = (key: string, message: string) => { const raw = String(input[key] ?? '').trim(), v = raw ? parseNumber(raw) : 0; if (v == null) errors[key] = message; return v ?? 0; };
  const rupees = read('rupees', 'Enter the pay in rupees.'), allowance = read('allowance', 'Enter the allowance in rupees.'), dayAllowance = read('dayAllowance', 'Enter the rupees for one day.'), overtimeRate = read('overtimeRate', 'Enter the rupees for one hour.'), leaveDays = read('leaveDays', 'Enter a number of days.'), epf = input.epf === 'yes';
  if (!Object.hasOwn(PAY_KINDS, kind)) errors.kind = 'Choose how this person is paid.';
  if (!rupees) errors.rupees ??= 'Enter the pay in rupees.';
  if (input.epf !== 'yes' && input.epf !== 'no') errors.epf = 'Choose yes or no.';
  if (leaveDays > 366 || Math.round(leaveDays * 10) !== leaveDays * 10) errors.leaveDays = 'Enter a number of days, such as 14 or 10.5.';
  if (String(input.leaveDays ?? '').trim() === '') errors.leaveDays = 'Enter the days, or 0 when there is no paid leave.';
  if (!isMonth(from)) errors.from = 'Choose a month.';
  if (Object.keys(errors).length) throw new RuleError('Check the pay.', errors);
  await needOpenMonth(ctx.sql, from, 'from');
  const before = (await termsIn(ctx.sql, from)).get(staffId), next = { kind, rupees, allowance, dayAllowance, overtimeRate, epf, leaveDays };
  const facts = (t: typeof next) => ({ pay: `${money(t.rupees)} ${PAY_UNITS[t.kind]}`, allowance: t.allowance, 'refreshments for one day': t.dayAllowance, 'overtime for one hour': t.overtimeRate, 'EPF and ETF': t.epf ? 'yes' : 'no', 'paid leave, days a year': t.leaveDays });
  if (before && (Object.keys(next) as (keyof typeof next)[]).every((k) => before[k] === next[k])) throw new RuleError('This is already the pay on record.');
  const same = before?.from === from ? before.id : null;
  if (same) await ctx.sql.query('update staff_pay set replaced_by_id = id where id = $1', [same]);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into staff_pay (staff_id, from_month, kind, rupees, allowance, day_allowance, overtime_rate, epf, leave_days, set_by, set_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id',
    [staffId, from, kind, rupees, allowance, dayAllowance, overtimeRate, epf, leaveDays, ctx.user.id, ctx.now]);
  if (same) await ctx.sql.query('update staff_pay set replaced_by_id = $2 where id = $1', [same, id]);
  await audit(ctx, { action: 'pay set', subject: 'staff_pay', id, old: before && facts(before), new: facts(next), summary: `${p.name}, from ${monthName(from)}: ${payText(next)}` });
  return { name: p.name, from };
}

/** The months a new pay can start from */
export async function payMonths(sql: Sql, now: Date, startedOn: string): Promise<string[]> {
  const sent = await lastSentMonth(sql), today = monthOf(dayOf(now)), first = sent ? addMonths(sent, 1) : monthOf(startedOn) > addMonths(today, -2) ? monthOf(startedOn) : addMonths(today, -2), months: string[] = [];
  for (let m = first; m <= addMonths(first > today ? first : today, 2); m = addMonths(m, 1)) months.push(m);
  return months;
}

/** People on the list whose pay the owner has not set, so their salary can't be worked out */
export async function withoutPay(sql: Sql, now: Date): Promise<Person[]> {
  const month = monthOf(dayOf(now)), terms = await termsIn(sql, addMonths(month, 1));
  return (await listStaff(sql)).filter((p) => (!p.leftOn || p.leftOn >= month) && !terms.has(p.id));
}
