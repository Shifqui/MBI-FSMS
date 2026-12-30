import { payOff, PAY_METHODS, type PayMethod } from '@/domain/credit';
import { money, parseNumber, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { addDays, dayOf, isDay, longDay, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { getSettings } from './settings';
import { billSlips, unbilledSlips, type Slip } from './slips';
import { lastClosedDay } from './station';

export type Customer = { id: number; name: string; person: string | null; phone: string | null; address: string | null; /** Null until the owner sets it */ limit: number | null; oldBalance: number; active: boolean };
export type Bill = { id: number; customerId: number; from: string; upTo: string; dueOn: string; madeAt: Date; madeBy: string; slips: number; rupees: number; /** Still to pay (K8) */ left: number; late: boolean };
export type Account = Customer & {
  /** Everything together. Below zero: paid ahead. */
  owed: number;
  /** Left of the old balance, on fuel that is not on a bill yet, and on late bills */
  oldLeft: number; notBilled: number; late: number;
  bills: Bill[];
  /** K5: owes more than the limit */
  over: boolean;
  /** K1 and K5: no limit yet, or nothing left of it */
  askFirst: boolean;
};

const CUSTOMER = 'select id, name, person, phone, address, credit_limit::float8 as "limit", old_balance::float8 as "oldBalance", active from customer';
const sum = (list: number[]) => round2(list.reduce((a, v) => a + v, 0));

async function load(sql: Sql, now: Date, id: number | null = null): Promise<Account[]> {
  const customers = await sql.query<Customer>(`${CUSTOMER} where $1::int is null or id = $1 order by active desc, lower(name)`, [id]), slips = await unbilledSlips(sql, id), today = dayOf(now);
  const bills = await sql.query<Omit<Bill, 'left' | 'late'>>(
    `select b.id, b.customer_id as "customerId", min(d.day)::text as "from", b.up_to::text as "upTo", b.due_on::text as "dueOn", b.made_at as "madeAt", u.name as "madeBy", count(*)::int as slips, sum(l.rupees)::float8 as rupees
     from bill b join bill_line l on l.bill_id = b.id join credit_slip s on s.id = l.credit_slip_id join stock_day d on d.id = s.stock_day_id join app_user u on u.id = b.made_by
     where b.cancelled_at is null and ($1::int is null or b.customer_id = $1) group by b.id, u.name order by b.id`, [id]);
  const paid = new Map((await sql.query<{ id: number; rupees: number }>('select customer_id as id, sum(rupees)::float8 as rupees from customer_payment where cancelled_at is null and ($1::int is null or customer_id = $1) group by customer_id', [id])).map((p) => [p.id, p.rupees]));
  return customers.map((c) => {
    const mine = bills.filter((b) => b.customerId === c.id), { left: [oldLeft, ...left], ahead } = payOff([c.oldBalance, ...mine.map((b) => b.rupees)], paid.get(c.id) ?? 0);
    const notBilled = sum(slips.filter((s) => s.customerId === c.id).map((s) => s.rupees ?? 0)), owed = round2(oldLeft + sum(left) + notBilled - ahead);
    const settled = mine.map((b, i): Bill => ({ ...b, left: left[i], late: left[i] > 0 && b.dueOn < today }));
    return { ...c, owed, oldLeft, notBilled, late: sum(settled.filter((b) => b.late).map((b) => b.left)), bills: settled, over: c.limit != null && owed > c.limit, askFirst: c.limit == null || owed >= c.limit };
  });
}

export async function accounts(ctx: Ctx): Promise<Account[]> { need(ctx, 'manageCredit'); return load(ctx.sql, ctx.now); }
export async function account(ctx: Ctx, id: number): Promise<Account | null> { need(ctx, 'manageCredit'); return (await load(ctx.sql, ctx.now, id))[0] ?? null; }

export type Choice = { id: number; name: string; askFirst: boolean };
/** K11: the customers an operator may serve, and whether to ask first. Never what they owe. */
export async function customerChoices(ctx: Ctx): Promise<Choice[]> {
  need(ctx, 'enterCredit');
  return (await load(ctx.sql, ctx.now)).filter((c) => c.active).map(({ id, name, askFirst }) => ({ id, name, askFirst }));
}

// Customers

const needCustomer = async (sql: Sql, id: number) => {
  const c = await one(sql.query<Customer>(`${CUSTOMER} where id = $1`, [id]));
  if (!c) throw new RuleError('This customer is not in the list.');
  return c;
};

async function details(ctx: Ctx, input: Record<string, unknown>, except = 0) {
  const name = text(input.name, 'name', 'Enter the name of the customer.', 80), optional = (key: string, max: number) => (String(input[key] ?? '').trim() ? text(input[key], key, '', max) : null);
  if (await one(ctx.sql.query('select 1 from customer where lower(name) = lower($1) and id <> $2', [name, except]))) throw new RuleError('This name is already in the list.', { name: 'This name is already in the list.' });
  return { name, person: optional('person', 80), phone: optional('phone', 40), address: optional('address', 200) };
}

function amount(value: unknown, field: string, message: string): number {
  const v = parseNumber(value);
  if (v == null) throw new RuleError(message, { [field]: message });
  return v;
}

/** K1 and K10 */
export async function addCustomer(ctx: Ctx, input: Record<string, unknown>): Promise<{ id: number; name: string; limit: number | null }> {
  need(ctx, 'manageCredit');
  const d = await details(ctx, input), filled = (key: string) => String(input[key] ?? '').trim() !== '';
  const limit = can(ctx.user.role, 'setCreditLimit') && filled('limit') ? amount(input.limit, 'limit', 'Enter the limit in rupees.') : null;
  const old = filled('oldBalance') ? amount(input.oldBalance, 'oldBalance', 'Enter what they owe already, in rupees.') : 0;
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into customer (name, person, phone, address, credit_limit, old_balance, added_by, added_at) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id', [d.name, d.person, d.phone, d.address, limit, old, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'credit customer added', subject: 'customer', id, new: { ...d, limit, 'old balance': old }, summary: `${d.name}${limit == null ? ', no credit limit yet' : `, credit limit ${money(limit)}`}${old ? `, already owes ${money(old)}` : ''}` });
  return { id, name: d.name, limit };
}

export async function changeCustomer(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'manageCredit');
  const { name, person, phone, address } = await needCustomer(ctx.sql, id), d = await details(ctx, input, id);
  await ctx.sql.query('update customer set name = $2, person = $3, phone = $4, address = $5 where id = $1', [id, d.name, d.person, d.phone, d.address]);
  await audit(ctx, { action: 'credit customer changed', subject: 'customer', id, old: { name, person, phone, address }, new: d, summary: d.name });
}

/** K1: only the owner decides how much a customer may owe */
export async function setCreditLimit(ctx: Ctx, id: number, value: unknown) {
  need(ctx, 'setCreditLimit');
  const c = await needCustomer(ctx.sql, id), limit = amount(value, 'limit', 'Enter the limit in rupees.');
  if (limit === c.limit) throw new RuleError('This is already the limit.', { limit: 'This is already the limit.' });
  await ctx.sql.query('update customer set credit_limit = $2 where id = $1', [id, limit]);
  await audit(ctx, { action: 'credit limit set', subject: 'customer', id, old: c.limit, new: limit, summary: `${c.name}: ${c.limit == null ? '' : `${money(c.limit)} to `}${money(limit)}` });
}

/** K10: after it was entered, only the owner changes what a customer owed before the system */
export async function setOldBalance(ctx: Ctx, id: number, value: unknown, why: unknown) {
  need(ctx, 'setCreditLimit');
  const c = await needCustomer(ctx.sql, id), old = amount(value, 'oldBalance', 'Enter the old balance in rupees.'), reason = text(why, 'reason', 'Write what went wrong.');
  if (old === c.oldBalance) throw new RuleError('This is already the old balance.', { oldBalance: 'This is already the old balance.' });
  await ctx.sql.query('update customer set old_balance = $2 where id = $1', [id, old]);
  await audit(ctx, { action: 'old balance changed', subject: 'customer', id, old: c.oldBalance, new: old, reason, summary: `${c.name}: ${money(c.oldBalance)} to ${money(old)}` });
}

export async function setCustomerActive(ctx: Ctx, id: number, active: boolean) {
  need(ctx, 'manageCredit');
  const c = await needCustomer(ctx.sql, id);
  if (c.active === active) return;
  await ctx.sql.query('update customer set active = $2 where id = $1', [id, active]);
  await audit(ctx, { action: active ? 'credit allowed again' : 'credit stopped', subject: 'customer', id, old: { active: !active }, new: { active }, summary: c.name });
}

// Payments

export type Payment = { id: number; customerId: number; rupees: number; method: PayMethod; reference: string | null; paidOn: string; enteredBy: string; enteredAt: Date };
const PAYMENT = `select p.id, p.customer_id as "customerId", p.rupees::float8 as rupees, p.method, p.reference, p.paid_on::text as "paidOn", u.name as "enteredBy", p.entered_at as "enteredAt" from customer_payment p join app_user u on u.id = p.entered_by where p.cancelled_at is null`;

export async function payments(ctx: Ctx, customerId: number): Promise<Payment[]> {
  need(ctx, 'manageCredit');
  return ctx.sql.query<Payment>(`${PAYMENT} and p.customer_id = $1 order by p.paid_on desc, p.id desc`, [customerId]);
}

/** K8: paid to the manager, so it is not part of the money of a shift. Gives what the customer owes after it. */
export async function enterPayment(ctx: Ctx, customerId: number, input: Record<string, unknown>): Promise<{ name: string; rupees: number; owed: number }> {
  need(ctx, 'manageCredit');
  const c = await needCustomer(ctx.sql, customerId), errors: Record<string, string> = {}, rupees = parseNumber(input.rupees), method = String(input.method ?? '') as PayMethod, paidOn = String(input.paidOn ?? ''), reference = String(input.reference ?? '').trim().slice(0, 60) || null;
  if (!rupees) errors.rupees = 'Enter the amount.';
  if (!Object.hasOwn(PAY_METHODS, method)) errors.method = 'Choose how it was paid.';
  else if (method === 'cheque' && !reference) errors.reference = 'Enter the cheque number.';
  if (!isDay(paidOn)) errors.paidOn = 'Choose a date.'; else if (paidOn > dayOf(ctx.now)) errors.paidOn = 'This date is in the future. Enter the payment on the day the money comes in.';
  if (Object.keys(errors).length) throw new RuleError('Check the payment.', errors);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into customer_payment (customer_id, rupees, method, reference, paid_on, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6, $7) returning id', [customerId, rupees, method, reference, paidOn, ctx.user.id, ctx.now]);
  const { owed } = (await load(ctx.sql, ctx.now, customerId))[0];
  await audit(ctx, { action: 'credit payment entered', subject: 'customer_payment', id, new: rupees, summary: `${c.name}, ${plainDay(paidOn)}: ${money(rupees!)}, ${PAY_METHODS[method].toLowerCase()}${reference ? ` ${reference}` : ''}` });
  return { name: c.name, rupees: rupees!, owed };
}

/** K9: a payment that was typed wrong, or a cheque that came back */
export async function cancelPayment(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'manageCredit');
  const reason = text(why, 'reason', 'Write why it is taken out.'), p = await one(ctx.sql.query<Payment>(`${PAYMENT} and p.id = $1`, [id]));
  if (!p) throw new RuleError('This payment has already been taken out.');
  const earlier = dayOf(p.enteredAt) !== dayOf(ctx.now);
  if (earlier && !can(ctx.user.role, 'approve')) throw new RuleError('This payment was entered on an earlier day. Only the owner can take it out.');
  await ctx.sql.query('update customer_payment set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1', [id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: 'credit payment taken out', subject: 'customer_payment', id, old: p.rupees, reason, approvedBy: earlier ? ctx.user.id : null, summary: `${(await needCustomer(ctx.sql, p.customerId)).name}, ${plainDay(p.paidOn)}: ${money(p.rupees)}, ${PAY_METHODS[p.method].toLowerCase()}` });
}

