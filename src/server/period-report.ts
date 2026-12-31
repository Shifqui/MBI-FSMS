import { round2 } from '@/domain/numbers';
import { forecast, fuelCosts, partOfSalaries } from '@/domain/report';
import { addDays, addMonths, daysBetween, isDay, monthEnd, monthOf } from '@/domain/time';
import { owedOn } from './accounts';
import { countedOut } from './cash';
import { resultsBetween } from './closing';
import { need, one, type Ctx } from './context';
import { spentBetween } from './expenses';
import { closedMoney, listPrices, type DayMoney } from './money';
import { closedBetween } from './reports';
import { salaryCost, shortTakenOff } from './salaries';
import { getSettings } from './settings';
import { lastClosedDay, listFuels, listTanks } from './station';

const add = (list: number[]) => round2(list.reduce((a, v) => a + v, 0));

/** The longest period one report covers */
export const LONGEST = 366;
/** Longer periods are shown month by month */
const BY_MONTH = 62;

/** B3 and B5: litres of each fuel, and rupees by the way of paying. later: someone who paid the manager later the same day (K13). */
export type Line = { key: string; litres: Record<number, number>; sales: number; cash: number; card: number; credit: number; later: number; /** Null when no money was recorded */ difference: number | null };
export type FuelLine = { id: number; name: string; /** One load */ orderLitres: number; litres: number; rupees: number; creditLitres: number; creditRupees: number; /** B6. Null while no cost is known. */ cost: number | null };
export type Forecast = {
  month: string; to: string; daysLeft: number; /** The days the usual day is worked out from */ days: number;
  fuels: { id: number; name: string; orderLitres: number; soFar: number; perDay: number; litres: number; rupees: number; /** In the month before */ before: number }[];
  rupees: number; /** The first day of the month before that is on record. Null when there is none. */ before: string | null;
};
export type Profit = {
  /** B6 */ fuel: number | null; adjusted: number;
  /** B7 */ salaries: number; /** The months whose salaries can still change */ notSent: string[];
  /** B8 */ costs: { name: string; rupees: number }[]; expenses: number; cardCharges: number;
  /** B7: below zero is short */ short: number; takenOff: number; cashOut: number;
  /** Null while the cost of the fuel is not known */ earned: number | null; profit: number | null;
  /** B8: paid, but not a cost of the business. left: the profit after it. */ apart: { name: string; rupees: number }[]; left: number | null;
  /** B6: tanks whose starting fuel was sold in the period, and counts at the cost of the first delivery */ guessed: string[];
};
export type PeriodReport = {
  from: string; to: string; first: string; last: string; /** The months with closed days, the newest first */ months: string[];
  days: number; /** Closed days without any money on record */ without: number; byMonth: boolean; lines: Line[]; total: Line;
  fuels: FuelLine[]; profit: Profit; owed: { id: number; name: string; owed: number }[]; forecast: Forecast | null;
};

const lineOf = (key: string, days: DayMoney[]): Line => {
  const litres: Record<number, number> = {}, counted = days.filter((d) => d.difference != null);
  for (const f of days.flatMap((d) => d.fuels)) litres[f.fuelId] = round2((litres[f.fuelId] ?? 0) + f.litres);
  const later = add(days.flatMap((d) => d.checks).flatMap((c) => c.slips).filter((s) => s.customerId == null && s.paid && s.paid.key == null).map((s) => s.paid!.rupees));
  return {
    key, litres, sales: add(days.map((d) => d.sales ?? 0)), cash: add(days.map((d) => d.cash)), card: add(days.map((d) => d.card)), credit: round2(add(days.map((d) => d.credit)) - later), later,
    difference: counted.length ? add(counted.map((d) => d.difference!)) : null,
  };
};

