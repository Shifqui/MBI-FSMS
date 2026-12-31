import { overLimit, sumOf } from '@/domain/cash';
import type { PayMethod } from '@/domain/credit';
import { money, parseNumber, round2 } from '@/domain/numbers';
import { wasHere } from '@/domain/pay';
import { can } from '@/domain/roles';
import { addDays, dayOf, isDay, monthEnd, monthOf, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { howPaid, noteOf, readPaid, takeOut } from './banks';
import { audit, need, one, RuleError, type Ctx } from './context';
import { marksBetween } from './roster';
import { getSettings } from './settings';
import { listStaff, termsIn } from './staff';

// Types (E1)

export type ExpenseType = { id: number; name: string; refreshments: boolean; limit: number | null; per: 'expense' | 'day' | null; active: boolean; /** B8: a cost of the business */ inProfit: boolean };
export const listTypes = (sql: Sql) => sql.query<ExpenseType>('select id, name, refreshments, limit_rupees::float8 as "limit", limit_per as per, active, in_profit as "inProfit" from expense_type order by active desc, lower(name) = \'other\', lower(name)');

/** One name on each line */
export async function addTypes(ctx: Ctx, input: Record<string, unknown>): Promise<{ added: string[] }> {
  need(ctx, 'manageExpenses');
  const have = new Set((await listTypes(ctx.sql)).map((t) => t.name.toLowerCase())), added: string[] = [];
  const names = String(input.names ?? '').split(/\r?\n/).map((n) => n.trim().replace(/\s+/g, ' ')).filter(Boolean), long = names.find((n) => n.length > 80);
  if (!names.length) throw new RuleError('Enter at least one type.', { names: 'Enter at least one type.' });
  if (long) throw new RuleError('One of the names is too long.', { names: `Use 80 characters or fewer: ${long.slice(0, 30)}…` });
  for (const name of names) {
    if (have.has(name.toLowerCase())) continue;
    have.add(name.toLowerCase());
    added.push(name);
    await ctx.sql.query('insert into expense_type (name) values ($1)', [name]);
  }
  if (!added.length) throw new RuleError('All of these are already in the list.', { names: 'All of these are already in the list.' });
  await audit(ctx, { action: 'expense types added', subject: 'expense_type', new: added.join(', '), summary: added.length === 1 ? added[0] : `${added.length} types` });
  return { added };
}

/** The manager and the owner rename a type or switch it off. Only the owner changes its limit (E3), and whether it is a cost in the profit (B8). */
export async function changeType(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'manageExpenses');
  const types = await listTypes(ctx.sql), old = types.find((t) => t.id === id), name = String(input.name ?? '').trim(), errors: Record<string, string> = {}, sets = can(ctx.user.role, 'changeLimits');
  if (!old) throw new RuleError('This type is not in the list.');
  if (!name || name.length > 80) errors.name = name ? 'Use 80 characters or fewer.' : 'Enter a name.'; else if (types.some((t) => t.id !== id && t.name.toLowerCase() === name.toLowerCase())) errors.name = 'This name is already in the list.';
  const typed = String(input.limit ?? '').trim(), limit = !sets ? old.limit : typed ? parseNumber(typed) : null, per = !sets ? old.per : typed ? (input.per as ExpenseType['per']) : null;
  if (sets && typed && !limit) errors.limit = 'Enter the rupees, or leave it empty.';
  if (sets && typed && per !== 'expense' && per !== 'day') errors.per = 'Choose one.';
  if (Object.keys(errors).length) throw new RuleError('Check the type.', errors);
  if (sets && input.inProfit !== undefined && input.inProfit !== 'yes' && input.inProfit !== 'no') throw new RuleError('Check the type.', { inProfit: 'Choose one.' });
  const next = { name, limit, per, active: old.refreshments || input.active === 'on', inProfit: sets && input.inProfit !== undefined ? input.inProfit === 'yes' : old.inProfit };
  await ctx.sql.query('update expense_type set name = $2, limit_rupees = $3, limit_per = $4, active = $5, in_profit = $6 where id = $1', [id, next.name, next.limit, next.per, next.active, next.inProfit]);
  await audit(ctx, { action: 'expense type changed', subject: 'expense_type', id, old: { name: old.name, limit: old.limit, per: old.per, active: old.active, inProfit: old.inProfit }, new: next, summary: name });
}