// Bills

/** K6: puts everything up to a closed day that is not on a bill yet on one bill for each customer */
export async function makeBills(ctx: Ctx, input: Record<string, unknown>): Promise<{ ids: number[] }> {
  need(ctx, 'manageCredit');
  const upTo = String(input.upTo ?? ''), only = Number(input.customerId) || null, last = await lastClosedDay(ctx.sql);
  if (!isDay(upTo)) throw new RuleError('Choose a date.', { upTo: 'Choose a date.' });
  if (!last || upTo > last.day) throw new RuleError(`${longDay(upTo)} is not closed yet.`, { upTo: last ? `Choose ${longDay(last.day)} or earlier.` : 'No day is closed yet.' });
  const slips = (await unbilledSlips(ctx.sql, only)).filter((s) => s.day <= upTo), byCustomer = Map.groupBy(slips, (s) => s.customerId), dueOn = addDays(dayOf(ctx.now), (await getSettings(ctx.sql)).billDueDays), ids: number[] = [];
  if (!slips.length) throw new RuleError(`There is nothing to put on a bill up to ${longDay(upTo)}.`);
  for (const [customerId, mine] of byCustomer) {
    const [{ id }] = await ctx.sql.query<{ id: number }>('insert into bill (customer_id, up_to, due_on, made_by, made_at) values ($1, $2, $3, $4, $5) returning id', [customerId, upTo, dueOn, ctx.user.id, ctx.now]);
    for (const s of mine) await ctx.sql.query('insert into bill_line (bill_id, credit_slip_id, price, rupees) values ($1, $2, $3, $4)', [id, s.id, s.price, s.rupees]);
    const total = sum(mine.map((s) => s.rupees!));
    await audit(ctx, { action: 'bill made', subject: 'bill', id, new: total, summary: `Bill ${id}, ${mine[0].customer}, up to ${plainDay(upTo)}: ${money(total)}, to pay by ${plainDay(dueOn)}` });
    ids.push(id);
  }
  return { ids };
}

