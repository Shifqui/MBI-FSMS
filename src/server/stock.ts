import { runMeter } from '@/domain/meters';
import { round2 } from '@/domain/numbers';
import { checkLow, orderPlan, safeFill, deadStock, type LowCheck } from '@/domain/lowstock';
import { dayOf } from '@/domain/time';
import type { Sql } from './db';
import { one, type Ctx } from './context';
import { getSettings, listHolidays, type Settings } from './settings';
import { listTanks, openDay, tankInUse, type Day, type Tank } from './station';
import { nozzleStates, type NozzleState } from './readings';

export type Book = { opening: number; delivered: number; sold: number; adjusted: number; book: number };

/** V1: opening + deliveries − sold ± adjustments. Deliveries count once confirmed (D7), adjustments once approved (C5). */
export async function dayBook(sql: Sql, tankId: number, day: Day, opening: number, states: NozzleState[]): Promise<Book> {
  const [m] = await sql.query<{ delivered: number; adjusted: number }>(
    `select (select coalesce(sum(invoice_litres), 0) from delivery where tank_id = $1 and stock_day_id = $2 and status = 'confirmed' and replaced_by_id is null)::float8 as delivered,
            (select coalesce(sum(litres), 0) from stock_adjustment where tank_id = $1 and stock_day_id = $2 and status = 'approved')::float8 as adjusted`, [tankId, day.id]);
  const sold = round2(states.filter((s) => s.nozzle.tankId === tankId).reduce((a, s) => a + runMeter(s.opening, s.entries).sold, 0));
  return { opening, delivered: m.delivered, sold, adjusted: m.adjusted, book: round2(opening + m.delivered - sold + m.adjusted) };
}

/** S2: a day opens with the last book stock, or with the starting figure */
export async function openingStock(sql: Sql, tank: Tank, day: string): Promise<number> {
  const last = await one(sql.query<{ book: number }>(
    `select r.book::float8 as book from daily_tank_result r join stock_day d on d.id = r.stock_day_id
     where r.tank_id = $1 and r.replaced_by_id is null and d.day < $2 order by d.day desc limit 1`, [tank.id, day]));
  return last?.book ?? tank.startLitres ?? 0;
}

export type TankStock = {
  tank: Tank;
  /** Stock at the latest reading (L1) */
  now: number;
  /** The last full set of closing readings, plus what came in or was adjusted since */
  atClose: number;
  lastClose: string;
  /** Fuel from deliveries that the manager has not confirmed yet. It is in the tank, but not in the stock. */
  waiting: number;
  lastReadAt: Date | null;
  days: (Book & { day: Day; complete: boolean })[];
};

/** Current stock of every tank in use, worked out from the last closed day and everything entered since */
export async function currentStock(sql: Sql): Promise<TankStock[]> {
  const first = await openDay(sql);
  if (!first) return [];
  const days = await sql.query<Day>('select id, day::text as day, closed_at as "closedAt" from stock_day where closed_at is null order by day');
  const states = new Map<number, NozzleState[]>();
  for (const d of days) states.set(d.id, await nozzleStates(sql, d));
  const result: TankStock[] = [];
  for (const tank of (await listTanks(sql)).filter((t) => tankInUse(t, first.day))) {
    let opening = await openingStock(sql, tank, first.day), atClose = opening, lastClose = new Date(Date.parse(first.day) - 86_400_000).toISOString().slice(0, 10);
    const list: TankStock['days'] = [];
    for (const day of days) {
      const mine = states.get(day.id)!.filter((s) => s.nozzle.tankId === tank.id), book = await dayBook(sql, tank.id, day, opening, mine);
      const complete = mine.length > 0 && mine.every((s) => s.closing);
      if (complete) { atClose = book.book; lastClose = day.day; } else atClose = round2(atClose + book.delivered + book.adjusted);
      list.push({ ...book, day, complete });
      opening = book.book;
    }
    const [w] = await sql.query<{ litres: number; at: Date | null }>(
      `select (select coalesce(sum(invoice_litres), 0) from delivery where tank_id = $1 and status = 'waiting' and replaced_by_id is null)::float8 as litres,
              (select max(m.read_at) from meter_entry m join nozzle n on n.id = m.nozzle_id where n.tank_id = $1 and m.replaced_by_id is null and m.cancelled_at is null and m.kind <> 'test') as at`, [tank.id]);
    result.push({ tank, now: opening, atClose, lastClose, waiting: w.litres, lastReadAt: w.at, days: list });
  }
  return result;
}

