import { exactLitres, litres as show, money, parseNumber, reading } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { plainDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';
import { getSettings } from './settings';
import { listNozzles, listTanks, replaceStartFigure, type Day } from './station';
import { findDelivery, replaceDelivery } from './deliveries';
import { replaceMoney } from './handovers';
import { handoversOf } from './money';
import { replaceReading } from './readings';
import { hours } from './shifts';
import { addLateSlip, cancelSlip, decideLateSlip, findSlip, needNoBill, replaceSlip, slipName, type Slip } from './slips';
import { saveResults } from './closing';
import { updateAlerts } from './stock';

// closing_reading also covers a reading at the end of a shift
export type CorrectionKind = 'delivery_litres' | 'delivery_cost' | 'delivery_cancel' | 'starting_figure' | 'closing_reading' | 'handover_cash' | 'handover_card'
  | 'credit_litres' | 'credit_cancel' | 'credit_add';
/** K4 and M9: the manager corrects these alone, also after the close, and the owner sees it */
const countsAtOnce = (kind: CorrectionKind) => kind.startsWith('credit_') || kind.startsWith('handover_');
const isCredit = (kind: CorrectionKind) => kind.startsWith('credit_'), takesOut = (kind: CorrectionKind) => kind === 'delivery_cancel' || kind === 'credit_cancel';
export type Correction = {
  id: number; kind: CorrectionKind; subjectId: number; day: string | null; oldValue: number; newValue: number; reason: string;
  status: 'waiting' | 'approved' | 'refused'; askedBy: string; askedAt: Date; what: string;
};

export const hasClosedDay = async (sql: Sql) => !!(await one(sql.query('select 1 from stock_day where closed_at is not null')));

type Subject = { dayId: number | null; closed: boolean; from: string; value: number; what: string };

/** The record a correction is about, as it stands now. Null when it was changed or taken out in the meantime. */
async function findSubject(sql: Sql, kind: CorrectionKind, id: number): Promise<Subject | null> {
  if (kind === 'starting_figure') {
    const s = await one(sql.query<{ tankId: number; litres: number; asOf: string }>('select tank_id as "tankId", litres::float8 as litres, as_of::text as "asOf" from tank_start where id = $1 and replaced_by_id is null', [id]));
    const tank = s && (await listTanks(sql)).find((t) => t.id === s.tankId);
    return s && tank ? { dayId: null, closed: await hasClosedDay(sql), from: s.asOf, value: s.litres, what: `Starting figure of ${tank.fuel}, ${tank.name}` } : null;
  }
  if (kind === 'closing_reading') {
    const m = await one(sql.query<{ nozzleId: number; starts: string | null; ends: string; reading: number; dayId: number; day: string; closed: boolean }>(
      `select m.nozzle_id as "nozzleId", x.starts, x.ends, m.reading::float8 as reading, d.id as "dayId", d.day::text as day, d.closed_at is not null as closed from meter_entry m join stock_day d on d.id = m.stock_day_id left join pump_shift x on x.id = m.pump_shift_id
       where m.id = $1 and m.kind in ('closing', 'shift') and m.replaced_by_id is null and m.cancelled_at is null`, [id]));
    const n = m && (await listNozzles(sql)).find((x) => x.id === m.nozzleId);
    return m && n ? { dayId: m.dayId, closed: m.closed, from: m.day, value: m.reading, what: `${m.starts ? 'Shift reading' : 'Closing reading'} of ${n.label}, ${n.fuel}, on ${plainDay(m.day)}${m.starts ? `, ${hours({ starts: m.starts, ends: m.ends })}` : ''}` } : null;
  }
  if (kind === 'handover_cash' || kind === 'handover_card') {
    const day = await one(sql.query<Day>('select d.id, d.day::text as day, d.closed_at as "closedAt" from handover h join stock_day d on d.id = h.stock_day_id where h.id = $1', [id])), h = day && (await handoversOf(sql, [day.id])).find((x) => x.id === id);
    const cash = kind === 'handover_cash';
    return h && day ? { dayId: day.id, closed: !!day.closedAt, from: day.day, value: cash ? h.cash : h.card, what: `${cash ? 'Cash' : 'Card total'} from ${h.operator} on ${plainDay(day.day)}, ${h.name}` } : null;
  }
  if (kind === 'credit_litres' || kind === 'credit_cancel' || kind === 'credit_add') {
    const s = await findSlip(sql, id);
    if (!s || (s.status === 'waiting') !== (kind === 'credit_add')) return null;
    return { dayId: s.dayId, closed: s.closed, from: s.day, value: kind === 'credit_add' ? 0 : s.litres, what: `${{ credit_litres: 'Litres on ', credit_cancel: 'Take out ', credit_add: 'Forgotten: ' }[kind]}${slipName(s)}, ${s.fuel}` };
  }
  const d = await findDelivery(sql, id);
  if (!d || d.status !== 'confirmed') return null;
  const name = `delivery of ${d.fuel} on ${plainDay(d.day)}, invoice ${d.invoiceNo}`;
  return {
    dayId: d.stockDayId, closed: d.dayClosed, from: d.day, value: kind === 'delivery_cost' ? d.cost! : d.litres,
    what: { delivery_litres: 'Litres on the ', delivery_cost: 'Cost on the ', delivery_cancel: 'Take out the ' }[kind] + name,
  };
}

const showValue = (kind: CorrectionKind, v: number) => (isCredit(kind) ? exactLitres(v) : kind === 'closing_reading' ? reading(v) : kind === 'handover_cash' || kind === 'handover_card' ? money(v) : kind === 'delivery_cost' ? `Rs ${v}` : `${show(v)} L`);
export const correctionText = (c: Pick<Correction, 'kind' | 'oldValue' | 'newValue'>) =>
  c.kind === 'credit_add' ? `${showValue(c.kind, c.newValue)} on credit` : c.kind === 'credit_cancel' ? `${showValue(c.kind, c.oldValue)} no longer on credit` : c.kind === 'delivery_cancel' ? `${showValue(c.kind, c.oldValue)} comes off the stock` : `${showValue(c.kind, c.oldValue)} to ${showValue(c.kind, c.newValue)}`;

const LIST = `select c.id, c.kind, c.subject_id as "subjectId", d.day::text as day, c.old_value::float8 as "oldValue", c.new_value::float8 as "newValue", c.reason, c.status, u.name as "askedBy", c.asked_at as "askedAt"
  from correction_request c join app_user u on u.id = c.asked_by left join stock_day d on d.id = c.stock_day_id`;

export async function waitingCorrections(ctx: Ctx): Promise<Correction[]> {
  need(ctx, 'askCorrection');
  const result: Correction[] = [];
  for (const c of await ctx.sql.query<Correction>(`${LIST} where c.status = 'waiting' order by c.id`)) {
    result.push({ ...c, what: (await findSubject(ctx.sql, c.kind, c.subjectId))?.what ?? 'This record has changed since' });
  }
  return result;
}

/** C6: works out every closed day again from the one that changed. Without dips, each day opens from the one before, so all later days follow. */
async function recalculate(ctx: Ctx, from: string): Promise<string[]> {
  const changed: string[] = [];
  for (const day of await ctx.sql.query<Day>('select id, day::text as day, closed_at as "closedAt" from stock_day where closed_at is not null and day >= $1 order by day', [from])) {
    if (await saveResults(ctx, day)) changed.push(day.day);
  }
  return changed;
}

async function apply(ctx: Ctx, kind: CorrectionKind, subjectId: number, value: number, reason: string) {
  const s = (await findSubject(ctx.sql, kind, subjectId))!;
  if (kind === 'starting_figure') {
    const [{ tankId }] = await ctx.sql.query<{ tankId: number }>('select tank_id as "tankId" from tank_start where id = $1', [subjectId]);
    await replaceStartFigure(ctx, tankId, value, reason);
  } else if (kind === 'closing_reading') {
    await replaceReading(ctx, subjectId, value, reason);
  } else if (kind === 'handover_cash' || kind === 'handover_card') {
    await replaceMoney(ctx, subjectId, kind === 'handover_cash' ? { cash: value } : { card: value }, reason);
    return []; // The sales and the stock stay as they are
  } else if (kind === 'credit_litres' || kind === 'credit_cancel') {
    const slip = (await findSlip(ctx.sql, subjectId))!;
    needNoBill(slip);
    if (kind === 'credit_cancel') await cancelSlip(ctx, slip.id, reason); else await replaceSlip(ctx, slip, { litres: value }, reason);
    return [];
  } else if (kind === 'credit_add') {
    await decideLateSlip(ctx, subjectId, true);
    return [];
  } else if (kind === 'delivery_cancel') {
    await ctx.sql.query(`update delivery set status = 'cancelled', change_reason = $2 where id = $1`, [subjectId, reason]);
  } else {
    await replaceDelivery(ctx, (await findDelivery(ctx.sql, subjectId))!, kind === 'delivery_cost' ? { cost: value } : { litres: value }, reason);
  }
  const days = await recalculate(ctx, s.from);
  await updateAlerts(ctx, true);
  return days;
}

/** C3, C4 and P7: the manager asks and the owner approves. An owner's own correction counts at once, and so does the manager's for money and credit slips. */
export async function askCorrection(ctx: Ctx, input: { kind: CorrectionKind; subjectId: number; value?: unknown; reason: unknown }): Promise<{ waiting: boolean }> {
  need(ctx, 'askCorrection');
  const s = await findSubject(ctx.sql, input.kind, input.subjectId);
  if (!s) throw new RuleError('This record has already been changed. Load the page again.');
  if (input.kind === 'closing_reading' && !(await getSettings(ctx.sql)).closedMeterCorrections) throw new RuleError('A meter reading is final once the day is closed. The owner can change this on the Limits page.');
  if (!s.closed && input.kind !== 'starting_figure') throw new RuleError(`This day is still open, so correct it on the ${input.kind.startsWith('handover') || isCredit(input.kind) ? 'Sales and cash' : 'Closing'} page.`);
  if (isCredit(input.kind)) needNoBill((await findSlip(ctx.sql, input.subjectId))!);
  const value = takesOut(input.kind) ? 0 : parseNumber(input.value);
  if (value == null || (value === 0 && (input.kind === 'delivery_litres' || input.kind === 'delivery_cost' || input.kind === 'credit_litres'))) throw new RuleError('Enter the right figure.', { value: 'Enter the right figure.' });
  if (value === s.value) throw new RuleError('This is the figure already on record.', { value: 'This is the figure already on record.' });
  const reason = text(input.reason, 'reason', 'Write what went wrong.');
  if (await one(ctx.sql.query(`select 1 from correction_request where kind = $1 and subject_id = $2 and status = 'waiting'`, [input.kind, input.subjectId]))) throw new RuleError('A correction for this is already waiting for the owner.');
  // Nothing has been closed on a starting figure yet, so there is nothing for the owner to approve
  const waiting = !can(ctx.user.role, 'approve') && s.closed && !countsAtOnce(input.kind);
  const [{ id }] = await ctx.sql.query<{ id: number }>(
    `insert into correction_request (kind, subject_id, stock_day_id, old_value, new_value, reason, status, asked_by, asked_at, decided_by, decided_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
    [input.kind, input.subjectId, s.dayId, s.value, value, reason, waiting ? 'waiting' : 'approved', ctx.user.id, ctx.now, waiting ? null : ctx.user.id, waiting ? null : ctx.now]);
  const days = waiting ? null : await apply(ctx, input.kind, input.subjectId, value, reason);
  await audit(ctx, {
    action: waiting ? 'correction asked for' : 'correction made', subject: 'correction_request', id, old: s.value, new: value, reason, approvedBy: can(ctx.user.role, 'approve') && s.closed ? ctx.user.id : null,
    summary: `${s.what}: ${correctionText({ kind: input.kind, oldValue: s.value, newValue: value })}${days?.length ? `. Days worked out again: ${days.map(plainDay).join(', ')}` : ''}`,
  });
  return { waiting };
}

/** K4: a slip that was found after its day was closed. It counts at once, and the owner sees it. */
export async function enterLateSlip(ctx: Ctx, input: Record<string, unknown>): Promise<Slip> {
  need(ctx, 'askCorrection');
  const slip = await addLateSlip(ctx, input);
  await askCorrection(ctx, { kind: 'credit_add', subjectId: slip.id, value: slip.litres, reason: input.reason });
  return slip;
}

export type MadeAlone = { id: number; summary: string; reason: string; by: string; at: Date };
/** K4 and M9: what a manager corrected alone after the close, until the owner ticks it off */
export async function correctionsToSee(ctx: Ctx): Promise<MadeAlone[]> {
  need(ctx, 'approve');
  return ctx.sql.query<MadeAlone>(
    `select c.id, a.summary, c.reason, u.name as by, c.asked_at as at from correction_request c join app_user u on u.id = c.asked_by join audit_entry a on a.subject_type = 'correction_request' and a.subject_id = c.id and a.action = 'correction made'
     where c.status = 'approved' and c.decided_by = c.asked_by and u.role <> 'owner' and c.seen_at is null and (c.kind like 'credit\\_%' or c.kind like 'handover\\_%') order by c.id desc`);
}
export async function markCorrectionsSeen(ctx: Ctx, upTo: number) {
  need(ctx, 'approve');
  await ctx.sql.query('update correction_request set seen_at = $2, seen_by = $3 where id <= $1 and seen_at is null', [upTo, ctx.now, ctx.user.id]);
}

export async function decideCorrection(ctx: Ctx, id: number, approve: boolean) {
  need(ctx, 'approve');
  const c = await one(ctx.sql.query<Correction>(`${LIST} where c.id = $1 and c.status = 'waiting'`, [id]));
  if (!c) throw new RuleError('This correction has already been decided.');
  const s = await findSubject(ctx.sql, c.kind, c.subjectId);
  if (approve && (!s || s.value !== c.oldValue)) throw new RuleError('The record has changed since this was asked. Refuse it, and ask again if it is still wrong.');
  await ctx.sql.query('update correction_request set status = $2, decided_by = $3, decided_at = $4 where id = $1', [id, approve ? 'approved' : 'refused', ctx.user.id, ctx.now]);
  const days = approve ? await apply(ctx, c.kind, c.subjectId, c.newValue, c.reason) : null;
  if (!approve && c.kind === 'credit_add') await decideLateSlip(ctx, c.subjectId, false);
  await audit(ctx, {
    action: `correction ${approve ? 'approved' : 'refused'}`, subject: 'correction_request', id, old: c.oldValue, new: c.newValue, reason: c.reason, approvedBy: approve ? ctx.user.id : null,
    summary: `${s?.what ?? 'Record'}: ${correctionText(c)}, asked by ${c.askedBy}${days?.length ? `. Days worked out again: ${days.map(plainDay).join(', ')}` : ''}`,
  });
}

