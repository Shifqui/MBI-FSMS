import { round2 } from './numbers';
import { addDays } from './time';

/** Something a customer owes. alone: fuel that is not on a bill yet, which only a payment for that slip pays off. */
export type Debt = { key: string; rupees: number; alone?: boolean };

/**
 * K8: a payment for one bill or one slip pays that off. All other money, and what was paid beyond it, pays off the oldest amount first.
 * Gives what is left of each amount, and what was paid beyond all of them.
 */
export function payOff(debts: Debt[], paid: { rupees: number; key: string | null }[]): { left: number[]; ahead: number } {
  const left = debts.map((d) => d.rupees), pay = (i: number, rupees: number) => { const part = Math.min(left[i], rupees); left[i] = round2(left[i] - part); return round2(rupees - part); };
  let rest = 0;
  for (const p of paid) { const i = p.key == null ? -1 : debts.findIndex((d) => d.key === p.key); rest = round2(rest + (i < 0 ? p.rupees : pay(i, p.rupees))); }
  debts.forEach((d, i) => { if (!d.alone) rest = pay(i, rest); });
  return { left, ahead: rest };
}

/** K2: a slip says litres, rupees or both. rupees stays null when the amount is simply the litres times the price of the day. */
export function slipAmount(litres: number | null, rupees: number | null, price: number | null): { litres: number; rupees: number | null } | 'empty' | 'no price' | 'different' {
  if (!rupees) return litres ? { litres, rupees: null } : 'empty';
  if (price == null) return litres ? { litres, rupees } : 'no price';
  // The litres on a pump and on a slip are rounded, so the two never match to the cent
  if (litres) return Math.abs(litres * price - rupees) > price * 0.01 + 1 ? 'different' : { litres, rupees };
  const worked = round2(rupees / price);
  return worked > 0 ? { litres: worked, rupees } : 'empty';
}

/** K6: up to which day it is time for a bill, or null when it is not time yet. oldest: the first day with fuel that is not on a bill. last: the last closed day. */
export function billUpTo(payDays: number, oldest: string | undefined, last: string | undefined): string | null {
  if (!oldest || !last || oldest > last) return null;
  if (payDays < 28) return addDays(oldest, payDays - 1) <= last ? last : null;
  const ended = addDays(last, 1).endsWith('-01') ? last : addDays(`${last.slice(0, 7)}-01`, -1);
  return oldest <= ended ? ended : null;
}

export type VatLine = { fuel: string; litres: number; /** Both without VAT */ price: number; rupees: number };
/** K15: the pump price already holds the VAT, so it is taken out of each amount. The total is the total of the bill. With 0 percent, it only adds up the slips for each fuel and price. */
export function withoutVat(slips: { fuel: string; litres: number; price: number; rupees: number }[], percent: number): { lines: VatLine[]; net: number; vat: number; total: number } {
  const part = 1 + percent / 100, sum = (list: number[]) => round2(list.reduce((a, v) => a + v, 0));
  const lines = [...Map.groupBy(slips, (s) => `${s.fuel} ${s.price}`).values()].map((list): VatLine => ({ fuel: list[0].fuel, litres: sum(list.map((s) => s.litres)), price: round2(list[0].price / part), rupees: round2(sum(list.map((s) => s.rupees)) / part) }));
  const net = sum(lines.map((l) => l.rupees)), total = sum(slips.map((s) => s.rupees));
  return { lines, net, vat: round2(total - net), total };
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** K15: 26DEC_MBI_0012, the form the tax office asks for */
export const taxNumber = (day: string, code: string, serial: number) => `${day.slice(2, 4)}${MONTHS[Number(day.slice(5, 7)) - 1]}_${code}_${String(serial).padStart(4, '0')}`;

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const words = (n: number): string[] => {
  for (const [size, name] of [[1e9, 'Billion'], [1e6, 'Million'], [1000, 'Thousand'], [100, 'Hundred']] as const) if (n >= size) return [...words(Math.floor(n / size)), name, ...words(n % size)];
  return n < 20 ? (n ? [ONES[n]] : []) : [TENS[Math.floor(n / 10)], ...words(n % 10)];
};
/** K15: Rupees One Thousand Two Hundred and Cents Fifty Only */
export function inWords(rupees: number): string {
  const all = Math.round(rupees * 100), cents = words(all % 100);
  return ['Rupees', ...(all < 100 ? ['Zero'] : words(Math.floor(all / 100))), ...(cents.length ? ['and Cents', ...cents] : []), 'Only'].join(' ');
}

export type PayMethod = 'cash' | 'cheque' | 'card' | 'bank';
export const PAY_METHODS: Record<PayMethod, string> = { cash: 'Cash', cheque: 'Cheque', card: 'Card', bank: 'Bank transfer' };