// Expenses (E2 to E4)

export type Expense = {
  id: number; typeId: number; type: string; day: string; rupees: number; paidTo: string | null; billNo: string | null; note: string | null; method: PayMethod; bank: string | null; reference: string | null;
  /** E5: worked out from who was at work */ fromAttendance: boolean; enteredBy: string; enteredAt: Date; seen: boolean;
};
const EXPENSE = `select e.id, e.type_id as "typeId", t.name as type, e.day::text as day, e.rupees::float8 as rupees, e.paid_to as "paidTo", e.bill_no as "billNo", e.note, e.method, b.name as bank, e.reference, e.from_attendance as "fromAttendance", u.name as "enteredBy", e.entered_at as "enteredAt", e.seen_at is not null as seen
  from expense e join expense_type t on t.id = e.type_id join app_user u on u.id = e.entered_by left join bank_account b on b.id = e.bank_id where e.cancelled_at is null`;

const insertExpense = async (ctx: Ctx, e: { typeId: number; day: string; rupees: number; paidTo: string | null; billNo: string | null; note: string | null; method: PayMethod; bankId: number | null; reference: string | null; fromAttendance: boolean }) => {
  const seen = can(ctx.user.role, 'approve');
  return (await ctx.sql.query<{ id: number }>('insert into expense (type_id, day, rupees, paid_to, bill_no, note, method, bank_id, reference, from_attendance, entered_by, entered_at, seen_at, seen_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id',
    [e.typeId, e.day, e.rupees, e.paidTo, e.billNo, e.note, e.method, e.bankId, e.reference, e.fromAttendance, ctx.user.id, ctx.now, seen ? ctx.now : null, seen ? ctx.user.id : null]))[0].id;
};

export const METHODS = ['cash', 'cheque', 'card', 'bank'] as const;

/** E2: nothing has to be approved. The owner sees the days that are over a limit (E3). flagged: the reasons, in words. */
export async function enterExpense(ctx: Ctx, input: Record<string, unknown>): Promise<{ type: string; rupees: number; flagged: string[]; tooMuchCash: boolean }> {
  need(ctx, 'manageExpenses');
  const errors: Record<string, string> = {}, type = (await listTypes(ctx.sql)).find((t) => t.id === Number(input.typeId) && t.active), p = await readPaid(ctx, input, METHODS, errors), { expenseDayLimit, cashExpenseLimit } = await getSettings(ctx.sql), isOwner = can(ctx.user.role, 'approve');
  const e = { paidTo: noteOf(input.paidTo, 80), billNo: noteOf(input.billNo, 60), note: noteOf(input.note) };
  if (!type) errors.typeId = 'Choose a type.';
  if (p.rupees > expenseDayLimit && !e.note && !e.paidTo && !e.billNo) errors.note = 'The owner looks at this one. Write what it was for, who was paid, or the bill number.';
  if (Object.keys(errors).length || !type) throw new RuleError('Check the expense.', errors);
  const cash = p.method === 'cash' ? await cashTogether(ctx.sql, { ...p, ...e }) : 0, tooMuchCash = cash >= cashExpenseLimit;
  if (tooMuchCash && !isOwner) throw new RuleError(`${cash > p.rupees ? `With what is already entered, ${e.paidTo ?? 'this bill'} gets ${money(cash)} in cash. ` : ''}From ${money(cashExpenseLimit)} on, the tax office does not accept a cost that was paid in cash. Pay it by cheque or bank transfer. If it is already paid in cash, only the owner can enter it.`, { method: 'Too much for cash.' });
  const id = await insertExpense(ctx, { typeId: type.id, ...p, ...e, fromAttendance: false });
  await audit(ctx, { action: 'expense entered', subject: 'expense', id, new: p.rupees, reason: e.note, summary: `${plainDay(p.day)}, ${type.name}${e.paidTo ? `, ${e.paidTo}` : ''}${e.billNo ? `, bill ${e.billNo}` : ''}: ${money(p.rupees)}, ${howPaid(p).replace(/^./, (c) => c.toLowerCase())}` });
  return { type: type.name, rupees: p.rupees, flagged: isOwner ? [] : reasons(overLimit(await expensesOn(ctx.sql, p.day), await listTypes(ctx.sql), expenseDayLimit), expenseDayLimit), tooMuchCash };
}

