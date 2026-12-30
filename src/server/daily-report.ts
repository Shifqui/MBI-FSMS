import { isDay } from '@/domain/time';
import { resultsBetween, type DailyRow } from './closing';
import { need, one, type Ctx } from './context';
import { spentBetween, type Spending } from './expenses';
import { closedMoney, type DayMoney } from './money';
import { lastClosedDay, listTanks, type Day } from './station';

export type DailyReport = {
  day: string; closedBy: string; closedAt: Date;
  /** The closed days next to it */
  before: string | null; after: string | null; first: string; last: string;
  money: DayMoney; spent: Spending;
  tanks: (DailyRow & { capacity: number })[];
  deliveries: { id: number; fuel: string; tank: string; litres: number; invoiceNo: string }[];
};

/** B1: one closed day, as its records stand now. Without a day, the last closed one. It holds no costs of fuel and no profit. */
export async function dailyReport(ctx: Ctx, wanted: unknown): Promise<DailyReport | null> {
  need(ctx, 'seeDailyReport');
  const { sql } = ctx, last = await lastClosedDay(sql), closed = (d: string) => one(sql.query<Day & { closedBy: string }>('select d.id, d.day::text as day, d.closed_at as "closedAt", u.name as "closedBy" from stock_day d join app_user u on u.id = d.closed_by where d.closed_at is not null and d.day = $1', [d]));
  if (!last) return null;
  const day = (isDay(wanted) && (await closed(wanted))) || (await closed(last.day))!, capacity = new Map((await listTanks(sql)).map((t) => [t.id, t.capacity]));
  const [near] = await sql.query<{ before: string | null; after: string | null; first: string }>(
    'select (max(day) filter (where day < $1))::text as before, (min(day) filter (where day > $1))::text as after, min(day)::text as first from stock_day where closed_at is not null', [day.day]);
  return {
    day: day.day, closedBy: day.closedBy, closedAt: day.closedAt!, ...near, last: last.day,
    money: (await closedMoney(ctx, [day]))[0], spent: await spentBetween(ctx, day.day, day.day),
    tanks: (await resultsBetween(ctx, day.day, day.day)).map((r) => ({ ...r, capacity: capacity.get(r.tankId)! })),
    deliveries: await sql.query<DailyReport['deliveries'][number]>(
      `select d.id, f.name as fuel, t.name as tank, d.invoice_litres::float8 as litres, d.invoice_no as "invoiceNo" from delivery d join tank t on t.id = d.tank_id join fuel f on f.id = t.fuel_id
       where d.stock_day_id = $1 and d.status = 'confirmed' and d.replaced_by_id is null order by d.arrived_at, d.id`, [day.id]),
  };
}
