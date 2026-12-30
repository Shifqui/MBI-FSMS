import { keyOf } from '@/domain/money';
import { exactLitres, litres as roundLitres, parseNumber, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { dayOf, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { nozzleStates, type NozzleState } from './readings';
import { getSettings } from './settings';
import { entryDay, seenAt, turnsOf } from './shift-readings';
import { hours } from './shifts';
import { closedDays, dayAfter, listTanks, needOpenDay, openDays, type Day } from './station';

/** Fuel given on credit (K2) */
export type Slip = {
  id: number; customerId: number; customer: string; dayId: number; day: string; closed: boolean;
  /** The shift it was given in, as keyOf() writes it, and in words */
  key: string; shift: string;
  fuelId: number; fuel: string; vehicle: string; slipNo: string; litres: number;
  /** The price of the day, and what the slip comes to. Null while the day has no price for the fuel. */
  price: number | null; rupees: number | null;
  status: 'counted' | 'waiting'; enteredById: number; enteredBy: string; enteredAt: Date;
  /** The bill it is on */
  billId: number | null;
};

const ON_BILL = 'from bill_line l join bill b on b.id = l.bill_id where l.credit_slip_id = s.id and b.cancelled_at is null';
const SLIP = `select s.id, s.customer_id as "customerId", c.name as customer, d.id as "dayId", d.day::text as day, d.closed_at is not null as closed, s.pump_id || '-' || coalesce(s.pump_shift_id, 0) as key, p.name as pump, x.starts, x.ends,
    s.fuel_id as "fuelId", f.name as fuel, s.vehicle, s.slip_no as "slipNo", s.litres::float8 as litres, r.rupees::float8 as price, s.status, s.entered_by as "enteredById", u.name as "enteredBy", s.entered_at as "enteredAt", (select b.id ${ON_BILL}) as "billId"
  from credit_slip s join customer c on c.id = s.customer_id join stock_day d on d.id = s.stock_day_id join pump p on p.id = s.pump_id left join pump_shift x on x.id = s.pump_shift_id join fuel f on f.id = s.fuel_id join app_user u on u.id = s.entered_by
  left join lateral (select rupees from fuel_price where fuel_id = s.fuel_id and from_day <= d.day and replaced_by_id is null and cancelled_at is null order by from_day desc limit 1) r on true
  where s.replaced_by_id is null and s.cancelled_at is null and s.status <> 'refused'`;

async function read(sql: Sql, where: string, params: unknown[]): Promise<Slip[]> {
  const rows = await sql.query<Omit<Slip, 'shift' | 'rupees'> & { pump: string; starts: string | null; ends: string }>(`${SLIP} ${where} order by d.day, s.id`, params);
  return rows.map(({ pump, starts, ends, ...s }) => ({ ...s, shift: starts ? `${pump}, ${hours({ starts, ends })}` : pump, rupees: s.price == null ? null : round2(s.litres * s.price) }));
}

export const slipsOn = (sql: Sql, dayIds: number[]) => read(sql, `and s.status = 'counted' and s.stock_day_id = any($1::int[])`, [dayIds]);
export const unbilledSlips = (sql: Sql, customerId: number | null = null) => read(sql, `and s.status = 'counted' and ($1::int is null or s.customer_id = $1) and not exists (select 1 ${ON_BILL})`, [customerId]);
export const billSlips = (sql: Sql, billId: number) => read(sql, 'and s.id in (select credit_slip_id from bill_line where bill_id = $1)', [billId]);
export const findSlip = (sql: Sql, id: number) => one(read(sql, 'and s.id = $1', [id]));

/** K7: a price can't change under a bill. Gives the bills that hold another price than the one on record now. */
export const billsWithOldPrice = async (sql: Sql, fuelId: number): Promise<number[]> => (await sql.query<{ id: number }>(
  `select distinct b.id from bill b join bill_line l on l.bill_id = b.id join credit_slip s on s.id = l.credit_slip_id join stock_day d on d.id = s.stock_day_id
   where b.cancelled_at is null and s.fuel_id = $1 and l.price is distinct from (select rupees from fuel_price where fuel_id = $1 and from_day <= d.day and replaced_by_id is null and cancelled_at is null order by from_day desc limit 1) order by b.id`, [fuelId])).map((b) => b.id);

export const slipName = (s: Slip) => `Slip ${s.slipNo} of ${s.customer}, ${plainDay(s.day)}, ${s.vehicle}`;

// Where a slip can come from

/** A fuel of a pump in one shift. mine: this person read or checked its meters. */
export type Place = { value: string; text: string; mine: boolean };
type PlaceRow = Place & { day: Day; key: string; pumpId: number; shiftId: number | null; fuelId: number };

const handedOver = async (sql: Sql, dayId: number) => new Set((await sql.query<{ key: string }>(
  `select s.pump_id || '-' || coalesce(s.pump_shift_id, 0) as key from handover_shift s join handover h on h.id = s.handover_id where h.stock_day_id = $1 and h.cancelled_at is null`, [dayId])).map((r) => r.key));

async function placesOn(ctx: Ctx, day: Day, states: NozzleState[]): Promise<(PlaceRow & { running: boolean })[]> {
  const { sql, now, user } = ctx, tanks = new Map((await listTanks(sql)).map((t) => [t.id, t])), handed = await handedOver(sql, day.id), seen = await seenAt(sql, day.id), manages = can(user.role, 'manageCredit');
  return turnsOf(day, states, now, (await getSettings(sql)).closingTime).flatMap((t) => {
    const key = keyOf(t.pumpId, t.shift?.id);
    if (t.status === 'later' || t.shift?.mark?.why === 'not_worked') return [];
    // K4: once the money is handed over, only the manager adds a slip
    if (!manages && ((t.status !== 'open' && t.status !== 'read') || handed.has(key))) return [];
    const fuels = new Map(t.states.map((s) => { const tank = tanks.get(s.nozzle.tankId)!; return [tank.fuelId, tank.fuel]; }));
    return [...fuels].map(([fuelId, fuel]) => ({
      value: `${day.day}_${key}_${fuelId}`, text: `${day.day === dayOf(now) ? '' : `${plainDay(day.day)}, `}${t.name}, ${fuel}`, mine: !!seen.get(key)?.includes(user.id),
      running: t.status === 'open', day, key, pumpId: t.pumpId, shiftId: t.shift?.id ?? null, fuelId,
    }));
  });
}

async function openPlaces(ctx: Ctx): Promise<PlaceRow[]> {
  const days: { day: Day; states: NozzleState[] }[] = [], entry = await entryDay(ctx.sql, ctx.now), places: Awaited<ReturnType<typeof placesOn>> = [];
  for (const day of await openDays(ctx.sql)) days.push({ day, states: await nozzleStates(ctx.sql, day) });
  // The next day may have begun while this one still waits to be closed
  if (entry && !days.some((d) => d.day.day === entry.day.day)) days.push(entry);
  for (const d of days) places.push(...(await placesOn(ctx, d.day, d.states)));
  return places.sort((a, b) => Number(b.mine) - Number(a.mine) || Number(b.running) - Number(a.running));
}

const LATE_DAYS = 7;
async function closedPlaces(ctx: Ctx): Promise<PlaceRow[]> {
  const places: PlaceRow[] = [];
  for (const day of await closedDays(ctx.sql, LATE_DAYS)) places.push(...(await placesOn(ctx, day, await nozzleStates(ctx.sql, day))));
  return places;
}

const shown = (places: PlaceRow[]): Place[] => places.map(({ value, text, mine }) => ({ value, text, mine }));
/** K2: the pumps and fuels a slip can be entered for now */
export async function slipPlaces(ctx: Ctx): Promise<Place[]> { need(ctx, 'enterCredit'); return shown(await openPlaces(ctx)); }
/** K4: the same for the last closed days */
export async function latePlaces(ctx: Ctx): Promise<Place[]> { need(ctx, 'manageCredit'); return shown(await closedPlaces(ctx)); }

// Entering and correcting

type Typed = { customerId: number; vehicle: string; slipNo: string; litres: number };
const clean = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ');

/** except: the slip that is being corrected */
async function typedSlip(ctx: Ctx, input: Record<string, unknown>, fuelId: number | null, errors: Record<string, string>, except: Slip | null = null): Promise<Typed> {
  const customerId = Number(input.customerId) || 0, vehicle = clean(input.vehicle).toUpperCase(), slipNo = clean(input.slipNo).toUpperCase(), litres = parseNumber(input.litres);
  const customer = await one(ctx.sql.query<{ active: boolean }>('select active from customer where id = $1', [customerId]));
  if (!customer || (!customer.active && except?.customerId !== customerId)) errors.customerId = 'Choose a customer.';
  if (!vehicle) errors.vehicle = 'Enter the vehicle number.'; else if (vehicle.length > 30) errors.vehicle = 'Use 30 characters or fewer.';
  if (!slipNo) errors.slipNo = 'Enter the number on the slip.'; else if (slipNo.length > 30) errors.slipNo = 'Use 30 characters or fewer.';
  const most = Math.max(0, ...(await listTanks(ctx.sql)).filter((t) => fuelId == null || t.fuelId === fuelId).map((t) => t.capacity));
  if (!litres) errors.litres = 'Enter the litres.'; else if (litres > most) errors.litres = `This is more than a tank of the station holds, ${roundLitres(most)} L.`;
  if (!errors.customerId && !errors.slipNo) {
    const same = await one(read(ctx.sql, 'and s.customer_id = $1 and s.slip_no = $2 and s.id <> $3', [customerId, slipNo, except?.id ?? 0]));
    if (same) errors.slipNo = `Slip ${slipNo} of this customer is already in, on ${plainDay(same.day)}.`;
  }
  if (Object.keys(errors).length) throw new RuleError('Some details are missing or wrong.', errors);
  return { customerId, vehicle, slipNo, litres: litres! };
}

async function insertSlip(ctx: Ctx, t: Typed, p: Pick<PlaceRow, 'pumpId' | 'shiftId' | 'fuelId'>, dayId: number, status: Slip['status'], reason: string | null = null): Promise<Slip> {
  const [{ id }] = await ctx.sql.query<{ id: number }>(
    `insert into credit_slip (customer_id, stock_day_id, pump_id, pump_shift_id, fuel_id, vehicle, slip_no, litres, status, entered_by, entered_at, change_reason) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
    [t.customerId, dayId, p.pumpId, p.shiftId, p.fuelId, t.vehicle, t.slipNo, t.litres, status, ctx.user.id, ctx.now, reason]);
  return (await findSlip(ctx.sql, id))!;
}

/** K2: a slip of an open day */
export async function addSlip(ctx: Ctx, input: Record<string, unknown>): Promise<Slip> {
  need(ctx, 'enterCredit');
  const place = (await openPlaces(ctx)).find((p) => p.value === input.place), errors: Record<string, string> = {};
  if (!place) errors.place = input.place ? 'The money of this shift is already in. Tell the manager.' : 'Choose the pump and the fuel.';
  const typed = await typedSlip(ctx, input, place?.fuelId ?? null, errors);
  const slip = await insertSlip(ctx, typed, place!, place!.day.id || (await dayAfter(ctx, await needOpenDay(ctx.sql))).id, 'counted');
  await audit(ctx, { action: 'credit slip entered', subject: 'credit_slip', id: slip.id, new: slip.litres, summary: `${slipName(slip)}: ${exactLitres(slip.litres)} of ${slip.fuel}, ${slip.shift}` });
  return slip;
}

/** K4: a slip that was forgotten until its day was closed. corrections.ts asks the owner, and until then it does not count. */
export async function addLateSlip(ctx: Ctx, input: Record<string, unknown>): Promise<Slip> {
  need(ctx, 'manageCredit');
  const place = (await closedPlaces(ctx)).find((p) => p.value === input.place), errors: Record<string, string> = {};
  if (!place) errors.place = 'Choose the day, the pump and the fuel.';
  const slip = await insertSlip(ctx, await typedSlip(ctx, input, place?.fuelId ?? null, errors), place!, place!.day.id, 'waiting');
  if (slip.price == null) throw new RuleError(`There is no price for ${slip.fuel} on ${plainDay(slip.day)}.`);
  return slip;
}
export const decideLateSlip = (ctx: Ctx, id: number, approve: boolean) => ctx.sql.query('update credit_slip set status = $2 where id = $1', [id, approve ? 'counted' : 'refused']);

/** K7: a slip on a bill stays as it is */
export function needNoBill(s: Slip) {
  if (s.billId != null) throw new RuleError(`This slip is on bill ${s.billId}. Take that bill out first, then correct the slip and make the bill again.`);
}

async function openSlip(ctx: Ctx, id: number): Promise<Slip> {
  const s = await findSlip(ctx.sql, id);
  if (!s) throw new RuleError('This slip has already been changed. Load the page again.');
  if (s.closed) throw new RuleError('This day is closed, so the owner has to approve a correction.');
  return s;
}

/** Puts a new row in the place of a slip. The old one stays on record (C1). */
export async function replaceSlip(ctx: Ctx, s: Slip, over: Partial<Typed>, reason: string): Promise<Slip> {
  const [pumpId, shiftId] = s.key.split('-').map(Number), next = await insertSlip(ctx, { ...s, ...over }, { pumpId, shiftId: shiftId || null, fuelId: s.fuelId }, s.dayId, 'counted', reason);
  await ctx.sql.query('update credit_slip set replaced_by_id = $2 where id = $1', [s.id, next.id]);
  return next;
}
export const cancelSlip = (ctx: Ctx, id: number, reason: string) => ctx.sql.query('update credit_slip set cancelled_at = $2, cancelled_by = $3, change_reason = $4 where id = $1', [id, ctx.now, ctx.user.id, reason]);

/** K4: the manager corrects a slip until its day is closed */
export async function correctSlip(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'manageCredit');
  const s = await openSlip(ctx, id), errors: Record<string, string> = {}, reason = clean(input.reason).slice(0, 200);
  if (!reason) errors.reason = 'Write what went wrong.';
  const typed = await typedSlip(ctx, input, s.fuelId, errors, s);
  if (typed.customerId === s.customerId && typed.vehicle === s.vehicle && typed.slipNo === s.slipNo && typed.litres === s.litres) throw new RuleError('This is what is already on record.');
  const next = await replaceSlip(ctx, s, typed, reason), facts = (x: Slip) => ({ customer: x.customer, vehicle: x.vehicle, slip: x.slipNo, litres: x.litres });
  await audit(ctx, { action: 'credit slip corrected', subject: 'credit_slip', id: next.id, old: facts(s), new: facts(next), reason, summary: `${slipName(next)}: ${exactLitres(next.litres)} of ${next.fuel}` });
}

/** K4: an operator takes out their own slip until the money is handed over, and the manager any slip until the day is closed */
export async function removeSlip(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'enterCredit');
  const reason = text(why, 'reason', 'Write what went wrong.'), s = await openSlip(ctx, id);
  if (!can(ctx.user.role, 'manageCredit')) {
    if (s.enteredById !== ctx.user.id) throw new RuleError('Someone else entered this slip. Tell the manager.');
    if ((await handedOver(ctx.sql, s.dayId)).has(s.key)) throw new RuleError('The money of this shift is already in. Tell the manager.');
  }
  await cancelSlip(ctx, id, reason);
  await audit(ctx, { action: 'credit slip taken out', subject: 'credit_slip', id, old: s.litres, reason, summary: `${slipName(s)}: ${exactLitres(s.litres)} of ${s.fuel}` });
}

export type OwnSlip = Slip & { fixable: boolean };
/** The slips a person entered on the open days */
export async function ownSlips(ctx: Ctx): Promise<OwnSlip[]> {
  need(ctx, 'enterCredit');
  const days = await openDays(ctx.sql), handed = new Map<number, Set<string>>();
  for (const d of days) handed.set(d.id, await handedOver(ctx.sql, d.id));
  return (await slipsOn(ctx.sql, days.map((d) => d.id))).filter((s) => s.enteredById === ctx.user.id).map((s) => ({ ...s, fixable: can(ctx.user.role, 'manageCredit') || !handed.get(s.dayId)!.has(s.key) }));
}
