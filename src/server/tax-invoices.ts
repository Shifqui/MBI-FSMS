import { taxNumber, withoutVat } from '@/domain/credit';
import { money } from '@/domain/numbers';
import { dayOf, isDay, plainDay } from '@/domain/time';
import { findBill, letterhead } from './accounts';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { getSettings } from './settings';

type Party = { name: string; address: string; phone: string | null; vatNo: string };
export type TaxInvoice = {
  id: number; number: string; billId: number; customerId: number; vatPercent: number; seller: Party; buyer: Party; day: string; place: string | null; madeAt: Date; madeBy: string;
  /** From the first fuel on the bill to the last day of the bill */
  from: string; to: string; sums: ReturnType<typeof withoutVat>;
  cancelled: { by: string; reason: string } | null;
};

/** The code between the month and the number of an invoice, until the station enters its own */
export const INVOICE_CODE = 'MBI';

/** K15: what still has to be entered before a tax invoice can be made */
export async function taxInvoiceNeeds(ctx: Ctx, customer: { address: string | null; vatNo: string | null }): Promise<{ station: string[]; customer: string[] }> {
  const s = await letterhead(ctx.sql), missing = (list: [unknown, string][]) => list.filter(([v]) => !v).map(([, name]) => name);
  return { station: missing([[s.vatNo, 'VAT number'], [s.address, 'address']]), customer: missing([[customer.vatNo, 'VAT number'], [customer.address, 'address']]) };
}

/** K15: made from a bill, when a customer asks for it. Its number follows the last one, and is never used again. day: the date on it. */
export async function makeTaxInvoice(ctx: Ctx, billId: number, day: unknown): Promise<string> {
  need(ctx, 'manageCredit');
  const found = await findBill(ctx, billId);
  if (!found) throw new RuleError('This bill has been taken out.');
  const { bill, customer } = found, s = await letterhead(ctx.sql), missing = await taxInvoiceNeeds(ctx, customer), today = dayOf(ctx.now);
  if (bill.taxNumber) throw new RuleError(`This bill already has tax invoice ${bill.taxNumber}.`);
  if (missing.station.length || missing.customer.length) throw new RuleError(`Enter the ${[...(missing.station.length ? [`${missing.station.join(' and ')} of the station`] : []), ...(missing.customer.length ? [`${missing.customer.join(' and ')} of ${customer.name}`] : [])].join(' and the ')} first.`);
  if (!isDay(day) || day < bill.upTo || day > today) throw new RuleError('Check the date.', { day: `Choose a date from ${plainDay(bill.upTo)}, the last day of the bill, up to today.` });
  const [{ serial }] = await ctx.sql.query<{ serial: number }>('select greatest(coalesce(max(serial), 0), $1::int) + 1 as serial from tax_invoice', [s.lastInvoice]), number = taxNumber(day, s.invoiceCode ?? INVOICE_CODE, serial), { vatPercent } = await getSettings(ctx.sql);
  const [{ id }] = await ctx.sql.query<{ id: number }>(
    `insert into tax_invoice (serial, number, bill_id, invoice_date, supply_place, buyer_phone, vat_percent, seller_name, seller_address, seller_phone, seller_vat_no, buyer_name, buyer_address, buyer_vat_no, made_by, made_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) returning id`,
    [serial, number, billId, day, s.supplyPlace, customer.phone, vatPercent, s.vatName ?? s.name, s.address, s.phone, s.vatNo, customer.name, customer.address, customer.vatNo, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'tax invoice made', subject: 'tax_invoice', id, new: bill.rupees, summary: `${number}, ${customer.name}, bill ${billId}: ${money(bill.rupees)}` });
  return number;
}

/** K15: the newest one of a bill. A cancelled one can still be read. */
export async function taxInvoiceOf(ctx: Ctx, billId: number): Promise<TaxInvoice | null> {
  need(ctx, 'manageCredit');
  const row = await one(ctx.sql.query<Omit<TaxInvoice, 'from' | 'sums'>>(
    `select t.id, t.number, t.bill_id as "billId", b.customer_id as "customerId", t.vat_percent::float8 as "vatPercent", json_build_object('name', t.seller_name, 'address', t.seller_address, 'vatNo', t.seller_vat_no, 'phone', t.seller_phone) as seller,
       json_build_object('name', t.buyer_name, 'address', t.buyer_address, 'vatNo', t.buyer_vat_no, 'phone', t.buyer_phone) as buyer, t.invoice_date::text as day, t.supply_place as place, b.up_to::text as "to", t.made_at as "madeAt", u.name as "madeBy", case when t.cancelled_at is not null then json_build_object('by', x.name, 'reason', t.cancel_reason) end as cancelled
     from tax_invoice t join bill b on b.id = t.bill_id join app_user u on u.id = t.made_by left join app_user x on x.id = t.cancelled_by where t.bill_id = $1 order by t.id desc limit 1`, [billId]));
  if (!row) return null;
  // A bill keeps the slips, the price and the rupees it was made with (K7)
  const lines = await ctx.sql.query<{ day: string; fuel: string; litres: number; price: number; rupees: number }>(
    `select d.day::text as day, f.name as fuel, s.litres::float8 as litres, l.price::float8 as price, l.rupees::float8 as rupees from bill_line l join credit_slip s on s.id = l.credit_slip_id join stock_day d on d.id = s.stock_day_id join fuel f on f.id = s.fuel_id where l.bill_id = $1 order by d.day, s.id`, [billId]);
  return { ...row, from: lines[0].day, sums: withoutVat(lines, row.vatPercent) };
}

/** K15: only the owner cancels one. It stays on record with its number. */
export async function cancelTaxInvoice(ctx: Ctx, id: number, why: unknown): Promise<number> {
  need(ctx, 'approve');
  const reason = text(why, 'reason', 'Write why it is cancelled.'), t = await one(ctx.sql.query<{ number: string; billId: number }>('update tax_invoice set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1 and cancelled_at is null returning number, bill_id as "billId"', [id, ctx.now, ctx.user.id, reason]));
  if (!t) throw new RuleError('This tax invoice has already been cancelled.');
  await audit(ctx, { action: 'tax invoice cancelled', subject: 'tax_invoice', id, reason, approvedBy: ctx.user.id, summary: `${t.number}, bill ${t.billId}` });
  return t.billId;
}