/** E4: this expense with the others in cash to the same person on the same day, or for the same bill */
async function cashTogether(sql: Sql, e: { day: string; rupees: number; paidTo: string | null; billNo: string | null }): Promise<number> {
  const [{ rupees }] = await sql.query<{ rupees: number }>(
    `select coalesce(greatest(sum(rupees) filter (where day = $2), sum(rupees) filter (where lower(bill_no) = lower($3::text))), 0)::float8 as rupees from expense where cancelled_at is null and method = 'cash' and lower(paid_to) = lower($1::text)`, [e.paidTo, e.day, e.billNo]);
  return round2(rupees + e.rupees);
}

const expensesOn = (sql: Sql, day: string) => sql.query<Expense>(`${EXPENSE} and e.day = $1 order by e.id`, [day]);

export async function cancelExpense(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'manageExpenses');
  const e = await one(ctx.sql.query<Expense>(`${EXPENSE} and e.id = $1`, [id]));
  await takeOut(ctx, 'expense', e, why, { action: 'expense taken out', summary: e ? `${plainDay(e.day)}, ${e.type}${e.paidTo ? `, ${e.paidTo}` : ''}: ${money(e.rupees)}` : '' });
}

export type ExpenseDay = { day: string; list: Expense[]; rupees: number; /** Why the owner looks at it (E3) */ reasons: string[] };
const reasons = (over: ReturnType<typeof overLimit>, dayLimit: number) => [...(over.all == null ? [] : [`${money(over.all)} on this day, more than ${money(dayLimit)}`]), ...over.types.map((t) => `${t.name}: ${money(t.rupees)}, more than ${money(t.limit)}`)];
async function byDay(sql: Sql, list: Expense[]): Promise<ExpenseDay[]> {
  const types = await listTypes(sql), { expenseDayLimit } = await getSettings(sql);
  return [...Map.groupBy(list, (e) => e.day)].map(([day, mine]) => ({ day, list: mine, rupees: sumOf(mine), reasons: reasons(overLimit(mine, types, expenseDayLimit), expenseDayLimit) }));
}

export type Spending = { /** The newest first */ list: Expense[]; types: { name: string; entries: number; rupees: number; /** B8 */ inProfit: boolean }[]; /** E10: what the banks kept of the card money */ cardCharges: number; rupees: number };
/** What was paid in a period, whenever it was entered */
export async function spentBetween(ctx: Ctx, from: string, to: string): Promise<Spending> {
  need(ctx, 'manageExpenses');
  const list = await ctx.sql.query<Expense>(`${EXPENSE} and e.day between $1 and $2 order by e.day desc, e.id desc`, [from, to]), costs = new Map((await listTypes(ctx.sql)).map((t) => [t.id, t.inProfit]));
  const [{ cardCharges }] = await ctx.sql.query<{ cardCharges: number }>('select coalesce(sum(charge), 0)::float8 as "cardCharges" from card_receipt where cancelled_at is null and day between $1 and $2', [from, to]);
  const types = [...Map.groupBy(list, (e) => e.typeId)].map(([id, mine]) => ({ name: mine[0].type, entries: mine.length, rupees: sumOf(mine), inProfit: costs.get(id)! })).sort((a, b) => b.rupees - a.rupees || a.name.localeCompare(b.name));
  return { list, types, cardCharges, rupees: round2(sumOf(list) + cardCharges) };
}

export type ExpenseMonth = Omit<Spending, 'list'> & { month: string; /** The newest first */ days: ExpenseDay[] };
export async function expenseMonth(ctx: Ctx, month: string): Promise<ExpenseMonth> {
  const { list, ...spent } = await spentBetween(ctx, month, monthEnd(month));
  return { month, days: await byDay(ctx.sql, list), ...spent };
}

/** E3: the days over a limit that hold something the owner has not seen. upTo: the last entry on the page, so that a later one stays in the list. */
export async function expensesToSee(ctx: Ctx): Promise<{ upTo: number; days: ExpenseDay[] } | null> {
  need(ctx, 'approve');
  const list = await ctx.sql.query<Expense>(`${EXPENSE} and e.day in (select day from expense where cancelled_at is null and seen_at is null) order by e.day desc, e.id desc`);
  const days = (await byDay(ctx.sql, list)).filter((d) => d.reasons.length);
  return days.length ? { upTo: Math.max(...list.map((e) => e.id)), days } : null;
}
export async function markExpensesSeen(ctx: Ctx, upTo: number) {
  need(ctx, 'approve');
  const seen = await expensesToSee(ctx);
  if (!seen || !Number.isInteger(upTo)) return;
  await ctx.sql.query('update expense set seen_at = $2, seen_by = $3 where id <= $1 and seen_at is null and cancelled_at is null', [upTo, ctx.now, ctx.user.id]);
  await audit(ctx, { action: 'expenses seen', subject: 'expense', summary: seen.days.map((d) => `${plainDay(d.day)}: ${money(d.rupees)}`).join(', ').slice(0, 400) });
}

