import { billUpTo, payOff, PAY_METHODS, type Debt, type PayMethod } from '@/domain/credit';
import { exactLitres, money, parseNumber, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { addDays, dayOf, isDay, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { billSlips, customerSlips, unbilledSlips, vehicleOf, type Slip } from './slips';
import { lastClosedDay } from './station';

export type Customer = {
  id: number; name: string; person: string | null; phone: string | null; address: string | null; vatNo: string | null;
  /** Null until the owner sets it */ limit: number | null; /** K6: how often they get a bill, and how long they have to pay it */ payDays: number; oldBalance: number; active: boolean;
};
export type Bill = { id: number; customerId: number; from: string; upTo: string; dueOn: string; madeAt: Date; madeBy: string; slips: number; rupees: number; /** Still to pay (K8) */ left: number; late: boolean; /** The number of its tax invoice (K15) */ taxNumber: string | null };
export type OpenSlip = Slip & { /** Still to pay, when a payment was for this slip */ left: number };
export type Account = Customer & {
  /** Everything together. Below zero: paid ahead. */
  owed: number;
  /** Paid beyond the old balance and the bills. It pays off the next bill (K8). */
  ahead: number;
  /** Left of the old balance, on fuel that is not on a bill yet, and on late bills */
  oldLeft: number; notBilled: number; late: number;
  bills: Bill[]; open: OpenSlip[];
  /** K6: up to which day it is time for a bill */
  billUpTo: string | null;
  /** K5: owes more than the limit */
  over: boolean;
  /** K1 and K5: no limit yet, or nothing left of it */
  askFirst: boolean;
};

const CUSTOMER = 'select id, name, person, phone, address, vat_no as "vatNo", credit_limit::float8 as "limit", pay_days as "payDays", old_balance::float8 as "oldBalance", active from customer';
const sum = (list: number[]) => round2(list.reduce((a, v) => a + v, 0));

async function load(sql: Sql, now: Date, id: number | null = null): Promise<Account[]> {
  const customers = await sql.query<Customer>(`${CUSTOMER} where $1::int is null or id = $1 order by active desc, lower(name)`, [id]), slips = await unbilledSlips(sql, id), today = dayOf(now), last = (await lastClosedDay(sql))?.day;
  const bills = await sql.query<Omit<Bill, 'left' | 'late'>>(
    `select b.id, b.customer_id as "customerId", min(d.day)::text as "from", b.up_to::text as "upTo", b.due_on::text as "dueOn", b.made_at as "madeAt", u.name as "madeBy", count(*)::int as slips, sum(l.rupees)::float8 as rupees,
       (select t.number from tax_invoice t where t.bill_id = b.id and t.cancelled_at is null) as "taxNumber"
     from bill b join bill_line l on l.bill_id = b.id join credit_slip s on s.id = l.credit_slip_id join stock_day d on d.id = s.stock_day_id join app_user u on u.id = b.made_by
     where b.cancelled_at is null and ($1::int is null or b.customer_id = $1) group by b.id, u.name order by b.id`, [id]);
  // A payment for a slip follows the slip onto its bill. When its bill was taken out, it counts for the oldest amount.
  const paid = await sql.query<{ customerId: number; rupees: number; key: string | null }>(
    `select p.customer_id as "customerId", p.rupees::float8 as rupees, coalesce('bill ' || p.bill_id, (select 'bill ' || b.id from bill_line l join bill b on b.id = l.bill_id where l.credit_slip_id = p.credit_slip_id and b.cancelled_at is null), 'slip ' || p.credit_slip_id) as key
     from customer_payment p where p.cancelled_at is null and p.customer_id is not null and ($1::int is null or p.customer_id = $1) order by p.paid_on, p.id`, [id]);
  return customers.map((c) => {
    const mine = bills.filter((b) => b.customerId === c.id), fuel = slips.filter((s) => s.customerId === c.id);
    const debts: Debt[] = [{ key: 'old', rupees: c.oldBalance }, ...mine.map((b) => ({ key: `bill ${b.id}`, rupees: b.rupees })), ...fuel.map((s) => ({ key: `slip ${s.id}`, rupees: s.rupees ?? 0, alone: true }))];
    const { left, ahead } = payOff(debts, paid.filter((p) => p.customerId === c.id)), oldLeft = left[0];
    const settled = mine.map((b, i): Bill => ({ ...b, left: left[i + 1], late: left[i + 1] > 0 && b.dueOn < today })), open = fuel.map((s, i): OpenSlip => ({ ...s, left: left[i + 1 + mine.length] }));
    const notBilled = sum(open.map((s) => s.left)), owed = round2(sum(left) - ahead);
    return {
      ...c, owed, ahead, oldLeft, notBilled, late: sum(settled.filter((b) => b.late).map((b) => b.left)), bills: settled, open, billUpTo: billUpTo(c.payDays, open.find((s) => s.left > 0)?.day, last),
      over: c.limit != null && owed > c.limit, askFirst: c.limit == null || owed >= c.limit,
    };
  });
}

export async function accounts(ctx: Ctx): Promise<Account[]> { need(ctx, 'manageCredit'); return load(ctx.sql, ctx.now); }
export async function account(ctx: Ctx, id: number): Promise<Account | null> { need(ctx, 'manageCredit'); return (await load(ctx.sql, ctx.now, id))[0] ?? null; }

/** K5 and K9: how many customers are over their limit or late, for the manager and the owner */
export const countCreditWarnings = async (sql: Sql, now: Date) => (await load(sql, now)).filter((a) => a.over || a.late).length;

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
  const payDays = parseNumber(input.payDays), vatNo = vatNumber(input.vatNo);
  if (payDays == null || !Number.isInteger(payDays) || payDays < 1 || payDays > 365) throw new RuleError('Enter the days to pay.', { payDays: 'Enter a number of days from 1 to 365.' });
  return { name, person: optional('person', 80), phone: optional('phone', 40), address: optional('address', 200), payDays, vatNo };
}

/** K15: 9 digits, or with the ending that the tax office prints after them */
function vatNumber(value: unknown): string | null {
  const v = String(value ?? '').replace(/\s/g, '');
  if (v && !/^\d{9}(-\d{4})?$/.test(v)) throw new RuleError('Check the VAT number.', { vatNo: 'A VAT number has 9 digits, or 9 digits, a dash and 4 more.' });
  return v || null;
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
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into customer (name, person, phone, address, pay_days, vat_no, credit_limit, old_balance, added_by, added_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id', [d.name, d.person, d.phone, d.address, d.payDays, d.vatNo, limit, old, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'credit customer added', subject: 'customer', id, new: { ...d, limit, 'old balance': old }, summary: `${d.name}${limit == null ? ', no credit limit yet' : `, credit limit ${money(limit)}`}${old ? `, already owes ${money(old)}` : ''}` });
  return { id, name: d.name, limit };
}

export async function changeCustomer(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'manageCredit');
  const { name, person, phone, address, payDays, vatNo } = await needCustomer(ctx.sql, id), d = await details(ctx, input, id);
  await ctx.sql.query('update customer set name = $2, person = $3, phone = $4, address = $5, pay_days = $6, vat_no = $7 where id = $1', [id, d.name, d.person, d.phone, d.address, d.payDays, d.vatNo]);
  await audit(ctx, { action: 'credit customer changed', subject: 'customer', id, old: { name, person, phone, address, payDays, vatNo }, new: d, summary: d.name });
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

/** what: Bill 12, or Slip 503. Null for the whole account. */
export type Payment = { id: number; customerId: number; rupees: number; method: PayMethod; reference: string | null; paidOn: string; what: string | null; enteredBy: string; enteredAt: Date };
const PAYMENT = `select p.id, p.customer_id as "customerId", p.rupees::float8 as rupees, p.method, p.reference, p.paid_on::text as "paidOn", coalesce('Bill ' || p.bill_id, 'Slip ' || s.slip_no) as what, u.name as "enteredBy", p.entered_at as "enteredAt"
  from customer_payment p join app_user u on u.id = p.entered_by left join credit_slip s on s.id = p.credit_slip_id where p.cancelled_at is null and p.customer_id is not null`;

export async function payments(ctx: Ctx, customerId: number): Promise<Payment[]> {
  need(ctx, 'manageCredit');
  return ctx.sql.query<Payment>(`${PAYMENT} and p.customer_id = $1 order by p.paid_on desc, p.id desc`, [customerId]);
}

/** K8: what a payment can be for besides the whole account */
export const payable = (a: Account): { value: string; text: string; left: number }[] => [
  ...a.bills.filter((b) => b.left > 0).map((b) => ({ value: `bill-${b.id}`, text: `Bill ${b.id}, ${plainDay(b.upTo)}, ${money(b.left)}`, left: b.left })),
  ...a.open.filter((s) => s.left > 0).map((s) => ({ value: `slip-${s.id}`, text: `Slip ${s.slipNo}, ${plainDay(s.day)}, ${money(s.left)}`, left: s.left })),
];

/** K8: paid to the manager, so it is not part of the money of a shift. Gives what the customer owes after it. */
export async function enterPayment(ctx: Ctx, customerId: number, input: Record<string, unknown>): Promise<{ name: string; rupees: number; owed: number }> {
  need(ctx, 'manageCredit');
  await needCustomer(ctx.sql, customerId);
  const [c] = await load(ctx.sql, ctx.now, customerId), errors: Record<string, string> = {}, rupees = parseNumber(input.rupees), method = String(input.method ?? '') as PayMethod, paidOn = String(input.paidOn ?? ''), reference = String(input.reference ?? '').trim().slice(0, 60) || null;
  const wanted = String(input.what ?? ''), what = payable(c).find((x) => x.value === wanted), [kind, target] = wanted.split('-');
  if (wanted && !what) errors.what = 'This is already paid. Load the page again.';
  if (!rupees) errors.rupees = 'Enter the amount.';
  if (!Object.hasOwn(PAY_METHODS, method)) errors.method = 'Choose how it was paid.';
  else if (method === 'cheque' && !reference) errors.reference = 'Enter the cheque number.';
  if (!isDay(paidOn)) errors.paidOn = 'Choose a date.'; else if (paidOn > dayOf(ctx.now)) errors.paidOn = 'This date is in the future. Enter the payment on the day the money comes in.';
  if (Object.keys(errors).length) throw new RuleError('Check the payment.', errors);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into customer_payment (customer_id, rupees, method, reference, paid_on, bill_id, credit_slip_id, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id',
    [customerId, rupees, method, reference, paidOn, what && kind === 'bill' ? Number(target) : null, what && kind === 'slip' ? Number(target) : null, ctx.user.id, ctx.now]);
  const { owed } = (await load(ctx.sql, ctx.now, customerId))[0];
  await audit(ctx, { action: 'credit payment entered', subject: 'customer_payment', id, new: rupees, summary: `${c.name}, ${plainDay(paidOn)}: ${money(rupees!)}, ${PAY_METHODS[method].toLowerCase()}${reference ? ` ${reference}` : ''}${what ? `, for ${what.text.split(',')[0].toLowerCase()}` : ''}` });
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

async function insertBill(ctx: Ctx, c: Account, slips: Slip[], upTo: string): Promise<number> {
  const dueOn = addDays(dayOf(ctx.now), c.payDays), total = sum(slips.map((s) => s.rupees!));
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into bill (customer_id, up_to, due_on, made_by, made_at) values ($1, $2, $3, $4, $5) returning id', [c.id, upTo, dueOn, ctx.user.id, ctx.now]);
  for (const s of slips) await ctx.sql.query('insert into bill_line (bill_id, credit_slip_id, price, rupees) values ($1, $2, $3, $4)', [id, s.id, s.price, s.rupees]);
  await audit(ctx, { action: 'bill made', subject: 'bill', id, new: total, summary: `Bill ${id}, ${c.name}, up to ${plainDay(upTo)}: ${money(total)}, to pay by ${plainDay(dueOn)}` });
  return id;
}

/** K6: one bill for every customer whose days are over, with all their fuel of the closed days that is not on a bill yet */
export async function makeDueBills(ctx: Ctx): Promise<{ ids: number[] }> {
  need(ctx, 'manageCredit');
  const ids: number[] = [];
  for (const c of await load(ctx.sql, ctx.now)) if (c.billUpTo) ids.push(await insertBill(ctx, c, c.open.filter((s) => s.left > 0 && s.day <= c.billUpTo!), c.billUpTo));
  if (!ids.length) throw new RuleError('It is not time for a bill for any customer.');
  return { ids };
}

/** K6: a bill with the slips the manager ticks, at any time. It can be a single slip, also one of today. */
export async function makeBill(ctx: Ctx, customerId: number, input: Record<string, unknown>): Promise<number> {
  need(ctx, 'manageCredit');
  await needCustomer(ctx.sql, customerId);
  const [c] = await load(ctx.sql, ctx.now, customerId), chosen = Object.keys(input).filter((k) => k.startsWith('slip-') && input[k] === 'on').map((k) => Number(k.slice(5))), slips = c.open.filter((s) => chosen.includes(s.id));
  if (!chosen.length) throw new RuleError('Tick the slips for this bill.', { slips: 'Tick the slips for this bill.' });
  if (slips.length !== chosen.length) throw new RuleError('One of these slips has changed or is on a bill already. Load the page again.');
  const unpriced = slips.find((s) => s.price == null);
  if (unpriced) throw new RuleError(`There is no price for ${unpriced.fuel} on ${plainDay(unpriced.day)}.`);
  return insertBill(ctx, c, slips, slips.at(-1)!.day);
}

/** K7: a bill never changes. A wrong one is taken out, and its slips go on the next one. */
export async function cancelBill(ctx: Ctx, id: number, why: unknown): Promise<number> {
  need(ctx, 'manageCredit');
  const reason = text(why, 'reason', 'Write why it is taken out.'), b = await one(ctx.sql.query<{ customerId: number; name: string; tax: string | null }>(
    'select b.customer_id as "customerId", c.name, (select t.number from tax_invoice t where t.bill_id = b.id and t.cancelled_at is null) as tax from bill b join customer c on c.id = b.customer_id where b.id = $1 and b.cancelled_at is null', [id]));
  if (!b) throw new RuleError('This bill has already been taken out.');
  if (b.tax) throw new RuleError(`Tax invoice ${b.tax} was made from this bill. The owner has to cancel that first.`);
  await ctx.sql.query('update bill set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1', [id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: 'bill taken out', subject: 'bill', id, reason, summary: `Bill ${id}, ${b.name}` });
  return b.customerId;
}

export async function findBill(ctx: Ctx, id: number): Promise<{ bill: Bill; customer: Account; slips: Slip[] } | null> {
  need(ctx, 'manageCredit');
  const row = await one(ctx.sql.query<{ customerId: number }>('select customer_id as "customerId" from bill where id = $1 and cancelled_at is null', [id])), customer = row && (await account(ctx, row.customerId));
  return customer ? { bill: customer.bills.find((b) => b.id === id)!, customer, slips: await billSlips(ctx.sql, id) } : null;
}

// The account of a customer over a period

export type Entry = { key: string; day: string; what: string; charged: number | null; paid: number | null; balance: number };
export type Statement = { customer: Account; from: string; to: string; opening: number; entries: Entry[]; charged: number; paid: number; closing: number };

/** K16: everything a customer took and paid, with what they owed after each line */
export async function statement(ctx: Ctx, customerId: number, wantedFrom: unknown, wantedTo: unknown): Promise<Statement | null> {
  const customer = await account(ctx, customerId), today = dayOf(ctx.now);
  if (!customer) return null;
  const to = isDay(wantedTo) && wantedTo <= today ? wantedTo : today, from = isDay(wantedFrom) && wantedFrom <= to ? wantedFrom : `${to.slice(0, 7)}-01`;
  const lines = [
    ...(await customerSlips(ctx.sql, customerId)).map((s) => ({ key: `s${s.id}`, day: s.day, what: `Slip ${s.slipNo}: ${exactLitres(s.litres)} of ${s.fuel}, ${vehicleOf(s)}${s.receiver ? `, ${s.receiver}` : ''}`, charged: s.rupees ?? 0, paid: null })),
    ...(await payments(ctx, customerId)).reverse().map((p) => ({ key: `p${p.id}`, day: p.paidOn, what: `Paid by ${PAY_METHODS[p.method].toLowerCase()}${p.reference ? ` ${p.reference}` : ''}${p.what ? `, for ${p.what.toLowerCase()}` : ''}`, charged: null, paid: p.rupees })),
  ].filter((l) => l.day <= to).sort((a, b) => a.day.localeCompare(b.day)), before = lines.filter((l) => l.day < from), mine = lines.filter((l) => l.day >= from);
  const total = (list: typeof lines, of: 'charged' | 'paid') => sum(list.map((l) => l[of] ?? 0)), opening = round2(customer.oldBalance + total(before, 'charged') - total(before, 'paid'));
  let balance = opening;
  const entries = mine.map((l): Entry => ({ ...l, balance: (balance = round2(balance + (l.charged ?? 0) - (l.paid ?? 0))) }));
  return { customer, from, to, opening, entries, charged: total(mine, 'charged'), paid: total(mine, 'paid'), closing: balance };
}

/** B9: what the customers owed at the end of a day, the most first. Below zero: paid ahead. */
export async function owedOn(ctx: Ctx, day: string): Promise<{ id: number; name: string; owed: number }[]> {
  need(ctx, 'manageCredit');
  const customers = await ctx.sql.query<Customer>(CUSTOMER), slips = (await customerSlips(ctx.sql)).filter((s) => s.day <= day);
  const paid = await ctx.sql.query<{ id: number; rupees: number }>('select customer_id as id, sum(rupees)::float8 as rupees from customer_payment where cancelled_at is null and customer_id is not null and paid_on <= $1 group by customer_id', [day]);
  return customers.map((c) => ({ id: c.id, name: c.name, owed: round2(c.oldBalance + sum(slips.filter((s) => s.customerId === c.id).map((s) => s.rupees ?? 0)) - (paid.find((p) => p.id === c.id)?.rupees ?? 0)) }))
    .filter((c) => c.owed !== 0).sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name));
}

// The station's own details, printed at the top of a bill

export type Letterhead = { /** The name on the bills */ name: string; address: string | null; phone: string | null; /** K15: for tax invoices */ vatName: string | null; vatNo: string | null; invoiceCode: string | null; /** The last number used before the system */ lastInvoice: number; supplyPlace: string | null };
export const letterhead = async (sql: Sql) => (await sql.query<Letterhead>('select coalesce(bill_name, name) as name, address, phone, vat_name as "vatName", vat_no as "vatNo", invoice_code as "invoiceCode", last_invoice as "lastInvoice", supply_place as "supplyPlace" from station'))[0];

export async function setLetterhead(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, 'setUp');
  const old = await letterhead(ctx.sql), last = String(input.lastInvoice ?? '').trim(), get = (key: string, max: number) => (String(input[key] ?? '').trim() ? text(input[key], key, '', max) : null);
  const next = { name: get('name', 120) ?? old.name, address: get('address', 200), phone: get('phone', 60), vatName: get('vatName', 120), vatNo: vatNumber(input.vatNo), invoiceCode: String(input.invoiceCode ?? '').trim().toUpperCase() || null, lastInvoice: last ? parseNumber(last) ?? -1 : 0, supplyPlace: get('supplyPlace', 60) };
  if (next.invoiceCode && !/^[A-Z0-9]{1,15}$/.test(next.invoiceCode)) throw new RuleError('Check the invoice code.', { invoiceCode: 'Use 1 to 15 letters and numbers, without spaces.' });
  if (!Number.isInteger(next.lastInvoice) || next.lastInvoice < 0 || next.lastInvoice > 1e6) throw new RuleError('Check the last invoice number.', { lastInvoice: 'Enter only the number at the end, such as 14.' });
  await ctx.sql.query('update station set address = $1, phone = $2, vat_name = $3, vat_no = $4, invoice_code = $5, bill_name = $6, last_invoice = $7, supply_place = $8', [next.address, next.phone, next.vatName, next.vatNo, next.invoiceCode, next.name, next.lastInvoice, next.supplyPlace]);
  await audit(ctx, { action: 'bill details changed', subject: 'station', old, new: next, summary: 'What is printed at the top of the bills and tax invoices' });
}
