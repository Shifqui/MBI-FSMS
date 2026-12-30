import { round2 } from './numbers';

/** K8: a payment pays off the oldest amount first. Gives what is left of each amount, and what was paid beyond all of them. */
export function payOff(amounts: number[], paid: number): { left: number[]; ahead: number } {
  let rest = paid;
  const left = amounts.map((a) => { const part = Math.min(a, rest); rest = round2(rest - part); return round2(a - part); });
  return { left, ahead: rest };
}

export type PayMethod = 'cash' | 'cheque' | 'card' | 'bank';
export const PAY_METHODS: Record<PayMethod, string> = { cash: 'Cash', cheque: 'Cheque', card: 'Card', bank: 'Bank transfer' };
