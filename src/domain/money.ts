import { round2 } from './numbers';

/** One shift of a pump, or the whole day of a pump without shifts. due: what it sold in rupees, or null when nobody read its meters. sold: money is expected for it. */
export type Unit = { key: string; pumpId: number; ends: string; due: number | null; sold: boolean };
export type Paid = { id: number; keys: string[]; cash: number; card: number };

export type Settlement = {
  /** The shifts that can only be checked together */
  keys: string[]; paid: number[];
  /** Null when the sales are not known */
  due: number | null;
  received: number;
  /** Shifts that sold something and have no money yet */
  missing: string[];
  /** M5: below zero is short, above zero is over. Null until it can be checked. */
  difference: number | null;
};

/**
 * M5 and M6: puts the money next to the sales. Usually that is one shift and one handover. Shifts are checked together
 * when one handover covers them, or when nobody read the meters at the end of one, because its litres are then part of the next readings of the pump.
 */
export function settle(units: Unit[], paid: Paid[]): Settlement[] {
  const group = new Map(units.map((u) => [u.key, u.key])), of = (key: string): string => (group.get(key) === key ? key : of(group.get(key)!));
  const join = (a: string, b: string) => { const from = of(a), to = of(b); if (from !== to) group.set(from, to); };
  const order = [...units].sort((a, b) => a.pumpId - b.pumpId || a.ends.localeCompare(b.ends));
  const unknown = new Set<string>();
  order.forEach((u, i) => {
    if (u.due != null) return;
    const next = order.slice(i + 1).find((x) => x.pumpId === u.pumpId && x.due != null);
    if (next) join(u.key, next.key); else unknown.add(u.key);
  });
  const covers = paid.map((p) => ({ ...p, keys: p.keys.filter((k) => group.has(k)) }));
  for (const p of covers) for (const k of p.keys.slice(1)) join(p.keys[0], k);
  return [...new Set(order.map((u) => of(u.key)))].map((root) => {
    const mine = order.filter((u) => of(u.key) === root), money = covers.filter((p) => p.keys.length && of(p.keys[0]) === root);
    const due = mine.some((u) => unknown.has(u.key)) ? null : round2(mine.reduce((a, u) => a + (u.due ?? 0), 0)), received = round2(money.reduce((a, p) => a + p.cash + p.card, 0));
    const missing = mine.filter((u) => u.sold && !money.some((p) => p.keys.includes(u.key))).map((u) => u.key);
    return { keys: mine.map((u) => u.key), paid: money.map((p) => p.id), due, received, missing, difference: due == null || missing.length ? null : round2(received - due) };
  });
}
