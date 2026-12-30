import { round2 } from './numbers';
import { addMonths, daysBetween, monthEnd } from './time';

/** B4: 1 load is one order of the fuel, 6,600 L */
export const loads = (litres: number, orderLitres: number) => (Math.round((litres / orderLitres) * 10) / 10).toLocaleString('en-US', { minimumFractionDigits: 1 }).replace('-', '\u2212');

/** One closed day of one tank. came: its deliveries, in the order they arrived. adjusted: below zero is fuel out. */
export type TankDay = { day: string; opening: number; sold: number; adjusted: number; came: { litres: number; cost: number }[] };
/** adjusted: what stock adjustments cost. Below zero when fuel was added. */
export type DayCost = { day: string; sold: number; adjusted: number };

/**
 * B6: what the fuel that was sold had cost. The oldest fuel in the tank counts as sold first. Gives null while no cost is known.
 * The stock is an estimate, so more can be sold than the tank should hold. That counts at the last cost, and comes off the next delivery.
 */
export function fuelCosts(days: TankDay[], startCost: number | null): DayCost[] | null {
  const first = startCost ?? days.flatMap((d) => d.came)[0]?.cost;
  if (first == null) return null;
  const left: { litres: number; cost: number }[] = [];
  let last = first, newest = first, missing = 0;
  const add = (litres: number, cost: number) => {
    const covered = Math.min(missing, litres);
    missing = round2(missing - covered);
    newest = cost;
    if (litres > covered) left.push({ litres: round2(litres - covered), cost });
  };
  const take = (litres: number) => {
    let rest = litres, rupees = 0;
    while (rest > 0 && left.length) {
      const part = Math.min(rest, left[0].litres);
      last = left[0].cost;
      rupees += part * last;
      rest = round2(rest - part);
      left[0].litres = round2(left[0].litres - part);
      if (!left[0].litres) left.shift();
    }
    missing = round2(missing + rest);
    return round2(rupees + rest * last);
  };
  return days.map((d, i) => {
    if (i === 0) add(d.opening, first);
    for (const c of d.came) add(c.litres, c.cost);
    const sold = take(d.sold);
    if (d.adjusted <= 0) return { day: d.day, sold, adjusted: take(-d.adjusted) };
    const cost = newest;
    add(d.adjusted, cost);
    return { day: d.day, sold, adjusted: round2(-d.adjusted * cost) };
  });
}

/** B7: which part of a month's salaries belongs to a period. so far: for people who are paid by the day or the shift, while the month still runs. */
export function partOfSalaries(month: string, from: string, to: string, last: string): { month: number; soFar: number } {
  const end = monthEnd(month), start = from > month ? from : month, stop = to < end ? to : end, days = Math.max(0, daysBetween(start, stop) + 1);
  const all = daysBetween(month, addMonths(month, 1));
  return { month: days / all, soFar: last < end ? days / (daysBetween(month, last) + 1) : days / all };
}

/** B10: what is sold so far, and the usual day for each day that is left. prices: the price on each of those days. */
export function forecast(soFar: { litres: number; rupees: number }, perDay: number, prices: number[]): { litres: number; rupees: number } {
  return { litres: round2(soFar.litres + perDay * prices.length), rupees: round2(soFar.rupees + prices.reduce((a, p) => a + p * perDay, 0)) };
}
