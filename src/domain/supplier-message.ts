import { parseNumber } from './numbers';
import { isDay } from './time';

/** B11: the products on the order form, with the names the supplier uses. The station may not sell all of them. */
export const PRODUCTS = ['LP92', 'LAD', 'LP95', 'LSD'];

export type MessageFacts = { dealerNo: string; name: string; day: string; fuels: { code: string; sold: number; stock: number }[] };
export type Order = { litres: Record<string, number>; bowser: string; deliveryDay: string };

const day = (d: string, last: 'first' | 'last') => (last === 'first' ? d.split('-').join('.') : d.split('-').reverse().join('.'));
const whole = (v: number) => String(Math.round(v) || 0);

/** B11: in the station's own layout, so the area manager sees what they are used to */
export function messageText(m: MessageFacts, order: Order): string {
  const ordered = Object.keys(order.litres).length > 0, codes = [...PRODUCTS, ...m.fuels.map((f) => f.code).filter((c) => !PRODUCTS.includes(c))];
  return [
    `Dealer Account No : [ ${m.dealerNo} ]`, `Customer Name : [ ${m.name} ]`, '',
    'DAILY SALES & STOCKS', '',
    day(m.day, 'first'), '👉 SALES', ...m.fuels.map((f) => `${f.code} = ${whole(f.sold)}`), '',
    day(m.day, 'first'), '👉 STOCKS', ...m.fuels.map((f) => `${f.code} = ${whole(f.stock)}`), '',
    'ORDER FORM', 'Product & Quantity', ...codes.map((c) => `* ${c} = ${order.litres[c] ?? ''}`.trimEnd()), '',
    `Own collection Bowser No : [ ${ordered ? order.bowser : ''} ]`, `Delivery Date : [ ${ordered ? day(order.deliveryDay, 'last') : ''} ]`,
  ].join('\n');
}

/** Reads the order from the form. The fields are order-LP92, bowser and deliveryDay. today: the first day on which it can come. */
export function readOrder(input: Record<string, unknown>, today: string): { order: Order; errors: Record<string, string> } {
  const errors: Record<string, string> = {}, litres: Record<string, number> = {}, bowser = String(input.bowser ?? '').trim().replace(/\s+/g, ' ').toUpperCase(), deliveryDay = String(input.deliveryDay ?? '');
  for (const [key, value] of Object.entries(input)) {
    if (!key.startsWith('order-') || !String(value ?? '').trim()) continue;
    const v = parseNumber(value);
    if (v == null || !Number.isInteger(v) || v > 99_000) errors[key] = 'Enter whole litres, or leave it empty.';
    else if (v) litres[key.slice(6)] = v;
  }
  if (Object.keys(litres).length) {
    if (!bowser || bowser.length > 40) errors.bowser = bowser ? 'Use 40 characters or fewer.' : 'Enter the number of the bowser.';
    if (!isDay(deliveryDay)) errors.deliveryDay = 'Choose a date.'; else if (deliveryDay < today) errors.deliveryDay = 'This date is over.';
  }
  return { order: { litres, bowser, deliveryDay }, errors };
}

/** For a WhatsApp link: the whole number with the country, in digits only. A number that starts with one 0 is Sri Lankan. Null when it can't be right. */
export function chatNumber(typed: string): string | null {
  const plain = typed.replace(/[\s().-]/g, ''), digits = plain.replace(/^\+|^00/, '');
  if (!/^\d+$/.test(digits)) return null;
  const full = digits.length === 10 && digits.startsWith('0') ? `94${digits.slice(1)}` : digits;
  return /^[1-9]\d{8,14}$/.test(full) && !(full.startsWith('94') && full.length !== 11) ? full : null;
}

/** Opens WhatsApp with the text ready to send. Without a number, the person chooses the chat. */
export const chatLink = (phone: string | null, text: string) => `https://wa.me/${phone ?? ''}?text=${encodeURIComponent(text)}`;