/** B2: everything about a period of closed days. Without one, the month of the last closed day. */
export async function periodReport(ctx: Ctx, wantedFrom: unknown, wantedTo: unknown): Promise<PeriodReport | null> {
  need(ctx, 'seeProfit');
  const { sql } = ctx, last = (await lastClosedDay(sql))?.day, first = (await one(sql.query<{ first: string | null }>('select min(day)::text as first from stock_day where closed_at is not null')))?.first;
  if (!last || !first) return null;
  const to = isDay(wantedTo) && wantedTo >= first && wantedTo <= last ? wantedTo : last, from = [first, addDays(to, 1 - LONGEST), isDay(wantedFrom) && wantedFrom <= to ? wantedFrom : monthOf(to)].sort().at(-1)!;
  const days = (await closedMoney(ctx, await closedBetween(ctx, from, to))).filter((d) => d.fuels.length), byMonth = daysBetween(from, to) >= BY_MONTH;
  const lines = [...Map.groupBy(days, (d) => (byMonth ? monthOf(d.day.day) : d.day.day))].map(([key, mine]) => lineOf(key, mine)), total = lineOf('total', days);
  const costs = await costOfFuel(ctx, from, to), given = days.flatMap((d) => d.checks).flatMap((c) => c.slips).filter((s) => s.customerId != null);
  const fuels = (await listFuels(sql)).filter((f) => f.id in total.litres).map((f): FuelLine => {
    const mine = given.filter((s) => s.fuelId === f.id);
    return { id: f.id, name: f.name, orderLitres: f.orderLitres, litres: total.litres[f.id], rupees: add(days.flatMap((d) => d.fuels).filter((x) => x.fuelId === f.id).map((x) => x.rupees ?? 0)), creditLitres: add(mine.map((s) => s.litres)), creditRupees: add(mine.map((s) => s.rupees ?? 0)), cost: costs.byFuel.has(f.id) ? costs.byFuel.get(f.id)! : 0 };
  });
  const newest = monthOf(last), months = Array.from({ length: 12 }, (_, i) => addMonths(newest, -i)).filter((m) => m >= monthOf(first));
  return {
    from, to, first, last, months, days: days.length, without: days.filter((d) => d.difference == null).length, byMonth, lines, total, fuels,
    profit: await profitOf(ctx, { from, to, last }, days, total, fuels, costs), owed: await owedOn(ctx, to), forecast: to === last && monthOf(from) === newest ? await monthForecast(ctx, first, last) : null,
  };
}

type Costs = { byFuel: Map<number, number | null>; adjusted: number; known: boolean; guessed: string[] };
/** B6: worked out from the first day on, because the fuel of an earlier delivery may be sold in this period */
async function costOfFuel(ctx: Ctx, from: string, to: string): Promise<Costs> {
  const rows = await resultsBetween(ctx, '0001-01-01', to), byFuel: Costs['byFuel'] = new Map(), guessed: string[] = [];
  const came = await ctx.sql.query<{ tankId: number; dayId: number; litres: number; cost: number }>(
    `select tank_id as "tankId", stock_day_id as "dayId", invoice_litres::float8 as litres, cost_per_litre::float8 as cost from delivery where status = 'confirmed' and replaced_by_id is null order by arrived_at, id`);
  let adjusted = 0, known = true;
  for (const tank of await listTanks(ctx.sql)) {
    const mine = rows.filter((r) => r.tankId === tank.id);
    if (!mine.some((r) => r.day >= from)) continue;
    // A delivery after the period still tells what the starting fuel had cost
    const cost = tank.startCost ?? came.find((c) => c.tankId === tank.id)?.cost ?? null;
    const list = fuelCosts(mine.map((r) => ({ day: r.day, opening: r.opening, sold: r.sold, adjusted: r.adjusted, came: came.filter((c) => c.tankId === tank.id && c.dayId === r.dayId) })), cost)?.filter((d) => d.day >= from);
    const old = byFuel.get(tank.fuelId);
    byFuel.set(tank.fuelId, !list || old === null ? null : add([old ?? 0, ...list.map((d) => d.sold)]));
    if (list) adjusted = add([adjusted, ...list.map((d) => d.adjusted)]); else known = false;
    // The starting fuel was sold first, so it matters only until that much is sold
    if (list && tank.startCost == null && add(mine.filter((r) => r.day < from).map((r) => r.sold)) < mine[0].opening) guessed.push(`${tank.fuel}, ${tank.name}`);
  }
  return { byFuel, adjusted, known, guessed };
}

