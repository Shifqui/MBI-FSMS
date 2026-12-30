import { SUPPLIER } from '@/domain/defaults';
import { litres as show, round2 } from '@/domain/numbers';
import { chatNumber, messageText, PRODUCTS, readOrder, type MessageFacts } from '@/domain/supplier-message';
import { addDays, at, dayOf, plainDay } from '@/domain/time';
import { letterhead } from './accounts';
import { resultsBetween } from './closing';
import type { Sql } from './db';
import { audit, need, one, RuleError, type Ctx } from './context';
import { getSettings } from './settings';
import { lastClosedDay, listFuels, openDay, type Day } from './station';
import { openAlerts, tankLevels } from './stock';

// What the station types in once (B11)

export type MessageDetails = { dealerNo: string | null; /** Null: the name on the bills */ dealerName: string | null; /** As it was typed */ phone: string | null };
export const messageDetails = async (sql: Sql) => (await sql.query<MessageDetails>('select dealer_no as "dealerNo", dealer_name as "dealerName", message_phone as phone from station'))[0];

export async function setMessageDetails(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, 'setUp');
  const errors: Record<string, string> = {}, get = (key: string, max: number) => { const v = String(input[key] ?? '').trim().replace(/\s+/g, ' '); if (v.length > max) errors[key] = `Use ${max} characters or fewer.`; return v || null; };
  const old = await messageDetails(ctx.sql), next: MessageDetails = { dealerNo: get('dealerNo', 40), dealerName: get('dealerName', 120), phone: get('phone', 40) };
  if (!next.dealerNo) errors.dealerNo = 'Enter the dealer account number.';
  if (next.phone && !chatNumber(next.phone)) errors.phone = 'Enter the whole number, such as 077 123 4567, or leave it empty.';
  if (Object.keys(errors).length) throw new RuleError('Check the details.', errors);
  await ctx.sql.query('update station set dealer_no = $1, dealer_name = $2, message_phone = $3', [next.dealerNo, next.dealerName, next.phone]);
  await audit(ctx, { action: 'daily message details changed', subject: 'station', old, new: next, summary: `What the daily message to ${SUPPLIER} holds` });
}

// The message of a day (B11 and B12)

export type Sent = { id: number; day: string; text: string; orders: Record<string, number>; bowser: string | null; deliveryDay: string | null; by: string; at: Date };
const SENT = `select m.id, d.day::text as day, m.text, m.orders, m.bowser_no as bowser, m.delivery_day::text as "deliveryDay", u.name as by, m.sent_at as at
  from supplier_message m join stock_day d on d.id = m.stock_day_id join app_user u on u.id = m.sent_by where m.cancelled_at is null`;
const LOOK_BACK = 14;
/** The newest first */
export async function sentMessages(ctx: Ctx): Promise<Sent[]> { need(ctx, 'sendMessage'); return ctx.sql.query<Sent>(`${SENT} and d.day > $1 order by m.id desc`, [addDays(dayOf(ctx.now), -LOOK_BACK)]); }

async function factsOf(ctx: Ctx, day: Day): Promise<{ facts: MessageFacts | null; unnamed: string[] }> {
  const { dealerNo, dealerName } = await messageDetails(ctx.sql), rows = await resultsBetween(ctx, day.day, day.day), fuels = (await listFuels(ctx.sql)).filter((f) => rows.some((r) => r.fuelId === f.id)), unnamed = fuels.filter((f) => !f.supplierCode).map((f) => f.name);
  if (!dealerNo) return { facts: null, unnamed };
  const sum = (fuelId: number, key: 'sold' | 'book') => round2(rows.filter((r) => r.fuelId === fuelId).reduce((a, r) => a + r[key], 0));
  return { facts: { dealerNo, name: dealerName ?? (await letterhead(ctx.sql)).name, day: day.day, fuels: fuels.flatMap((f) => (f.supplierCode ? [{ code: f.supplierCode, sold: sum(f.id, 'sold'), stock: sum(f.id, 'book') }] : [])) }, unnamed };
}

export type Draft = {
  dayId: number; day: string; /** Null until the dealer number is entered */ facts: MessageFacts | null;
  /** The order form. litres: what to order now, because the fuel is low (B12) */
  products: { code: string; /** Null when the station does not sell it */ fuel: string | null; litres: number | null; note: string }[];
  bowser: string; deliveryDay: string; today: string;
  /** Digits only, for the link */ phone: string | null;
  /** Fuels that are left out, because their name on the order form is missing */ unnamed: string[]; sent: Sent | null;
  /** Another day waits to be closed before its message can be made */ behind: string | null;
};