// Refreshment money (E5)

const REFRESHMENT_DAYS = 31;
export type RefreshmentDay = { day: string; names: string[]; rupees: number; /** What is on record, when the attendance has changed since */ entered: number | null };

/** E5: the days on which people came who get refreshment money, and whose money is not on record, or not as much as it should be */
export async function refreshmentsToEnter(ctx: Ctx): Promise<RefreshmentDay[]> {
  need(ctx, 'manageExpenses');
  const { sql } = ctx, today = dayOf(ctx.now), { payRules } = await getSettings(sql), [{ first }] = await sql.query<{ first: string | null }>('select min(day)::text as first from stock_day');
  if (payRules.dayAllowanceInSalary || !first) return [];
  const from = [first, addDays(today, 1 - REFRESHMENT_DAYS)].sort()[1], names = new Map((await listStaff(sql)).map((p) => [p.id, p.name])), marks = (await marksBetween(sql, from, today)).filter((m) => wasHere(m.status));
  const entered = new Map((await sql.query<{ day: string; rupees: number }>('select day::text as day, rupees::float8 as rupees from expense where from_attendance and cancelled_at is null and day >= $1', [from])).map((e) => [e.day, e.rupees]));
  const rates = new Map<string, Awaited<ReturnType<typeof termsIn>>>(), result: RefreshmentDay[] = [];
  for (const month of new Set(marks.map((m) => monthOf(m.day)))) rates.set(month, await termsIn(sql, month));
  for (const day of new Set([...marks.map((m) => m.day), ...entered.keys()])) {
    const people = [...new Set(marks.filter((m) => m.day === day).map((m) => m.staffId))].map((id) => ({ name: names.get(id)!, rupees: rates.get(monthOf(day))?.get(id)?.dayAllowance ?? 0 })).filter((p) => p.rupees), rupees = sumOf(people), had = entered.get(day) ?? null;
    if (rupees !== (had ?? 0)) result.push({ day, names: people.map((p) => p.name), rupees, entered: had });
  }
  return result.sort((a, b) => b.day.localeCompare(a.day));
}

/** E5: given in cash. When the attendance has changed since, the new amount takes the place of the old one. */
export async function enterRefreshments(ctx: Ctx, input: Record<string, unknown>): Promise<{ days: number; rupees: number }> {
  need(ctx, 'manageExpenses');
  const chosen = Object.keys(input).filter((k) => k.startsWith('day-') && input[k] === 'on').map((k) => k.slice(4)).filter(isDay), due = (await refreshmentsToEnter(ctx)).filter((d) => chosen.includes(d.day)), type = (await listTypes(ctx.sql)).find((t) => t.refreshments)!;
  if (!chosen.length) throw new RuleError('Tick the days on which the money was given.', { days: 'Tick at least one day.' });
  if (due.length !== chosen.length) throw new RuleError('One of these days is already entered. Load the page again.');
  for (const d of due) {
    if (d.entered != null) await ctx.sql.query(`update expense set cancelled_at = $2, cancelled_by = $3, cancel_reason = 'The attendance changed' where day = $1 and from_attendance and cancelled_at is null`, [d.day, ctx.now, ctx.user.id]);
    const note = d.names.join(', ').slice(0, 200), id = d.rupees ? await insertExpense(ctx, { typeId: type.id, day: d.day, rupees: d.rupees, paidTo: null, billNo: null, note, method: 'cash', bankId: null, reference: null, fromAttendance: true }) : null;
    await audit(ctx, { action: 'refreshment money entered', subject: 'expense', id, old: d.entered, new: d.rupees, summary: `${plainDay(d.day)}: ${money(d.rupees)} for ${note || 'nobody'}` });
  }
  return { days: due.length, rupees: sumOf(due) };
}
