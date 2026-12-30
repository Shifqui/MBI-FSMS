import { keyOf, settle, type Settlement, type Unit } from '@/domain/money';
import { runMeter } from '@/domain/meters';
import { money as show, parseNumber, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { dayOf, isDay, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, type Ctx } from './context';
import { nozzleStates } from './readings';
import { getSettings } from './settings';
import { turnSales, turnsOf } from './shift-readings';
import { hours } from './shifts';
import { billsWithOldPrice, slipsOn, takenOn, unpaidSameDay, type Slip, type Taken } from './slips';
import { listFuels, listTanks, openDay, type Day } from './station';

export { keyOf };

// Prices

export type Price = { id: number; fuelId: number; fuel: string; rupees: number; from: string; setBy: string; setAt: Date };
const PRICE = `select p.id, p.fuel_id as "fuelId", f.name as fuel, p.rupees::float8 as rupees, p.from_day::text as "from", u.name as "setBy", p.set_at as "setAt"
  from fuel_price p join fuel f on f.id = p.fuel_id join app_user u on u.id = p.set_by where p.replaced_by_id is null and p.cancelled_at is null`;

/** Every price on record, the newest first */
export const listPrices = (sql: Sql) => sql.query<Price>(`${PRICE} order by p.fuel_id, p.from_day desc`);

/** M1: the price of each fuel on a day */
export async function pricesOn(sql: Sql, day: string): Promise<Map<number, number>> {
  const rows = await sql.query<Price>(`select distinct on (x."fuelId") x.* from (${PRICE}) x where x."from" <= $1 order by x."fuelId", x."from" desc`, [day]);
  return new Map(rows.map((r) => [r.fuelId, r.rupees]));
}

/** M1: a new price counts from the start of a day. Closed days are worked out again when the owner changes one of theirs. */
export async function setPrice(ctx: Ctx, input: Record<string, unknown>): Promise<{ fuel: string; rupees: number; from: string }> {
  need(ctx, 'setPrices');
  const fuel = (await listFuels(ctx.sql)).find((f) => f.id === Number(input.fuelId)), rupees = parseNumber(input.rupees), from = String(input.from ?? ''), day = await openDay(ctx.sql), errors: Record<string, string> = {};
  if (!fuel) errors.fuelId = 'Choose a fuel.';
  if (!rupees) errors.rupees = 'Enter the price of one litre.';
  else if (rupees > 10_000) errors.rupees = 'This is too much for one litre.';
  if (!isDay(from)) errors.from = 'Choose a date.';
  else if (day && from < day.day && !can(ctx.user.role, 'approve')) errors.from = `Days before ${plainDay(day.day)} are closed. Only the owner can change their prices.`;
  if (Object.keys(errors).length || !fuel || !rupees) throw new RuleError('Check the price.', errors);
  const before = (await pricesOn(ctx.sql, from)).get(fuel.id);
  if (before === rupees) throw new RuleError(`${fuel.name} already costs ${show(rupees)} on ${plainDay(from)}.`, { rupees: 'This is already the price on that day.' });
  const old = await one(ctx.sql.query<{ id: number }>('select id from fuel_price where fuel_id = $1 and from_day = $2 and replaced_by_id is null and cancelled_at is null', [fuel.id, from]));
  if (old) await ctx.sql.query('update fuel_price set replaced_by_id = id where id = $1', [old.id]);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into fuel_price (fuel_id, rupees, from_day, set_by, set_at) values ($1, $2, $3, $4, $5) returning id', [fuel.id, rupees, from, ctx.user.id, ctx.now]);
  if (old) await ctx.sql.query('update fuel_price set replaced_by_id = $2 where id = $1', [old.id, id]);
  const billed = await billsWithOldPrice(ctx.sql, fuel.id);
  if (billed.length) throw new RuleError(`${billed.length === 1 ? `Bill ${billed[0]} was` : `Bills ${billed.join(', ')} were`} made with the old price. Take ${billed.length === 1 ? 'it' : 'them'} out first, then change the price and make ${billed.length === 1 ? 'it' : 'them'} again.`);
  const days = await workOutAgain(ctx, from);
  await audit(ctx, {
    action: 'price set', subject: 'fuel_price', id, old: before, new: rupees, approvedBy: days.length ? ctx.user.id : null,
    summary: `${fuel.name}, from ${plainDay(from)}: ${before ? `${show(before)} to ` : ''}${show(rupees)}${days.length ? `. Days worked out again: ${days.map(plainDay).join(', ')}` : ''}`,
  });
  return { fuel: fuel.name, rupees, from };
}

/** Takes out a price that was entered by mistake. The one before it counts again. */
export async function cancelPrice(ctx: Ctx, id: number) {
  need(ctx, 'setPrices');
  const day = await openDay(ctx.sql), p = await one(ctx.sql.query<Price>(`${PRICE} and p.id = $1`, [id]));
  if (!p) throw new RuleError('This price has already been taken out.');
  if (p.from <= (day?.day ?? dayOf(ctx.now))) throw new RuleError('This price has already started. Enter the right price for the same day instead.');
  await ctx.sql.query('update fuel_price set cancelled_at = $2, cancelled_by = $3 where id = $1', [id, ctx.now, ctx.user.id]);
  await audit(ctx, { action: 'price taken out', subject: 'fuel_price', id, old: p.rupees, summary: `${p.fuel}, from ${plainDay(p.from)}: ${show(p.rupees)}` });
}

async function workOutAgain(ctx: Ctx, from: string): Promise<string[]> {
  const changed: string[] = [];
  for (const day of await ctx.sql.query<Day>('select id, day::text as day, closed_at as "closedAt" from stock_day where closed_at is not null and day >= $1 order by day', [from])) {
    if (await saveShiftResults(ctx, day)) changed.push(day.day);
  }
  return changed;
}

// What each shift sold

/** after: sold after the last reading of a shift (M8) */
type Amount = { dayId: number; pumpId: number; shiftId: number | null; after: boolean; fuelId: number; litres: number; price: number | null; rupees: number | null };

/** M2: litres times the price of the day, from the readings as they stand now. Also gives the shifts that can hand over their money. */
async function readAmounts(sql: Sql, day: Day, now: Date): Promise<{ amounts: Amount[]; ready: string[]; missed: string[] }> {
  const states = await nozzleStates(sql, day), turns = turnsOf(day, states, now, (await getSettings(sql)).closingTime), prices = await pricesOn(sql, day.day), amounts: Amount[] = [];
  const add = (pumpId: number, shiftId: number | null, after: boolean, fuels: Record<number, number>) => {
    for (const [id, litres] of Object.entries(fuels)) {
      const price = prices.get(Number(id)) ?? null;
      amounts.push({ dayId: day.id, pumpId, shiftId, after, fuelId: Number(id), litres, price, rupees: price == null ? null : round2(litres * price) });
    }
  };
  for (const s of await turnSales(sql, turns)) if (s.fuels) add(s.pumpId, s.turn?.shift?.id ?? null, !s.turn, s.fuels);
  const fuelOf = new Map((await listTanks(sql)).map((t) => [t.id, t.fuelId]));
  for (const t of turns.filter((x) => !x.shift && x.status === 'read')) {
    const fuels: Record<number, number> = {};
    for (const s of t.states) { const fuel = fuelOf.get(s.nozzle.tankId)!; fuels[fuel] = round2((fuels[fuel] ?? 0) + runMeter(s.opening, s.entries).sold); }
    add(t.pumpId, null, false, fuels);
  }
  return {
    amounts, missed: turns.filter((t) => t.status === 'missed').map((t) => keyOf(t.pumpId, t.shift?.id)),
    ready: turns.filter((t) => t.status === 'read' || t.shift?.mark?.why === 'not_read').map((t) => keyOf(t.pumpId, t.shift?.id)),
  };
}

/** Saves what each shift sold when the day closes, and again after a correction. Only rows that change are replaced (C1, C6). */
export async function saveShiftResults(ctx: Ctx, day: Day): Promise<number> {
  const { amounts } = await readAmounts(ctx.sql, day, ctx.now), key = (a: Pick<Amount, 'pumpId' | 'shiftId' | 'after' | 'fuelId'>) => [a.pumpId, a.shiftId ?? 0, a.after, a.fuelId].join();
  const old = new Map((await savedAmounts(ctx.sql, [day.id])).map((a) => [key(a), a])), fresh = amounts.filter((a) => a.price != null);
  // Something that is no longer sold becomes a row with nothing in it
  for (const [k, a] of old) if (!amounts.some((x) => key(x) === k)) fresh.push({ ...a, litres: 0, rupees: 0 });
  let changed = 0;
  for (const a of fresh) {
    const was = old.get(key(a));
    if (was && was.litres === a.litres && was.price === a.price && was.rupees === a.rupees) continue;
    if (was) await ctx.sql.query('update shift_result set replaced_by_id = id where id = $1', [was.id]);
    const [{ id }] = await ctx.sql.query<{ id: number }>(
      'insert into shift_result (stock_day_id, pump_id, pump_shift_id, after_shifts, fuel_id, litres, price, rupees, saved_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id',
      [day.id, a.pumpId, a.shiftId, a.after, a.fuelId, a.litres, a.price, a.rupees, ctx.now]);
    if (was) await ctx.sql.query('update shift_result set replaced_by_id = $2 where id = $1', [was.id, id]);
    changed++;
  }
  return changed;
}

const savedAmounts = (sql: Sql, dayIds: number[]) => sql.query<Amount & { id: number }>(
  `select id, stock_day_id as "dayId", pump_id as "pumpId", pump_shift_id as "shiftId", after_shifts as after, fuel_id as "fuelId", litres::float8 as litres, price::float8 as price, rupees::float8 as rupees
   from shift_result where stock_day_id = any($1::int[]) and replaced_by_id is null order by id`, [dayIds]);

// The money next to the sales

export type Handover = {
  id: number; dayId: number; keys: string[]; name: string; operatorId: number; operator: string; enteredBy: string; enteredAt: Date;
  cash: number; card: number; /** What was typed first */ firstCash: number; firstCard: number;
  confirmedBy: string | null; confirmedAt: Date | null; note: string | null;
};
export type FuelSale = { fuelId: number; fuel: string; litres: number; price: number | null; rupees: number | null };
export type Checked = Settlement & {
  name: string; sales: FuelSale[]; handovers: Handover[]; slips: Slip[];
  /** K13: paid in these shifts for earlier fuel. The money holds it, and the fuel it was for counts as credit where it was given. */
  taken: Taken[];
  /** M7: out by more than the limit */ flagged: boolean; /** M7: short by a rupee or more. Less is rounding, because cash comes in whole rupees. */ short: boolean;
};
export type DayMoney = {
  day: Day; checks: Checked[]; fuels: FuelSale[]; cash: number; card: number; /** K3, less what operators took for it later (K13) */ credit: number;
  /** Null while a price is missing */
  sales: number | null;
  /** M8: sold after the last reading of a shift, in rupees */
  after: number;
  /** All the money and the credit of a closed day next to all its sales. Null for an open day, or when no money was recorded. */
  difference: number | null;
  /** Shifts without money yet, and the ones among them that can hand it over now */
  missing: { key: string; name: string }[]; ready: { key: string; name: string }[];
};

type Names = (keys: string[]) => string;

/** Pump 2 and Pump 3, 7:00 AM to 11:00 AM */
async function shiftNames(sql: Sql): Promise<{ names: Names; ends: (key: string) => string }> {
  const pumps = new Map((await sql.query<{ id: number; name: string }>('select id, name from pump')).map((p) => [p.id, p.name]));
  const shifts = new Map((await sql.query<{ id: number; starts: string; ends: string }>('select id, starts, ends from pump_shift')).map((s) => [s.id, s])), of = (key: string) => key.split('-').map(Number);
  const names: Names = (keys) => {
    const times = new Map<string, string[]>();
    for (const key of keys) { const [pump, id] = of(key), s = shifts.get(id), time = s ? hours(s) : ''; times.set(time, [...(times.get(time) ?? []), pumps.get(pump)!]); }
    return [...times].map(([time, list]) => `${list.join(' and ')}${time && `, ${time}`}`).join('; ');
  };
  return { names, ends: (key) => shifts.get(of(key)[1])?.ends ?? '24:00' };
}

export async function handoversOf(sql: Sql, dayIds: number[], names?: Names): Promise<Handover[]> {
  const rows = await sql.query<Omit<Handover, 'name'>>(
    `select h.id, h.stock_day_id as "dayId", k.keys, h.operator_id as "operatorId", o.name as operator, e.name as "enteredBy", h.entered_at as "enteredAt", m.cash::float8 as cash, m.card::float8 as card,
       f.cash::float8 as "firstCash", f.card::float8 as "firstCard", c.name as "confirmedBy", h.confirmed_at as "confirmedAt", h.note
     from handover h join app_user o on o.id = h.operator_id join app_user e on e.id = h.entered_by left join app_user c on c.id = h.confirmed_by
     join lateral (select cash, card from handover_money where handover_id = h.id order by id desc limit 1) m on true
     join lateral (select cash, card from handover_money where handover_id = h.id order by id limit 1) f on true
     join lateral (select array_agg(pump_id || '-' || coalesce(pump_shift_id, 0) order by id) as keys from handover_shift where handover_id = h.id) k on true
     where h.stock_day_id = any($1::int[]) and h.cancelled_at is null order by h.id`, [dayIds]);
  const name = names ?? (await shiftNames(sql)).names;
  return rows.map((h) => ({ ...h, name: name(h.keys) }));
}

const addUp = (amounts: Amount[], fuels: Map<number, string>): FuelSale[] => [...fuels].flatMap(([fuelId, fuel]) => {
  const mine = amounts.filter((a) => a.fuelId === fuelId);
  if (!mine.length) return [];
  return [{ fuelId, fuel, litres: round2(mine.reduce((a, x) => a + x.litres, 0)), price: mine[0].price, rupees: mine.some((a) => a.rupees == null) ? null : round2(mine.reduce((a, x) => a + x.rupees!, 0)) }];
});

async function build(sql: Sql, days: Day[], amounts: Amount[], live?: { ready: string[]; missed: string[] }): Promise<DayMoney[]> {
  const ids = days.map((d) => d.id), { names, ends } = await shiftNames(sql), handovers = await handoversOf(sql, ids, names), fuels = new Map((await listFuels(sql)).map((f) => [f.id, f.name])), { moneyLimit } = await getSettings(sql);
  const slips = await slipsOn(sql, ids), takings = await takenOn(sql, ids);
  const unread = await sql.query<{ dayId: number; pumpId: number; shiftId: number }>(
    `select k.stock_day_id as "dayId", s.pump_id as "pumpId", s.id as "shiftId" from shift_mark k join pump_shift s on s.id = k.pump_shift_id where k.why = 'not_read' and k.cancelled_at is null and k.stock_day_id = any($1::int[])`, [ids]);
  return days.map((day) => {
    const mine = amounts.filter((a) => a.dayId === day.id), money = handovers.filter((h) => h.dayId === day.id), inShift = mine.filter((a) => !a.after), byKey = Map.groupBy(inShift, (a) => keyOf(a.pumpId, a.shiftId));
    // A shift whose readings were taken out after its money came in still counts as a shift
    const given = slips.filter((s) => s.dayId === day.id), taken = takings.filter((t) => t.dayId === day.id), onCredit = new Map<string, number>();
    for (const [key, v] of [...given.map((s) => [s.key, s.rupees ?? 0] as const), ...taken.map((t) => [t.key, -t.rupees] as const)]) onCredit.set(key, round2((onCredit.get(key) ?? 0) + v));
    const noReadings = new Set([...unread.filter((u) => u.dayId === day.id).map((u) => keyOf(u.pumpId, u.shiftId)), ...(live?.missed ?? []), ...money.flatMap((h) => h.keys)].filter((k) => !byKey.has(k)));
    const units: Unit[] = [
      ...[...byKey].map(([key, list]) => ({ key, pumpId: list[0].pumpId, ends: ends(key), due: round2(list.reduce((a, x) => a + (x.rupees ?? 0), 0)), sold: list.some((x) => x.litres !== 0) || onCredit.has(key) })),
      ...[...noReadings].map((key) => ({ key, pumpId: Number(key.split('-')[0]), ends: ends(key), due: null, sold: true })),
    ];
    const checks = settle(units, money, onCredit).map((s): Checked => {
      const sales = addUp(inShift.filter((a) => s.keys.includes(keyOf(a.pumpId, a.shiftId))), fuels), unpriced = sales.some((x) => x.rupees == null);
      const difference = unpriced ? null : s.difference;
      return { ...s, due: unpriced ? null : s.due, difference, name: names(s.keys), sales, handovers: money.filter((h) => s.paid.includes(h.id)), slips: given.filter((x) => s.keys.includes(x.key)), taken: taken.filter((x) => s.keys.includes(x.key)), flagged: difference != null && Math.abs(difference) > moneyLimit, short: difference != null && difference <= -1 };
    });
    const total = addUp(mine, fuels), sales = total.some((f) => f.rupees == null) ? null : round2(total.reduce((a, f) => a + f.rupees!, 0)), sum = (key: 'cash' | 'card') => round2(money.reduce((a, h) => a + h[key], 0));
    const missing = checks.flatMap((c) => c.missing), named = (keys: string[]) => keys.map((key) => ({ key, name: names([key]) })), cash = sum('cash'), card = sum('card'), credit = round2([...onCredit.values()].reduce((a, v) => a + v, 0));
    return {
      day, checks, fuels: total, cash, card, credit, sales, after: round2(mine.filter((a) => a.after).reduce((a, x) => a + (x.rupees ?? 0), 0)),
      difference: day.closedAt && money.length && sales != null ? round2(cash + card + credit - sales) : null,
      missing: named(missing), ready: named(missing.filter((k) => live?.ready.includes(k))),
    };
  });
}

/** An open day, from the readings and the money that are in so far. It holds what the pumps should have brought in, so never send it to an operator's screen (M10). */
export async function openMoney(sql: Sql, day: Day, now: Date): Promise<DayMoney> {
  const { amounts, ...live } = await readAmounts(sql, day, now);
  return (await build(sql, [day], amounts, live))[0];
}

/** Closed days, from their saved results */
export async function closedMoney(ctx: Ctx, days: Day[]): Promise<DayMoney[]> {
  need(ctx, 'seeMoney');
  return days.length ? build(ctx.sql, days, await savedAmounts(ctx.sql, days.map((d) => d.id))) : [];
}

/** M4: what stands in the way of closing a day */
export async function moneyBlockers(ctx: Ctx, day: Day): Promise<string[]> {
  const m = await openMoney(ctx.sql, day, ctx.now), blockers: string[] = [], unpriced = m.fuels.filter((f) => f.price == null && f.litres !== 0).map((f) => f.fuel), waiting = m.checks.flatMap((c) => c.handovers).filter((h) => !h.confirmedAt);
  if (unpriced.length) blockers.push(`There is no price for ${unpriced.join(' and ')} on ${plainDay(day.day)}.`);
  if (m.ready.length) blockers.push(`The money is not in yet for ${m.ready.map((r) => r.name).join('; ')}.`);
  const unpaid = (await unpaidSameDay(ctx.sql)).filter((s) => s.dayId === day.id);
  if (unpaid.length) blockers.push(`Not paid yet by ${unpaid.map((s) => s.customer).join(', ')}, who said they would pay the same day. Enter the payment, or put it on an account, on the Credit customers page.`);
  if (waiting.length) blockers.push(`The money from ${waiting.map((h) => `${h.operator} (${h.name})`).join(' and ')} is waiting to be counted.`);
  return blockers;
}