/** B12: the message for the last closed day. The order is what the stock rules say (L6), unless it was asked for already. */
export async function messageDraft(ctx: Ctx): Promise<Draft | null> {
  need(ctx, 'sendMessage');
  const { sql } = ctx, day = await lastClosedDay(sql), open = await openDay(sql), today = dayOf(ctx.now);
  if (!day) return null;
  const { facts, unnamed } = await factsOf(ctx, day), levels = await tankLevels(ctx), alerts = await openAlerts(sql), sent = await sentMessages(ctx), fuels = await listFuels(sql), { phone } = await messageDetails(sql);
  const arrived = await sql.query<{ fuelId: number; at: Date }>(`select t.fuel_id as "fuelId", max(d.arrived_at) as at from delivery d join tank t on t.id = d.tank_id where d.status <> 'cancelled' and d.replaced_by_id is null group by t.fuel_id`);
  const codes = [...PRODUCTS, ...fuels.flatMap((f) => (f.supplierCode && !PRODUCTS.includes(f.supplierCode) && levels.some((l) => l.tank.fuelId === f.id) ? [f.supplierCode] : []))];
  const products = codes.map((code): Draft['products'][number] => {
    const fuel = fuels.find((f) => f.supplierCode === code), mine = levels.filter((l) => l.tank.fuelId === fuel?.id);
    if (!fuel || !mine.length) return { code, fuel: null, litres: null, note: '' };
    const low = mine.filter((l) => l.check.level !== 'ok' || alerts.some((a) => a.tankId === l.tank.id)), came = arrived.find((a) => a.fuelId === fuel.id)?.at;
    // An order of an earlier message that has not come yet. A message that is made again for the same day starts from its own order.
    const asked = sent.find((m) => m.day !== day.day && m.orders[code] && (!came || came < m.at));
    if (asked) return { code, fuel: fuel.name, litres: null, note: `${show(asked.orders[code])} L was asked for on ${plainDay(dayOf(asked.at))}, for ${plainDay(asked.deliveryDay!)}, and has not come yet.` };
    if (mine.some((l) => l.waiting)) return { code, fuel: fuel.name, litres: null, note: 'A delivery is waiting to be confirmed.' };
    return low.length ? { code, fuel: fuel.name, litres: low.length * fuel.orderLitres, note: `Low. ${low.map((l) => l.plan).join(' ')}` } : { code, fuel: fuel.name, litres: null, note: 'No need to order yet.' };
  });
  return {
    dayId: day.id, day: day.day, facts, products, today, unnamed, phone: phone && chatNumber(phone), sent: sent.find((m) => m.day === day.day) ?? null,
    bowser: sent.find((m) => m.bowser)?.bowser ?? '', deliveryDay: levels.map((l) => l.check.arrives).sort()[0] ?? addDays(today, 1), behind: open && open.day < today ? open.day : null,
  };
}

/** B12: saved when the person opens WhatsApp with it. The system can't see whether it was sent there. */
export async function saveMessage(ctx: Ctx, input: Record<string, unknown>): Promise<{ day: string }> {
  need(ctx, 'sendMessage');
  const day = await lastClosedDay(ctx.sql);
  if (!day || day.id !== Number(input.dayId)) throw new RuleError('Another day has been closed since. Load the page again.');
  const { facts } = await factsOf(ctx, day), { order, errors } = readOrder(input, dayOf(ctx.now));
  if (!facts) throw new RuleError('Enter the dealer account number on the Setup page first.');
  if (Object.keys(errors).length || Object.keys(order.litres).some((c) => !PRODUCTS.includes(c) && !facts.fuels.some((f) => f.code === c))) throw new RuleError('Check the order.', errors);
  const ordered = Object.entries(order.litres), text = messageText(facts, order);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into supplier_message (stock_day_id, text, orders, bowser_no, delivery_day, sent_by, sent_at) values ($1, $2, $3::jsonb, $4, $5, $6, $7) returning id',
    [day.id, text, JSON.stringify(order.litres), ordered.length ? order.bowser : null, ordered.length ? order.deliveryDay : null, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'daily message sent', subject: 'supplier_message', id, summary: `${SUPPLIER}, for ${plainDay(day.day)}: ${ordered.length ? `${ordered.map(([code, v]) => `${show(v)} L of ${code}`).join(' and ')} ordered for ${plainDay(order.deliveryDay)}` : 'nothing ordered'}` });
  return { day: day.day };
}

export async function takeBackMessage(ctx: Ctx, id: number): Promise<{ day: string }> {
  need(ctx, 'sendMessage');
  const m = await one(ctx.sql.query<Sent>(`${SENT} and m.id = $1`, [id]));
  if (!m) throw new RuleError('This message has already been taken back.');
  await ctx.sql.query('update supplier_message set cancelled_at = $2, cancelled_by = $3 where id = $1', [id, ctx.now, ctx.user.id]);
  await audit(ctx, { action: 'daily message not sent after all', subject: 'supplier_message', id, summary: `${SUPPLIER}, for ${plainDay(m.day)}` });
  return m;
}

/** B13: what the reminder says, and from when. Null when the message has gone out, or while the dealer number is not entered. */
export async function messageReminder(sql: Sql, now: Date): Promise<{ from: Date; day: string; closed: boolean } | null> {
  const { dealerNo } = await messageDetails(sql), open = await openDay(sql), last = await lastClosedDay(sql), today = dayOf(now);
  if (!dealerNo || !open) return null;
  const { messageReminder: time } = await getSettings(sql);
  // The day before is still open, so its message can't be made
  if (open.day < today) return { from: at(today, time), day: open.day, closed: false };
  if (!last || (await one(sql.query('select 1 from supplier_message where stock_day_id = $1 and cancelled_at is null', [last.id])))) return null;
  return { from: at(addDays(last.day, 1), time), day: last.day, closed: true };
}
