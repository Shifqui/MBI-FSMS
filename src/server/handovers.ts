import { difference, money as show, parseNumber } from '@/domain/numbers';
import { can, type Role } from '@/domain/roles';
import { plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { handoversOf, keyOf, openMoney, type Handover } from './money';
import type { Day } from './station';

const openDays = (sql: Sql) => sql.query<Day>('select id, day::text as day, closed_at as "closedAt" from stock_day where closed_at is null order by day');

export type Worker = { id: number; name: string; role: Role };
/** Everyone who can have worked a shift, operators first */
export const listWorkers = (sql: Sql) => sql.query<Worker>(`select id, name, role from app_user where active order by (role = 'operator') desc, name`);

/** Who read or checked the meters of each shift. That is most likely the person who worked it. */
async function seenAt(sql: Sql, dayId: number): Promise<Map<string, number[]>> {
  const rows = await sql.query<{ pumpId: number; shiftId: number | null; userId: number }>(
    `select n.pump_id as "pumpId", m.pump_shift_id as "shiftId", m.entered_by as "userId" from meter_entry m join nozzle n on n.id = m.nozzle_id join app_user u on u.id = m.entered_by
     where m.stock_day_id = $1 and m.kind in ('shift', 'closing') and m.replaced_by_id is null and m.cancelled_at is null and u.role = 'operator'
     union select n.pump_id, c.pump_shift_id, c.checked_by from start_check c join nozzle n on n.id = c.nozzle_id join app_user u on u.id = c.checked_by where c.stock_day_id = $1 and u.role = 'operator'`, [dayId]);
  const seen = new Map<string, number[]>();
  for (const r of rows) seen.set(keyOf(r.pumpId, r.shiftId), [...(seen.get(keyOf(r.pumpId, r.shiftId)) ?? []), r.userId]);
  return seen;
}

/** by: the operator who most likely worked it */
export type OpenShift = { key: string; name: string; mine: boolean; by: number | null };

/** M3: the shifts whose money can be handed over now, for each open day. No litres and no rupees, because operators see this list. */
export async function shiftsToHandOver(ctx: Ctx): Promise<{ day: Day; shifts: OpenShift[] }[]> {
  need(ctx, 'handOverMoney');
  const result: { day: Day; shifts: OpenShift[] }[] = [];
  for (const day of await openDays(ctx.sql)) {
    const { ready } = await openMoney(ctx.sql, day, ctx.now), seen = await seenAt(ctx.sql, day.id);
    if (ready.length) result.push({ day, shifts: ready.map((r) => ({ ...r, mine: !!seen.get(r.key)?.includes(ctx.user.id), by: seen.get(r.key)?.[0] ?? null })) });
  }
  // An operator who starts work sees their own shift before one that someone else left behind
  return result.sort((a, b) => Number(b.shifts.some((s) => s.mine)) - Number(a.shifts.some((s) => s.mine)));
}

export type OwnHandover = Pick<Handover, 'id' | 'name' | 'cash' | 'card'> & { day: string; counted: boolean };
/** What a person handed over on the open days, without what it should have been (M10) */
export async function ownHandovers(ctx: Ctx): Promise<OwnHandover[]> {
  const days = await openDays(ctx.sql);
  return (await handoversOf(ctx.sql, days.map((d) => d.id))).filter((h) => h.operatorId === ctx.user.id)
    .map((h) => ({ id: h.id, name: h.name, cash: h.cash, card: h.card, day: days.find((d) => d.id === h.dayId)!.day, counted: !!h.confirmedAt }));
}

function amounts(input: Record<string, unknown>, errors: Record<string, string> = {}) {
  const cash = parseNumber(input.cash), card = parseNumber(input.card);
  if (cash == null) errors.cash = 'Enter the cash, or 0 when there is none.';
  if (card == null) errors.card = 'Enter the card total, or 0 when there is none.';
  if (Object.keys(errors).length) throw new RuleError('Some details are missing or wrong.', errors);
  return { cash: cash!, card: card! };
}

const insertMoney = (ctx: Ctx, id: number, m: { cash: number; card: number }, reason: string | null = null) =>
  ctx.sql.query('insert into handover_money (handover_id, cash, card, entered_by, entered_at, reason) values ($1, $2, $3, $4, $5, $6)', [id, m.cash, m.card, ctx.user.id, ctx.now, reason]);

const parts = (m: { cash: number; card: number }) => `${show(m.cash)} cash and ${show(m.card)} card`;

async function findHandover(sql: Sql, id: number): Promise<{ h: Handover; day: Day }> {
  const day = await one(sql.query<Day>('select d.id, d.day::text as day, d.closed_at as "closedAt" from handover h join stock_day d on d.id = h.stock_day_id where h.id = $1', [id]));
  const h = day && (await handoversOf(sql, [day.id])).find((x) => x.id === id);
  if (!h || !day) throw new RuleError('This money has already been taken out. Load the page again.');
  return { h, day };
}

/** M7: above the limit the manager writes down why. With two handovers in one check, only the last one can show the difference. */
async function confirm(ctx: Ctx, day: Day, id: number, typedNote: unknown): Promise<number | null> {
  const note = String(typedNote ?? '').trim().slice(0, 200) || null, check = (await openMoney(ctx.sql, day, ctx.now)).checks.find((c) => c.paid.includes(id));
  if (check?.flagged && !note && check.handovers.every((h) => h.id === id || h.confirmedAt)) throw new RuleError(`This is ${difference(check.difference!)}. Count it again. If the count is right, write down why.`, { note: 'Write down why.' });
  await ctx.sql.query('update handover set confirmed_by = $2, confirmed_at = $3, note = $4 where id = $1', [id, ctx.user.id, ctx.now, note]);
  return check?.difference ?? null;
}

/** M3 and M4: an operator hands over their own money, and it waits for the manager's count. What a manager enters is already counted. */
export async function enterMoney(ctx: Ctx, input: Record<string, unknown>): Promise<{ counted: boolean; difference: number | null }> {
  need(ctx, 'handOverMoney');
  const day = (await openDays(ctx.sql)).find((d) => d.id === Number(input.dayId)), counts = can(ctx.user.role, 'countMoney'), errors: Record<string, string> = {};
  if (!day) throw new RuleError('This day is closed. Tell the manager.');
  const { ready } = await openMoney(ctx.sql, day, ctx.now), chosen = Object.keys(input).filter((k) => k.startsWith('shift-') && input[k] === 'on').map((k) => k.slice(6));
  if (!chosen.length) errors.shifts = 'Choose the shift this money is from.';
  if (chosen.some((key) => !ready.some((r) => r.key === key))) throw new RuleError('The money of a shift you chose is already in. Load the page again.');
  const worker = counts ? (await listWorkers(ctx.sql)).find((x) => x.id === Number(input.operatorId)) : ctx.user;
  if (!worker) errors.operatorId = 'Choose who worked the shift.';
  const m = amounts(input, errors);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into handover (stock_day_id, operator_id, entered_by, entered_at) values ($1, $2, $3, $4) returning id', [day.id, worker!.id, ctx.user.id, ctx.now]);
  for (const key of chosen) {
    const [pumpId, shiftId] = key.split('-').map(Number);
    await ctx.sql.query('insert into handover_shift (handover_id, pump_id, pump_shift_id) values ($1, $2, $3)', [id, pumpId, shiftId || null]);
  }
  await insertMoney(ctx, id, m);
  const out = counts ? await confirm(ctx, day, id, input.note) : null, { h } = await findHandover(ctx.sql, id);
  await audit(ctx, { action: counts ? 'money entered and counted' : 'money handed over', subject: 'handover', id, new: m, reason: h.note, summary: `${h.operator}, ${plainDay(day.day)}, ${h.name}: ${parts(m)}${out == null ? '' : `. ${difference(out)}`}` });
  return { counted: counts, difference: out };
}

/** M4: the manager's own count. It takes the place of what the operator typed, which stays on record. */
export async function countMoney(ctx: Ctx, id: number, input: Record<string, unknown>): Promise<{ operator: string; difference: number | null }> {
  need(ctx, 'countMoney');
  const { h, day } = await findHandover(ctx.sql, id);
  if (h.confirmedAt) throw new RuleError('This money has already been counted. Load the page again.');
  const m = amounts(input), changed = m.cash !== h.cash || m.card !== h.card;
  if (changed) await insertMoney(ctx, id, m, 'Counted');
  const out = await confirm(ctx, day, id, input.note);
  await audit(ctx, {
    action: 'money counted', subject: 'handover', id, old: changed ? { cash: h.cash, card: h.card } : undefined, new: m, reason: String(input.note ?? '').trim() || null,
    summary: `${h.operator}, ${plainDay(day.day)}, ${h.name}: ${parts(m)}${changed ? `, not ${parts(h)}` : ''}${out == null ? '' : `. ${difference(out)}`}`,
  });
  return { operator: h.operator, difference: out };
}

/** M9: a counting mistake, until the day is closed. Later the manager asks the owner, through corrections.ts. */
export async function correctMoney(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'countMoney');
  const { h, day } = await findHandover(ctx.sql, id), errors: Record<string, string> = {}, reason = String(input.reason ?? '').trim().slice(0, 200);
  if (day.closedAt) throw new RuleError('This day is closed, so the owner has to approve a correction.');
  if (!h.confirmedAt) throw new RuleError('This money has not been counted yet.');
  if (!reason) errors.reason = 'Write what went wrong.';
  const m = amounts(input, errors);
  if (m.cash === h.cash && m.card === h.card) throw new RuleError('These are the amounts already on record.');
  await insertMoney(ctx, id, m, reason);
  await audit(ctx, { action: 'money corrected', subject: 'handover', id, old: { cash: h.cash, card: h.card }, new: m, reason, summary: `${h.operator}, ${plainDay(day.day)}, ${h.name}: ${parts(h)} to ${parts(m)}` });
}

/** For a correction that the owner approves after the close */
export async function replaceMoney(ctx: Ctx, id: number, part: { cash?: number; card?: number }, reason: string) {
  const { h } = await findHandover(ctx.sql, id);
  await insertMoney(ctx, id, { cash: h.cash, card: h.card, ...part }, reason);
}

/** Money that was entered for the wrong shift or the wrong person is taken out and entered again */
export async function cancelMoney(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'countMoney');
  const reason = text(why, 'reason', 'Write why it is wrong.'), { h, day } = await findHandover(ctx.sql, id);
  if (day.closedAt) throw new RuleError('This day is closed.');
  await ctx.sql.query('update handover set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1', [id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: 'money taken out', subject: 'handover', id, old: { cash: h.cash, card: h.card }, reason, summary: `${h.operator}, ${plainDay(day.day)}, ${h.name}: ${parts(h)}` });
}

export const countWaitingMoney = async (sql: Sql) => (await sql.query<{ n: number }>('select count(*)::int as n from handover where confirmed_at is null and cancelled_at is null'))[0].n;