async function profitOf(ctx: Ctx, { from, to, last }: { from: string; to: string; last: string }, days: DayMoney[], total: Line, fuels: FuelLine[], costs: Costs): Promise<Profit> {
  const spent = await spentBetween(ctx, from, to), notSent: string[] = [];
  let salaries = 0;
  for (let month = monthOf(from); month <= to; month = addMonths(month, 1)) {
    const cost = await salaryCost(ctx, month), part = partOfSalaries(month, from, to, last);
    salaries = round2(salaries + cost.byMonth * part.month + cost.byWork * part.soFar);
    if (!cost.sent) notSent.push(month);
  }
  const of = (inProfit: boolean) => spent.types.filter((t) => t.inProfit === inProfit).map(({ name, rupees }) => ({ name, rupees })), list = of(true), apart = of(false), sum = (x: { rupees: number }[]) => add(x.map((t) => t.rupees));
  const fuel = costs.known ? add(fuels.map((f) => f.cost ?? 0)) : null, earned = fuel == null ? null : round2(total.sales - fuel), short = total.difference ?? 0, takenOff = await shortTakenOff(ctx, days), cashOut = await countedOut(ctx, from, to);
  const profit = earned == null ? null : round2(earned - costs.adjusted - salaries - sum(list) - spent.cardCharges + short + takenOff + cashOut);
  return { fuel, adjusted: costs.adjusted, salaries, notSent, costs: list, expenses: sum(list), cardCharges: spent.cardCharges, short, takenOff, cashOut, earned, profit, apart, left: profit == null ? null : round2(profit - sum(apart)), guessed: costs.guessed };
}

/** B10: the running month, when each day that is left sells what the last days sold on average. Null once the month is over. */
async function monthForecast(ctx: Ctx, first: string, last: string): Promise<Forecast | null> {
  const month = monthOf(last), to = monthEnd(month), daysLeft = daysBetween(last, to), before = addMonths(month, -1), { averageDays } = await getSettings(ctx.sql);
  if (!daysLeft) return null;
  const recent = (await closedMoney(ctx, await closedBetween(ctx, addDays(last, 1 - averageDays), last))).filter((d) => d.fuels.length), prices = await listPrices(ctx.sql);
  const sold = await ctx.sql.query<{ fuelId: number; now: number; rupees: number; before: number }>(
    `select r.fuel_id as "fuelId", coalesce(sum(r.litres) filter (where d.day >= $1), 0)::float8 as now, coalesce(sum(r.rupees) filter (where d.day >= $1), 0)::float8 as rupees, coalesce(sum(r.litres) filter (where d.day < $1), 0)::float8 as before
     from shift_result r join stock_day d on d.id = r.stock_day_id where r.replaced_by_id is null and d.closed_at is not null and d.day >= $2 group by r.fuel_id`, [month, before]);
  const fuels = (await listFuels(ctx.sql)).flatMap((f) => {
    const mine = sold.find((s) => s.fuelId === f.id);
    if (!mine) return [];
    // listPrices gives the newest price of a fuel first
    const perDay = round2(add(recent.flatMap((d) => d.fuels).filter((x) => x.fuelId === f.id).map((x) => x.litres)) / recent.length), left = Array.from({ length: daysLeft }, (_, i) => prices.find((p) => p.fuelId === f.id && p.from <= addDays(last, i + 1))?.rupees ?? 0);
    return [{ id: f.id, name: f.name, orderLitres: f.orderLitres, soFar: mine.now, perDay, ...forecast({ litres: mine.now, rupees: mine.rupees }, perDay, left), before: mine.before }];
  });
  return { month, to, daysLeft, days: recent.length, fuels, rupees: add(fuels.map((f) => f.rupees)), before: first >= month ? null : first > before ? first : before };
}