/** K7: a bill never changes. A wrong one is taken out, and its slips go on the next one. */
export async function cancelBill(ctx: Ctx, id: number, why: unknown): Promise<number> {
  need(ctx, 'manageCredit');
  const reason = text(why, 'reason', 'Write why it is taken out.'), b = await one(ctx.sql.query<{ customerId: number; name: string }>('select b.customer_id as "customerId", c.name from bill b join customer c on c.id = b.customer_id where b.id = $1 and b.cancelled_at is null', [id]));
  if (!b) throw new RuleError('This bill has already been taken out.');
  await ctx.sql.query('update bill set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1', [id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: 'bill taken out', subject: 'bill', id, reason, summary: `Bill ${id}, ${b.name}` });
  return b.customerId;
}

export async function findBill(ctx: Ctx, id: number): Promise<{ bill: Bill; customer: Account; slips: Slip[] } | null> {
  need(ctx, 'manageCredit');
  const row = await one(ctx.sql.query<{ customerId: number }>('select customer_id as "customerId" from bill where id = $1 and cancelled_at is null', [id])), customer = row && (await account(ctx, row.customerId));
  return customer ? { bill: customer.bills.find((b) => b.id === id)!, customer, slips: await billSlips(ctx.sql, id) } : null;
}

// The station's own details, printed at the top of a bill

export type Letterhead = { name: string; address: string | null; phone: string | null };
export const letterhead = async (sql: Sql) => (await sql.query<Letterhead>('select name, address, phone from station'))[0];

export async function setLetterhead(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, 'setUp');
  const { address: oldAddress, phone: oldPhone } = await letterhead(ctx.sql), get = (key: string, max: number) => (String(input[key] ?? '').trim() ? text(input[key], key, '', max) : null), address = get('address', 200), phone = get('phone', 60);
  await ctx.sql.query('update station set address = $1, phone = $2', [address, phone]);
  await audit(ctx, { action: 'bill details changed', subject: 'station', old: { address: oldAddress, phone: oldPhone }, new: { address, phone }, summary: 'Address and phone number on the bills' });
}
