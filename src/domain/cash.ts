import { round2 } from './numbers';
import { addDays, daysBetween, isSunday } from './time';

/** E7: what the cash in hand is made of. staff: salaries and advances. */
export type CashKind = 'shifts' | 'customers' | 'loan_in' | 'withdrawal' | 'owner_in' | 'expenses' | 'staff' | 'loan_out' | 'owner_out' | 'deposit';
export const CASH_KINDS: Record<CashKind, string> = {
  shifts: 'From the shifts, as counted', customers: 'Paid to the manager by customers', loan_in: 'Borrowed', withdrawal: 'Taken from the bank', owner_in: 'Put in by the owner',
  expenses: 'Expenses', staff: 'Salaries and advances', loan_out: 'Loans paid back', owner_out: 'Given to the owner', deposit: 'Taken to the bank',
};
const GOES_OUT: CashKind[] = ['expenses', 'staff', 'loan_out', 'owner_out', 'deposit'];
export const goesOut = (kind: CashKind) => GOES_OUT.includes(kind);

/** Rupees are always above zero. The kind says which way they go. */
export type CashLine = { day: string; kind: CashKind; rupees: number };
export type CashDay = {
  day: string; lines: CashLine[]; opening: number; came: number; /** Without what went to the bank */ spent: number; banked: number;
  /** What should be there at the end of the day */
  expected: number; counted: number | null; /** E8: below zero is short. Null without a count, and on the first one. */ difference: number | null;
  /** What the next day starts from: the count, or what should be there */
  end: number;
};

/** E7 and E8: the cash day by day, from the first count on. A count settles what was out, so the next day starts from it. */
export function cashBook(counts: { day: string; rupees: number }[], lines: CashLine[]): CashDay[] {
  const [first, ...later] = [...counts].sort((a, b) => a.day.localeCompare(b.day));
  if (!first) return [];
  const book: CashDay[] = [{ day: first.day, lines: [], opening: first.rupees, came: 0, spent: 0, banked: 0, expected: first.rupees, counted: first.rupees, difference: null, end: first.rupees }];
  for (const day of [...new Set([...lines, ...later].map((x) => x.day))].filter((d) => d > first.day).sort()) {
    const mine = lines.filter((l) => l.day === day), sum = (of: (l: CashLine) => boolean) => round2(mine.filter(of).reduce((a, l) => a + l.rupees, 0));
    const opening = book.at(-1)!.end, came = sum((l) => !goesOut(l.kind)), banked = sum((l) => l.kind === 'deposit'), spent = sum((l) => goesOut(l.kind) && l.kind !== 'deposit');
    const expected = round2(opening + came - spent - banked), counted = later.find((c) => c.day === day)?.rupees ?? null;
    book.push({ day, lines: mine, opening, came, spent, banked, expected, counted, difference: counted == null ? null : round2(counted - expected), end: counted ?? expected });
  }
  return book;
}

export type Left = { day: string; rupees: number };
/** E9 and E10: the oldest money goes first, so what is left is the newest. Gives the days it is from, the oldest first. start: the day for what is older than all of them. */
export function leftOf(came: Left[], balance: number, start: string): Left[] {
  const left: Left[] = [];
  let rest = balance;
  for (const x of [...came].sort((a, b) => b.day.localeCompare(a.day))) {
    const part = Math.min(rest, x.rupees);
    if (part <= 0) continue;
    left.unshift({ day: x.day, rupees: part });
    rest = round2(rest - part);
  }
  return rest > 0 ? [{ day: start, rupees: rest }, ...left] : left;
}
export const sumOf = (list: { rupees: number }[]) => round2(list.reduce((a, x) => a + x.rupees, 0));

/** E10: the days since then on which a bank works. Saturdays, Sundays and holidays don't count. */
export function bankDaysSince(day: string, today: string, holidays: ReadonlySet<string>): number {
  let count = 0;
  for (let i = 1; i <= daysBetween(day, today); i++) { const d = addDays(day, i); if (!isSunday(d) && !isSunday(addDays(d, 1)) && !holidays.has(d)) count++; }
  return count;
}

/** E3: what one expense or one day has to stay under. Gives the reasons why the owner should look, or nothing. */
export type Spent = { typeId: number; rupees: number };
export type TypeLimit = { id: number; name: string; limit: number | null; per: 'expense' | 'day' | null };
export function overLimit(day: Spent[], types: TypeLimit[], dayLimit: number): { all: number | null; types: { name: string; rupees: number; limit: number }[] } {
  const total = sumOf(day), over = types.flatMap((t) => {
    if (t.limit == null) return [];
    const mine = day.filter((e) => e.typeId === t.id), rupees = t.per === 'day' ? sumOf(mine) : Math.max(0, ...mine.map((e) => e.rupees));
    return rupees > t.limit ? [{ name: t.name, rupees, limit: t.limit }] : [];
  });
  return { all: total > dayLimit ? total : null, types: over };
}