/** L3: the average of recent closed days, or the normal sales in L8 until there are enough of them */
export async function dailyUse(sql: Sql, tank: Tank, averageDays: number): Promise<{ litres: number; from: 'average' | 'normal' }> {
  const [r] = await sql.query<{ n: number; avg: number | null }>(
    `select count(*)::int as n, avg(sold)::float8 as avg from (select r.sold from daily_tank_result r join stock_day d on d.id = r.stock_day_id
     where r.tank_id = $1 and r.replaced_by_id is null order by d.day desc limit $2) x`, [tank.id, averageDays]);
  if (r.n >= averageDays && r.avg) return { litres: r.avg, from: 'average' };
  const same = (await listTanks(sql)).filter((t) => t.fuelId === tank.fuelId && !t.offFrom).length;
  return { litres: tank.normalDaily / Math.max(1, same), from: 'normal' };
}

export type TankLevel = TankStock & {
  check: LowCheck; use: { litres: number; from: 'average' | 'normal' }; room: number; fullPct: number; plan: string;
  /** Set when the figures can't be right: over the safe fill level, or below the dead stock */
  odd: 'over' | 'under' | null;
};

export async function tankLevels(ctx: Pick<Ctx, 'sql' | 'now'>, given?: Settings): Promise<TankLevel[]> {
  const settings = given ?? (await getSettings(ctx.sql)), today = dayOf(ctx.now), holidays = new Set((await listHolidays(ctx.sql)).map((h) => h.day));
  const result: TankLevel[] = [];
  for (const s of await currentStock(ctx.sql)) {
    const t = s.tank, use = await dailyUse(ctx.sql, t, settings.averageDays);
    const check = checkLow(t, s.atClose, s.now, use.litres, s.lastClose, today, { lowDays: settings.lowDays(t.fuelId), veryLowDays: settings.veryLowDays, offDayExtraDays: settings.offDayExtraDays, leadDays: settings.leadDays }, holidays);
    result.push({
      ...s, check, use, room: Math.max(0, safeFill(t) - s.now), fullPct: Math.min(100, Math.max(0, (s.now / t.capacity) * 100)),
      plan: orderPlan(t, s.atClose, use.litres, t.orderLitres, s.lastClose, check),
      odd: s.now > safeFill(t) ? 'over' : s.now < deadStock(t) ? 'under' : null,
    });
  }
  return result;
}

export type Alert = { id: number; tankId: number; level: 'low' | 'very_low'; raisedAt: Date };
export const openAlerts = (sql: Sql) =>
  sql.query<Alert>('select id, tank_id as "tankId", level, raised_at as "raisedAt" from stock_alert where cleared_at is null order by tank_id');

/**
 * L4: raises low stock alerts, and clears them only after something that can bring fuel or change the limits (clear).
 * A close alone never clears one.
 */
export async function updateAlerts(ctx: Ctx, clear: boolean) {
  const open = new Map((await openAlerts(ctx.sql)).map((a) => [a.tankId, a])), levels = await tankLevels(ctx);
  const close = (id: number) => ctx.sql.query('update stock_alert set cleared_at = $2 where id = $1', [id, ctx.now]);
  for (const { tank, check } of levels) {
    const now = open.get(tank.id);
    open.delete(tank.id);
    if (check.level === now?.level) continue;
    if (check.level === 'ok') { if (now && clear) await close(now.id); continue; }
    if (now?.level === 'very_low' && !clear) continue;
    if (now) await close(now.id);
    await ctx.sql.query('insert into stock_alert (tank_id, level, raised_at) values ($1, $2, $3)', [tank.id, check.level, ctx.now]);
  }
  // Whatever is left belongs to a tank that is no longer in use
  for (const a of open.values()) await close(a.id);
}
