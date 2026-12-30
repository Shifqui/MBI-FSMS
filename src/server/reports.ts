import { round2 } from '@/domain/numbers';
import { addDays } from '@/domain/time';
import { need, type Ctx } from './context';
import { closedMoney, type Checked, type FuelSale } from './money';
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

export type MoneyReport = {
  from: string; to: string; sales: number; cash: number; card: number; credit: number;
  /** Over the days that have money on record */
  difference: number | null;
  /** Closed days without any money on record */
  without: number;
  fuels: Omit<FuelSale, 'price'>[];
  /** M10: what was short and over for each operator. One person on two pumps counts as one shift. Shifts of two people that can only be checked together stand apart. */
  operators: { id: number; name: string; shifts: number; short: number; over: number }[];
  flagged: { day: string; check: Checked }[];
};

/** Sales in rupees next to the money that came in, for the same closed days as the litres above */
export async function moneyReport(ctx: Ctx, period: Period): Promise<MoneyReport | null> {
  need(ctx, 'seeMoney');
  const last = await lastClosedDay(ctx.sql);
  if (!last) return null;
  const from = period === 'week' ? addDays(last.day, -6) : `${last.day.slice(0, 7)}-01`;
  const days = (await closedMoney(ctx, await ctx.sql.query<Day>('select id, day::text as day, closed_at as "closedAt" from stock_day where closed_at is not null and day between $1 and $2 order by day', [from, last.day]))).filter((d) => d.fuels.length);
  if (!days.length) return null;
  const add = (list: (number | null)[]) => round2(list.reduce<number>((a, v) => a + (v ?? 0), 0)), counted = days.filter((d) => d.difference != null);
  const fuels = new Map<number, Omit<FuelSale, 'price'>>(), operators = new Map<number, MoneyReport['operators'][number]>();
  for (const f of days.flatMap((d) => d.fuels)) {
    const old = fuels.get(f.fuelId);
    fuels.set(f.fuelId, { fuelId: f.fuelId, fuel: f.fuel, litres: add([old?.litres ?? 0, f.litres]), rupees: add([old?.rupees ?? 0, f.rupees]) });
  }
  for (const c of days.flatMap((d) => d.checks)) {
    if (c.difference == null || !c.handovers.length) continue;
    const [first, ...rest] = c.handovers, one = rest.every((h) => h.operatorId === first.operatorId), id = one ? first.operatorId : 0;
    const old = operators.get(id) ?? { id, name: one ? first.operator : 'Two people together', shifts: 0, short: 0, over: 0 };
    operators.set(id, { ...old, shifts: old.shifts + c.handovers.length, short: add([old.short, Math.max(0, -c.difference)]), over: add([old.over, Math.max(0, c.difference)]) });
  }
  return {
    from: days[0].day.day, to: last.day, sales: add(days.map((d) => d.sales)), cash: add(days.map((d) => d.cash)), card: add(days.map((d) => d.card)), credit: add(days.map((d) => d.credit)),
    difference: counted.length ? add(counted.map((d) => d.difference)) : null, without: days.length - counted.length,
    fuels: [...fuels.values()].sort((a, b) => a.fuelId - b.fuelId), operators: [...operators.values()].sort((a, b) => b.short - a.short || a.name.localeCompare(b.name)),
    flagged: days.flatMap((d) => d.checks.filter((c) => c.flagged).map((check) => ({ day: d.day.day, check }))).reverse(),
  };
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
