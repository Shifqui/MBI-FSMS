import { round2 } from '@/domain/numbers';
import { addDays } from '@/domain/time';
import { need, type Ctx } from './context';
import { lastClosedDay } from './station';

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
