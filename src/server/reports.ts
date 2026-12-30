import { money, round2 } from '@/domain/numbers';
import { addDays, isDay, plainDay } from '@/domain/time';
import { audit, need, one, type Ctx } from './context';
import { closedMoney, type Checked, type DayMoney, type FuelSale } from './money';
import { lastClosedDay, type Day } from './station';

export type Period = 'week' | 'month';
export type SalesDay = { day: string; sold: number };
export type Sales = { from: string; to: string; days: SalesDay[]; sold: number; delivered: number; fuels: { id: number; name: string; sold: number; delivered: number }[] };

/** Litres sold and delivered over the last 7 closed days, or in the month of the last closed day. Only closed days count. */
export async function sales(ctx: Ctx, period: Period, fuelId: number | null): Promise<Sales | null> {
  need(ctx, 'seeStock');
  const last = await lastClosedDay(ctx.sql);
  if (!last) return null;
  const from = period === 'week' ? addDays(last.day, -6) : `${last.day.slice(0, 7)}-01`;
  const rows = await ctx.sql.query<{ day: string; id: number; name: string; sold: number; delivered: number }>(
    `select d.day::text as day, f.id, f.name, sum(r.sold)::float8 as sold, sum(r.delivered)::float8 as delivered
     from daily_tank_result r join stock_day d on d.id = r.stock_day_id join tank t on t.id = r.tank_id join fuel f on f.id = t.fuel_id
     where r.replaced_by_id is null and d.closed_at is not null and d.day between $1 and $2 and ($3::int is null or f.id = $3) group by d.day, f.id, f.name order by d.day, f.id`, [from, last.day, fuelId]);
  const sum = (list: typeof rows, key: 'sold' | 'delivered') => round2(list.reduce((a, r) => a + r[key], 0));
  const days = [...new Set(rows.map((r) => r.day))], fuels = new Map(rows.map((r) => [r.id, r.name]));
  return {
    from: days[0] ?? last.day, to: last.day, sold: sum(rows, 'sold'), delivered: sum(rows, 'delivered'),
    days: days.map((day) => ({ day, sold: sum(rows.filter((r) => r.day === day), 'sold') })),
    fuels: [...fuels].map(([id, name]) => ({ id, name, sold: sum(rows.filter((r) => r.id === id), 'sold'), delivered: sum(rows.filter((r) => r.id === id), 'delivered') })),
  };
}

const add = (list: (number | null)[]) => round2(list.reduce<number>((a, v) => a + (v ?? 0), 0));

/** times: how many shifts were short by a rupee or more (M7) */
export type OperatorSum = { id: number; name: string; shifts: number; times: number; short: number; over: number };
/** M10: what was short and over for each operator. One person on two pumps counts as one shift. Shifts of two people that can only be checked together stand apart. */
function byOperator(days: DayMoney[]): OperatorSum[] {
  const operators = new Map<number, OperatorSum>();
  for (const c of days.flatMap((d) => d.checks)) {
    if (c.difference == null || !c.handovers.length) continue;
    const { id, name } = whose(c), old = operators.get(id) ?? { id, name, shifts: 0, times: 0, short: 0, over: 0 };
    operators.set(id, { ...old, shifts: old.shifts + c.handovers.length, times: old.times + Number(c.short), short: add([old.short, c.short ? -c.difference : 0]), over: add([old.over, c.difference >= 1 ? c.difference : 0]) });
  }
  return [...operators.values()].sort((a, b) => b.short - a.short || a.name.localeCompare(b.name));
}
export const whose = (c: Checked) => { const [first, ...rest] = c.handovers; return rest.every((h) => h.operatorId === first.operatorId) ? { id: first.operatorId, name: first.operator } : { id: 0, name: 'Two people together' }; };

export type MoneyReport = {
  from: string; to: string; sales: number; cash: number; card: number; credit: number;
  /** Over the days that have money on record */
  difference: number | null;
  /** Closed days without any money on record */
  without: number;
  fuels: Omit<FuelSale, 'price'>[];
  operators: OperatorSum[];
  flagged: { day: string; check: Checked }[];
};

/** Sales in rupees next to the money that came in, for the same closed days as the litres above */
export async function moneyReport(ctx: Ctx, period: Period): Promise<MoneyReport | null> {
  need(ctx, 'seeMoney');
  const last = await lastClosedDay(ctx.sql);
  if (!last) return null;
  const from = period === 'week' ? addDays(last.day, -6) : `${last.day.slice(0, 7)}-01`;
  const days = (await closedMoney(ctx, await closedBetween(ctx, from, last.day))).filter((d) => d.fuels.length);
  if (!days.length) return null;
  const counted = days.filter((d) => d.difference != null);
  const fuels = new Map<number, Omit<FuelSale, 'price'>>();
  for (const f of days.flatMap((d) => d.fuels)) {
    const old = fuels.get(f.fuelId);
    fuels.set(f.fuelId, { fuelId: f.fuelId, fuel: f.fuel, litres: add([old?.litres ?? 0, f.litres]), rupees: add([old?.rupees ?? 0, f.rupees]) });
  }
  return {
    from: days[0].day.day, to: last.day, sales: add(days.map((d) => d.sales)), cash: add(days.map((d) => d.cash)), card: add(days.map((d) => d.card)), credit: add(days.map((d) => d.credit)),
    difference: counted.length ? add(counted.map((d) => d.difference)) : null, without: days.length - counted.length,
    fuels: [...fuels.values()].sort((a, b) => a.fuelId - b.fuelId), operators: byOperator(days),
    flagged: days.flatMap((d) => d.checks.filter((c) => c.flagged).map((check) => ({ day: d.day.day, check }))).reverse(),
  };
}

