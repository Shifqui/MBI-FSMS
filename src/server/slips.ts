import { PAY_METHODS, slipAmount, type PayMethod } from '@/domain/credit';
import { keyOf } from '@/domain/money';
import { exactLitres, litres as roundLitres, money, parseNumber, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { dayOf, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { nozzleStates, type NozzleState } from './readings';
import { getSettings } from './settings';
import { entryDay, seenAt, turnsOf } from './shift-readings';
import { hours } from './shifts';
import { closedDays, dayAfter, listTanks, needOpenDay, openDays, type Day } from './station';

/** K13: how someone who pays the same day paid. key: the shift that took the money, or null when the manager has it. */
export type Paid = { id: number; rupees: number; method: PayMethod; by: string; byId: number; key: string | null; dayId: number | null };
/** Fuel given on credit (K2) */
export type Slip = {
  id: number; /** Null for someone who pays the same day (K13) */ customerId: number | null; customer: string; dayId: number; day: string; closed: boolean;
  /** The shift it was given in, as keyOf() writes it, and in words */
  key: string; shift: string;
  fuelId: number; fuel: string; /** Null for a vehicle without a number plate */ vehicle: string | null; receiver: string | null; slipNo: string | null; litres: number;
  /** The rupees on the slip, when it says an amount */
  fixed: number | null;
  /** The price of the day, and what the slip comes to. Null while the day has no price for the fuel. */
  price: number | null; rupees: number | null;
  status: 'counted' | 'waiting'; enteredById: number; enteredBy: string; enteredAt: Date;
  /** The bill it is on */
  billId: number | null;
  /** Only for someone who pays the same day */
  paid: Paid | null;
};

const ON_BILL = 'from bill_line l join bill b on b.id = l.bill_id where l.credit_slip_id = s.id and b.cancelled_at is null';
const PRICE = 'select rupees::float8 as rupees from fuel_price where fuel_id = $1 and from_day <= $2 and replaced_by_id is null and cancelled_at is null order by from_day desc limit 1';
const SLIP = `select s.id, s.customer_id as "customerId", coalesce(c.name, s.person) as customer, d.id as "dayId", d.day::text as day, d.closed_at is not null as closed, s.pump_id || '-' || coalesce(s.pump_shift_id, 0) as key, p.name as pump, x.starts, x.ends,
    s.fuel_id as "fuelId", f.name as fuel, s.vehicle, s.receiver, s.slip_no as "slipNo", s.litres::float8 as litres, s.rupees::float8 as fixed, r.rupees::float8 as price, s.status, s.entered_by as "enteredById", u.name as "enteredBy", s.entered_at as "enteredAt", (select b.id ${ON_BILL}) as "billId", y.paid
  from credit_slip s left join customer c on c.id = s.customer_id join stock_day d on d.id = s.stock_day_id join pump p on p.id = s.pump_id left join pump_shift x on x.id = s.pump_shift_id join fuel f on f.id = s.fuel_id join app_user u on u.id = s.entered_by
  left join lateral (select rupees from fuel_price where fuel_id = s.fuel_id and from_day <= d.day and replaced_by_id is null and cancelled_at is null order by from_day desc limit 1) r on true
  left join lateral (select json_build_object('id', m.id, 'rupees', m.rupees::float8, 'method', m.method, 'by', e.name, 'byId', e.id, 'key', m.pump_id || '-' || coalesce(m.pump_shift_id, 0), 'dayId', m.stock_day_id) as paid
    from customer_payment m join app_user e on e.id = m.entered_by where s.customer_id is null and m.credit_slip_id = s.id and m.cancelled_at is null limit 1) y on true
  where s.replaced_by_id is null and s.cancelled_at is null and s.status <> 'refused'`;

async function read(sql: Sql, where: string, params: unknown[]): Promise<Slip[]> {
  const rows = await sql.query<Omit<Slip, 'shift' | 'rupees'> & { pump: string; starts: string | null; ends: string }>(`${SLIP} ${where} order by d.day, s.id`, params);
  return rows.map(({ pump, starts, ends, ...s }) => ({ ...s, shift: starts ? `${pump}, ${hours({ starts, ends })}` : pump, rupees: s.fixed ?? (s.price == null ? null : round2(s.litres * s.price)) }));
}

export const slipsOn = (sql: Sql, dayIds: number[]) => read(sql, `and s.status = 'counted' and s.stock_day_id = any($1::int[])`, [dayIds]);
/** The slips of one customer, or of all of them. Never the people who pay the same day. */
export const customerSlips = (sql: Sql, customerId: number | null = null) => read(sql, `and s.status = 'counted' and s.customer_id is not null and ($1::int is null or s.customer_id = $1)`, [customerId]);
export const unbilledSlips = (sql: Sql, customerId: number | null = null) => read(sql, `and s.status = 'counted' and s.customer_id is not null and ($1::int is null or s.customer_id = $1) and not exists (select 1 ${ON_BILL})`, [customerId]);
export const billSlips = (sql: Sql, billId: number) => read(sql, 'and s.id in (select credit_slip_id from bill_line where bill_id = $1)', [billId]);
export const findSlip = (sql: Sql, id: number) => one(read(sql, 'and s.id = $1', [id]));

/** K7: a price can't change under a bill. Gives the bills that hold another price than the one on record now. */
export const billsWithOldPrice = async (sql: Sql, fuelId: number): Promise<number[]> => (await sql.query<{ id: number }>(
  `select distinct b.id from bill b join bill_line l on l.bill_id = b.id join credit_slip s on s.id = l.credit_slip_id join stock_day d on d.id = s.stock_day_id
   where b.cancelled_at is null and s.fuel_id = $1 and l.price is distinct from (select rupees from fuel_price where fuel_id = $1 and from_day <= d.day and replaced_by_id is null and cancelled_at is null order by from_day desc limit 1) order by b.id`, [fuelId])).map((b) => b.id);

export const vehicleOf = (s: Pick<Slip, 'vehicle'>) => s.vehicle ?? 'no number plate';
export const slipName = (s: Slip) => `${s.customerId == null ? `${s.customer}, paying the same day` : `Slip ${s.slipNo} of ${s.customer}`}, ${plainDay(s.day)}, ${vehicleOf(s)}`;

// Where a slip can come from

/** A fuel of a pump in one shift. mine: this person read or checked its meters. */
export type Place = { value: string; text: string; mine: boolean };
type PlaceRow = Place & { /** The same without the fuel */ where: string; day: Day; key: string; pumpId: number; shiftId: number | null; fuelId: number };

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
    const where = `${day.day === dayOf(now) ? '' : `${plainDay(day.day)}, `}${t.name}`;
    return [...fuels].map(([fuelId, fuel]) => ({
      value: `${day.day}_${key}_${fuelId}`, text: `${where}, ${fuel}`, where, mine: !!seen.get(key)?.includes(user.id),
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

/** customerId is null for someone who pays the same day, and then person is their name (K13) */
type Typed = { customerId: number | null; person: string | null; vehicle: string | null; receiver: string | null; slipNo: string | null; litres: number; fixed: number | null };
const clean = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ');
const asTyped = (s: Slip): Typed => ({ customerId: s.customerId, person: s.customerId == null ? s.customer : null, vehicle: s.vehicle, receiver: s.receiver, slipNo: s.slipNo, litres: s.litres, fixed: s.fixed });

/** place: where the fuel came from, once that is known. except: the slip that is being corrected. */
async function typedSlip(ctx: Ctx, input: Record<string, unknown>, sameDay: boolean, place: { fuelId: number; day: string } | null, errors: Record<string, string>, except: Slip | null = null): Promise<Typed> {
  const customerId = Number(input.customerId) || 0, vehicle = clean(input.vehicle).toUpperCase(), slipNo = clean(input.slipNo).toUpperCase(), receiver = clean(input.receiver), person = clean(input.person), noPlate = input.noPlate === 'on';
  const line = (field: string, value: string, missing: string, max: number) => { if (!value) errors[field] = missing; else if (value.length > max) errors[field] = `Use ${max} characters or fewer.`; };
  if (sameDay) line('person', person, 'Enter the name.', 60);
  else {
    const customer = await one(ctx.sql.query<{ active: boolean }>('select active from customer where id = $1', [customerId]));
    if (!customer || (!customer.active && except?.customerId !== customerId)) errors.customerId = 'Choose a customer.';
    line('receiver', receiver, 'Enter the receiver’s name.', 60);
    line('slipNo', slipNo, 'Enter the number on the slip.', 30);
    // The numbers come from the station's own slip book, so one number is one slip. Its petrol and its diesel are entered apart.
    const same = slipNo && (await read(ctx.sql, 'and s.customer_id is not null and s.slip_no = $1 and s.id <> $2', [slipNo, except?.id ?? 0])).find((s) => !place || s.customerId !== customerId || s.day !== place.day || s.fuelId === place.fuelId);
    if (same) errors.slipNo = `Slip ${slipNo} is already in, for ${same.customer} on ${plainDay(same.day)}: ${exactLitres(same.litres)} of ${same.fuel}.`;
  }
  if (vehicle && noPlate) errors.vehicle = 'Leave this empty, or take the tick away.';
  else if (!noPlate) line('vehicle', vehicle, 'Enter the vehicle number, or tick that it has none.', 30);
  const litres = parseNumber(input.litres), rupees = parseNumber(input.rupees), wrong = (v: number | null, raw: unknown) => v == null && clean(raw) !== '';
  if (wrong(litres, input.litres)) errors.litres = 'Enter a number.';
  if (wrong(rupees, input.rupees)) errors.rupees = 'Enter a number.';
  const price = place && (await one(ctx.sql.query<{ rupees: number }>(PRICE, [place.fuelId, place.day])))?.rupees, amount = slipAmount(litres, rupees, price ?? null);
  if (amount === 'empty') errors.litres ??= 'Enter the litres or the rupees.';
  else if (amount === 'no price') { if (place) errors.rupees ??= 'There is no price for this fuel yet. Enter the litres.'; }
  else if (amount === 'different') errors.rupees ??= `${exactLitres(litres!)} at ${money(price!)} comes to ${money(round2(litres! * price!))}. Check both, or leave one empty.`;
  else {
    const most = Math.max(0, ...(await listTanks(ctx.sql)).filter((t) => !place || t.fuelId === place.fuelId).map((t) => t.capacity));
    if (amount.litres > most) errors[litres ? 'litres' : 'rupees'] = `This is more than a tank of the station holds, ${roundLitres(most)} L.`;
  }
  if (Object.keys(errors).length || typeof amount === 'string') throw new RuleError('Some details are missing or wrong.', errors);
  return { customerId: sameDay ? null : customerId, person: sameDay ? person : null, vehicle: vehicle || null, receiver: sameDay ? null : receiver, slipNo: sameDay ? null : slipNo, litres: amount.litres, fixed: amount.rupees };
}

async function insertSlip(ctx: Ctx, t: Typed, p: Pick<PlaceRow, 'pumpId' | 'shiftId' | 'fuelId'>, dayId: number, status: Slip['status'], reason: string | null = null): Promise<Slip> {
  const [{ id }] = await ctx.sql.query<{ id: number }>(
    `insert into credit_slip (customer_id, person, stock_day_id, pump_id, pump_shift_id, fuel_id, vehicle, receiver, slip_no, litres, rupees, status, entered_by, entered_at, change_reason) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning id`,
    [t.customerId, t.person, dayId, p.pumpId, p.shiftId, p.fuelId, t.vehicle, t.receiver, t.slipNo, t.litres, t.fixed, status, ctx.user.id, ctx.now, reason]);
  return (await findSlip(ctx.sql, id))!;
}

/** The id of a day a shift is in. The next day gets its row when something is first entered for it. */
const dayIdOf = async (ctx: Ctx, day: Day) => day.id || (await dayAfter(ctx, await needOpenDay(ctx.sql))).id;
const at = (p: PlaceRow | undefined) => (p ? { fuelId: p.fuelId, day: p.day.day } : null);

/** K2: a slip of an open day. With sameDay it is for someone who pays later the same day (K13). */
export async function addSlip(ctx: Ctx, input: Record<string, unknown>, sameDay = false): Promise<Slip> {
  need(ctx, 'enterCredit');
  const place = (await openPlaces(ctx)).find((p) => p.value === input.place), errors: Record<string, string> = {};
  if (!place) errors.place = input.place ? 'The money of this shift is already in. Tell the manager.' : 'Choose the pump and the fuel.';
  const typed = await typedSlip(ctx, input, sameDay, at(place), errors);
  const slip = await insertSlip(ctx, typed, place!, await dayIdOf(ctx, place!.day), 'counted');
  await audit(ctx, { action: sameDay ? 'fuel to be paid the same day' : 'credit slip entered', subject: 'credit_slip', id: slip.id, new: slip.litres, summary: `${slipName(slip)}: ${exactLitres(slip.litres)} of ${slip.fuel}, ${slip.shift}` });
  return slip;
}

/** K4: a slip that was forgotten until its day was closed. corrections.ts puts it on record as a correction, and then it counts. */
export async function addLateSlip(ctx: Ctx, input: Record<string, unknown>): Promise<Slip> {
  need(ctx, 'manageCredit');
  const place = (await closedPlaces(ctx)).find((p) => p.value === input.place), errors: Record<string, string> = {};
  if (!place) errors.place = 'Choose the day, the pump and the fuel.';
  const slip = await insertSlip(ctx, await typedSlip(ctx, input, false, at(place), errors), place!, place!.day.id, 'waiting');
  if (slip.price == null) throw new RuleError(`There is no price for ${slip.fuel} on ${plainDay(slip.day)}.`);
  return slip;
}
export const decideLateSlip = (ctx: Ctx, id: number, approve: boolean) => ctx.sql.query('update credit_slip set status = $2 where id = $1', [id, approve ? 'counted' : 'refused']);

/** K7 and K13: a slip on a bill, or one that was paid the same day, stays as it is */
export function needNoBill(s: Slip) {
  if (s.billId != null) throw new RuleError(`This slip is on bill ${s.billId}. Take that bill out first, then correct the slip and make the bill again.`);
  if (s.paid) throw new RuleError(`${s.customer} has already paid for this. Take the payment back first.`);
}

async function openSlip(ctx: Ctx, id: number): Promise<Slip> {
  const s = await findSlip(ctx.sql, id);
  if (!s) throw new RuleError('This slip has already been changed. Load the page again.');
  if (s.closed) throw new RuleError('This day is closed. Correct it on the Sales and cash page, with the closed days.');
  needNoBill(s);
  return s;
}

/** Puts a new row in the place of a slip. The old one stays on record (C1). */
export async function replaceSlip(ctx: Ctx, s: Slip, over: Partial<Typed>, reason: string): Promise<Slip> {
  const [pumpId, shiftId] = s.key.split('-').map(Number), next = await insertSlip(ctx, { ...asTyped(s), ...over }, { pumpId, shiftId: shiftId || null, fuelId: s.fuelId }, s.dayId, 'counted', reason);
  await ctx.sql.query('update credit_slip set replaced_by_id = $2 where id = $1', [s.id, next.id]);
  await ctx.sql.query('update customer_payment set credit_slip_id = $2 where credit_slip_id = $1', [s.id, next.id]);
  return next;
}
export const cancelSlip = (ctx: Ctx, id: number, reason: string) => ctx.sql.query('update credit_slip set cancelled_at = $2, cancelled_by = $3, change_reason = $4 where id = $1', [id, ctx.now, ctx.user.id, reason]);

/** K4: the manager corrects a slip until its day is closed */
export async function correctSlip(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'manageCredit');
  const s = await openSlip(ctx, id), errors: Record<string, string> = {}, reason = clean(input.reason).slice(0, 200);
  if (!reason) errors.reason = 'Write what went wrong.';
  const old = asTyped(s), typed = await typedSlip(ctx, input, s.customerId == null, s, errors, s);
  if ((Object.keys(old) as (keyof Typed)[]).every((k) => typed[k] === old[k])) throw new RuleError('This is what is already on record.');
  const next = await replaceSlip(ctx, s, typed, reason), facts = (x: Slip) => ({ customer: x.customer, vehicle: x.vehicle, receiver: x.receiver, slip: x.slipNo, litres: x.litres, rupees: x.rupees });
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

// People who pay later the same day (K13)

/** Everyone who has not paid yet, on the open days */
export const unpaidSameDay = async (sql: Sql) => (await read(sql, 'and s.customer_id is null and d.closed_at is null', [])).filter((s) => !s.paid);

/** The shifts whose money a payment can go into now. Operators only get shifts that have not handed over yet. */
export async function takingPlaces(ctx: Ctx): Promise<Place[]> {
  need(ctx, 'enterCredit');
  return [...new Map((await openPlaces(ctx)).map((p) => [`${p.day.day}_${p.key}`, { value: `${p.day.day}_${p.key}`, text: p.where, mine: p.mine }])).values()];
}
export const TO_MANAGER = 'manager';

/** K13: the whole amount, to an operator as part of the money of a shift, or to the manager */
export async function paySameDay(ctx: Ctx, id: number, input: Record<string, unknown>): Promise<{ name: string; rupees: number }> {
  need(ctx, 'enterCredit');
  const s = await openSlip(ctx, id), manages = can(ctx.user.role, 'manageCredit'), method = String(input.method ?? '') as PayMethod, errors: Record<string, string> = {}, value = String(input.into ?? '');
  if (s.customerId != null) throw new RuleError('This is a slip of a credit customer. Enter the payment on the page of that customer.');
  if (s.rupees == null) throw new RuleError(`There is no price for ${s.fuel} on ${plainDay(s.day)} yet. Tell the manager.`);
  const place = (await openPlaces(ctx)).find((p) => `${p.day.day}_${p.key}` === value);
  if (!place && !(manages && value === TO_MANAGER)) errors.into = 'Choose where the money went.';
  if (method !== 'cash' && method !== 'card' && !(method === 'bank' && value === TO_MANAGER)) errors.method = 'Choose how it was paid.';
  if (Object.keys(errors).length) throw new RuleError('Check the payment.', errors);
  const [paymentId] = await ctx.sql.query<{ id: number }>('insert into customer_payment (credit_slip_id, rupees, method, paid_on, stock_day_id, pump_id, pump_shift_id, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id',
    [id, s.rupees, method, dayOf(ctx.now), place ? await dayIdOf(ctx, place.day) : null, place?.pumpId ?? null, place?.shiftId ?? null, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'paid the same day', subject: 'customer_payment', id: paymentId.id, new: s.rupees, summary: `${slipName(s)}: ${money(s.rupees)}, ${PAY_METHODS[method].toLowerCase()}, ${place ? `in the money of ${place.where}` : 'to the manager'}` });
  return { name: s.customer, rupees: s.rupees };
}

/** K13: an operator takes back their own entry until the money is handed over, and the manager any until the day is closed */
export async function unpaySameDay(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'enterCredit');
  const reason = text(why, 'reason', 'Write what went wrong.'), s = await findSlip(ctx.sql, id), p = s?.paid;
  if (!s || !p) throw new RuleError('This payment has already been taken back. Load the page again.');
  if (s.closed || (p.dayId != null && !(await openDays(ctx.sql)).some((d) => d.id === p.dayId))) throw new RuleError('The day is closed, so this payment can’t be taken back.');
  if (!can(ctx.user.role, 'manageCredit') && (p.byId !== ctx.user.id || p.key == null || (await handedOver(ctx.sql, p.dayId!)).has(p.key))) throw new RuleError('Only the manager can take this payment back.');
  await ctx.sql.query('update customer_payment set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1', [p.id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: 'same-day payment taken back', subject: 'customer_payment', id: p.id, old: p.rupees, reason, summary: `${slipName(s)}: ${money(p.rupees)}` });
}

/** K13: someone who did not pay after all becomes a slip on a customer's account */
export async function moveToAccount(ctx: Ctx, id: number, input: Record<string, unknown>): Promise<Slip> {
  need(ctx, 'manageCredit');
  const s = await openSlip(ctx, id);
  if (s.customerId != null) throw new RuleError('This slip is already on an account.');
  const typed = await typedSlip(ctx, { customerId: input.customerId, slipNo: input.slipNo, receiver: input.receiver, vehicle: s.vehicle, noPlate: s.vehicle ? '' : 'on', litres: s.litres, rupees: s.fixed }, false, s, {}, s);
  const next = await replaceSlip(ctx, s, typed, 'Did not pay the same day');
  await audit(ctx, { action: 'put on an account', subject: 'credit_slip', id: next.id, old: { customer: s.customer }, new: { customer: next.customer, slip: next.slipNo }, summary: `${slipName(next)}: ${exactLitres(next.litres)} of ${next.fuel}, first for ${s.customer}` });
  return next;
}

export type Taken = { dayId: number; key: string; rupees: number; method: PayMethod; byId: number; person: string };
/** K13: money for earlier fuel that went into the money of a shift */
export const takenOn = (sql: Sql, dayIds: number[]) => sql.query<Taken>(
  `select p.stock_day_id as "dayId", p.pump_id || '-' || coalesce(p.pump_shift_id, 0) as key, p.rupees::float8 as rupees, p.method, p.entered_by as "byId", s.person
   from customer_payment p join credit_slip s on s.id = p.credit_slip_id where p.pump_id is not null and p.cancelled_at is null and p.stock_day_id = any($1::int[]) order by p.id`, [dayIds]);