export const closedBetween = (ctx: Ctx, from: string, to: string) => ctx.sql.query<Day>('select id, day::text as day, closed_at as "closedAt" from stock_day where closed_at is not null and day between $1 and $2 order by day', [from, to]);
const monthBefore = (month: string, n: number) => { const d = new Date(`${month}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 7); };

export type Shortage = { day: string; check: Checked };
export type OperatorMonths = { month: string; /** The newest first */ months: string[]; operators: OperatorSum[]; shortages: Shortage[]; /** Rupees short, by operator and month */ table: { id: number; name: string; short: number[] }[] };
const MONTHS = 6;

/** M7 and M10: what each operator was short, for one month and next to the months before it */
export async function operatorMonths(ctx: Ctx, wanted: unknown): Promise<OperatorMonths | null> {
  need(ctx, 'seeMoney');
  const last = await lastClosedDay(ctx.sql);
  if (!last) return null;
  const now = last.day.slice(0, 7), months = Array.from({ length: MONTHS }, (_, i) => monthBefore(now, i)), month = isDay(`${wanted}-01`) && months.includes(String(wanted)) ? String(wanted) : now;
  const days = await closedMoney(ctx, await closedBetween(ctx, `${months[MONTHS - 1]}-01`, last.day)), of = (m: string) => days.filter((d) => d.day.day.startsWith(m)), sums = months.map((m) => byOperator(of(m)));
  const names = new Map(sums.flat().map((o) => [o.id, o.name]));
  return {
    month, months, operators: sums[months.indexOf(month)], shortages: shortagesOf(of(month)).reverse(),
    table: [...names].map(([id, name]) => ({ id, name, short: sums.map((list) => list.find((o) => o.id === id)?.short ?? 0) })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
const shortagesOf = (days: DayMoney[]): Shortage[] => days.flatMap((d) => d.checks.filter((c) => c.short && c.handovers.length).map((check) => ({ day: d.day.day, check })));

const LOOK_BACK = 31;
/** M7: every shift of a closed day that was short, until the owner ticks it off */
export async function shortagesToSee(ctx: Ctx): Promise<{ upTo: string; list: Shortage[] } | null> {
  need(ctx, 'approve');
  const last = await lastClosedDay(ctx.sql), seen = await one(ctx.sql.query<{ upTo: string }>('select max(up_to)::text as "upTo" from shortage_seen'));
  if (!last) return null;
  const from = [addDays(last.day, 1 - LOOK_BACK), ...(seen?.upTo ? [addDays(seen.upTo, 1)] : [])].sort().at(-1)!, list = shortagesOf(await closedMoney(ctx, await closedBetween(ctx, from, last.day))).reverse();
  return list.length ? { upTo: last.day, list } : null;
}
export async function markShortagesSeen(ctx: Ctx, upTo: unknown) {
  need(ctx, 'approve');
  const waiting = await shortagesToSee(ctx);
  // A day that was closed while the page was open stays in the list
  if (!waiting || !isDay(upTo) || upTo > waiting.upTo) return;
  const list = waiting.list.filter((x) => x.day <= upTo);
  await ctx.sql.query('insert into shortage_seen (up_to, seen_by, seen_at) values ($1, $2, $3)', [upTo, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'shortages seen', subject: 'shortage_seen', summary: `Up to ${plainDay(upTo)}: ${list.length === 1 ? 'one shift' : `${list.length} shifts`}, ${money(add(list.map((x) => -x.check.difference!)))} short together` });
}

/** The cost per litre of each tank's latest confirmed delivery, for the value of the stock */
export async function latestCosts(ctx: Ctx): Promise<Map<number, number>> {
  need(ctx, 'seeCosts');
  const rows = await ctx.sql.query<{ tankId: number; cost: number }>(
    `select distinct on (tank_id) tank_id as "tankId", cost_per_litre::float8 as cost from delivery where status = 'confirmed' and replaced_by_id is null order by tank_id, arrived_at desc, id desc`);
  return new Map(rows.map((r) => [r.tankId, r.cost]));
}

export type AuditRow = { id: number; at: Date; who: string | null; action: string; summary: string; oldValue: unknown; newValue: unknown; reason: string | null; approvedBy: string | null };
export const AUDIT_PAGE = 50;

export async function auditTrail(ctx: Ctx, page: number, search: string): Promise<{ rows: AuditRow[]; more: boolean }> {
  need(ctx, 'readAudit');
  const rows = await ctx.sql.query<AuditRow>(
    `select a.id, a.at, u.name as who, a.action, a.summary, a.old_value as "oldValue", a.new_value as "newValue", a.reason, p.name as "approvedBy"
     from audit_entry a left join app_user u on u.id = a.user_id left join app_user p on p.id = a.approved_by
     where $1 = '' or strpos(lower(concat_ws(' ', a.action, a.summary, u.name, a.reason)), lower($1)) > 0 order by a.id desc limit $2 offset $3`, [search.trim().slice(0, 100), AUDIT_PAGE + 1, page * AUDIT_PAGE]);
  return { rows: rows.slice(0, AUDIT_PAGE), more: rows.length > AUDIT_PAGE };
}
