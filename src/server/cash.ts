import { bankDaysSince, CASH_KINDS, cashBook, leftOf, sumOf, type CashDay, type CashKind, type CashLine, type Left } from '@/domain/cash';
import { SUPPLIER } from '@/domain/defaults';
import { difference, money, parseNumber, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { addDays, dayOf, isDay, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { howPaid, noteOf, readPaid, takeOut } from './banks';
import { audit, need, one, RuleError, type Ctx } from './context';
import { getSettings, listHolidays } from './settings';
import { openDay } from './station';

/** How many days the page looks back */
export const LOOK_BACK = 31;

// Counting the cash (E8)

export type CashCount = { id: number; day: string; rupees: number; note: string | null; enteredBy: string; byOwner: boolean; enteredAt: Date; seen: boolean };
const COUNT = `select c.id, c.day::text as day, c.rupees::float8 as rupees, c.note, u.name as "enteredBy", u.role = 'owner' as "byOwner", c.entered_at as "enteredAt", c.seen_at is not null as seen from cash_count c join app_user u on u.id = c.entered_by where c.cancelled_at is null`;

/** E7: everything that moved cash after a day. The money of a shift counts once the manager has counted it. */
const cashLines = (sql: Sql, after: string) => sql.query<CashLine>(
  `select day::text as day, kind, sum(rupees)::float8 as rupees from (
     select d.day, 'shifts' as kind, m.cash as rupees from handover h join stock_day d on d.id = h.stock_day_id join lateral (select cash from handover_money where handover_id = h.id order by id desc limit 1) m on true where h.cancelled_at is null and h.confirmed_at is not null
     union all select paid_on, 'customers', rupees from customer_payment where method = 'cash' and pump_id is null and cancelled_at is null
     union all select day, case kind when 'borrowed' then 'loan_in' else 'loan_out' end, rupees from loan_move where method = 'cash' and cancelled_at is null
     union all select day, kind, rupees from cash_move where cancelled_at is null
     union all select day, 'expenses', rupees from expense where method = 'cash' and cancelled_at is null
     union all select p.paid_on, 'staff', l.net from salary_payment p join salary_line l on l.id = p.salary_line_id where p.method = 'cash' and p.cancelled_at is null
     union all select given_on, 'staff', rupees from salary_advance where method = 'cash' and status = 'approved' and cancelled_at is null) x
   where day > $1::date and rupees <> 0 group by day, kind order by day, kind`, [after]);

export type Cash = {
  /** E8: the day of the first count. The cash and the card money are followed from there on. */
  start: string; inHand: number;
  /** Day by day, the newest first, and only the days the page shows */
  book: CashDay[]; counts: (CashCount & { /** Null on the first one */ difference: number | null })[];
  /** E9: from which day, and how much of it is there for too long */
  late: { rupees: number; from: string } | null;
  /** Handed over by operators, and not counted yet */
  uncounted: number;
};

/** E7 to E9. Null until the cash is counted for the first time. */
export async function cashNow(ctx: Ctx): Promise<Cash | null> { need(ctx, 'manageBank'); return loadCash(ctx.sql, ctx.now); }
async function loadCash(sql: Sql, now: Date): Promise<Cash | null> {
  const counts = await sql.query<CashCount>(`${COUNT} order by c.day`), today = dayOf(now), shown = addDays(today, 1 - LOOK_BACK);
  if (!counts.length) return null;
  // A count settles everything before it, so older days are not needed
  const base = counts.filter((c) => c.day < shown).at(-1) ?? counts[0], recent = counts.filter((c) => c.day >= base.day), book = cashBook(recent, await cashLines(sql, base.day)), inHand = book.at(-1)!.end;
  const { cashBankDays, cashKeep } = await getSettings(sql), left = leftOf(book.slice(1).map((d) => ({ day: d.day, rupees: d.came })), inHand, base.day), old = left.filter((x) => addDays(x.day, cashBankDays) < today), rupees = sumOf(old);
  const [{ uncounted }] = await sql.query<{ uncounted: number }>('select coalesce(sum(m.cash), 0)::float8 as uncounted from handover h join lateral (select cash from handover_money where handover_id = h.id order by id desc limit 1) m on true where h.cancelled_at is null and h.confirmed_at is null');
  return {
    start: counts[0].day, inHand, uncounted, late: rupees > cashKeep ? { rupees, from: old[0].day } : null, book: book.filter((d) => d.day >= shown).reverse(),
    counts: recent.filter((c) => c.day >= shown || c === counts[0]).map((c) => ({ ...c, difference: book.find((d) => d.day === c.day)!.difference })).reverse(),
  };
}

/** The days whose cash can be counted: those that are closed, and the one before the first */
export async function countDays(sql: Sql): Promise<{ first: string; last: string } | null> {
  const [{ first }] = await sql.query<{ first: string | null }>('select min(day)::text as first from stock_day'), day = await openDay(sql);
  return first && day ? { first: addDays(first, -1), last: addDays(day.day, -1) } : null;
}

/** E8: how much cash there is at the end of a closed day. The first count is what the station starts with. */
export async function enterCount(ctx: Ctx, input: Record<string, unknown>): Promise<{ day: string; rupees: number; difference: number | null }> {
  need(ctx, 'manageBank');
  const days = await countDays(ctx.sql), rupees = parseNumber(input.rupees), day = String(input.day ?? ''), note = noteOf(input.note), errors: Record<string, string> = {}, { moneyLimit } = await getSettings(ctx.sql);
  if (!days) throw new RuleError('Start the station on the Setup page first.');
  if (rupees == null) errors.rupees = 'Enter the cash you counted.';
  if (!isDay(day)) errors.day = 'Choose a date.'; else if (day > days.last) errors.day = `The last closed day is ${plainDay(days.last)}.`; else if (day < days.first) errors.day = `The station starts after ${plainDay(days.first)}.`;
  else if (await one(ctx.sql.query('select 1 from cash_count where day = $1 and cancelled_at is null', [day]))) errors.day = 'This day is already counted. Take that count out first.';
  if (Object.keys(errors).length || rupees == null) throw new RuleError('Check the count.', errors);
  const seen = can(ctx.user.role, 'approve'), [{ id }] = await ctx.sql.query<{ id: number }>('insert into cash_count (day, rupees, note, entered_by, entered_at, seen_at, seen_by) values ($1, $2, $3, $4, $5, $6, $7) returning id', [day, rupees, note, ctx.user.id, ctx.now, seen ? ctx.now : null, seen ? ctx.user.id : null]);
  const before = (await ctx.sql.query<{ day: string }>('select day::text as day from cash_count where cancelled_at is null and day < $1 order by day desc limit 1', [day]))[0];
  const out = before ? await differenceOn(ctx.sql, before.day, day) : null;
  if (out != null && Math.abs(out) > moneyLimit && !note) throw new RuleError(`This is ${difference(out)}. Look for an expense or a deposit that is not entered yet, and count again. If the count is right, write down why.`, { note: 'Write down why.' });
  await audit(ctx, { action: 'cash counted', subject: 'cash_count', id, new: rupees, reason: note, summary: `${plainDay(day)}: ${money(rupees)}${out == null ? '' : `. ${difference(out)}`}` });
  return { day, rupees, difference: out };
}
async function differenceOn(sql: Sql, from: string, to: string): Promise<number | null> {
  const counts = await sql.query<{ day: string; rupees: number }>('select day::text as day, rupees::float8 as rupees from cash_count where cancelled_at is null and day in ($1, $2)', [from, to]);
  return cashBook(counts, (await cashLines(sql, from)).filter((l) => l.day <= to)).at(-1)!.difference;
}

/** E8 and B7: what the counts of a period were short or over, all together. The first count has nothing to be compared with. */
export async function countedOut(ctx: Ctx, from: string, to: string): Promise<number> {
  need(ctx, 'manageBank');
  const counts = await ctx.sql.query<{ day: string; rupees: number }>('select day::text as day, rupees::float8 as rupees from cash_count where cancelled_at is null and day <= $1 order by day', [to]), base = counts.filter((c) => c.day < from).at(-1) ?? counts[0];
  if (!base) return 0;
  const book = cashBook(counts.filter((c) => c.day >= base.day), (await cashLines(ctx.sql, base.day)).filter((l) => l.day <= to));
  return round2(book.reduce((a, d) => a + (d.day >= from ? d.difference ?? 0 : 0), 0));
}

export async function cancelCount(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'manageBank');
  const c = await one(ctx.sql.query<CashCount>(`${COUNT} and c.id = $1`, [id]));
  await takeOut(ctx, 'cash_count', c, why, { action: 'cash count taken out', summary: c ? `${plainDay(c.day)}: ${money(c.rupees)}` : '' });
}

/** E8: counts of the manager that were out by a rupee or more, until the owner ticks them off */
export async function countsToSee(ctx: Ctx, cash: Cash | null) { need(ctx, 'approve'); return (cash?.counts ?? []).filter((c) => !c.seen && !c.byOwner && c.difference != null && Math.abs(c.difference) >= 1); }
export async function markCountsSeen(ctx: Ctx, upTo: number) {
  need(ctx, 'approve');
  if (Number.isInteger(upTo)) await ctx.sql.query('update cash_count set seen_at = $2, seen_by = $3 where id <= $1 and seen_at is null', [upTo, ctx.now, ctx.user.id]);
}

// Cash to the bank, and other cash in or out (E7, E9)

export type MoveKind = 'deposit' | 'withdrawal' | 'owner_out' | 'owner_in';
export const WAYS = { machine: 'Cash deposit machine', counter: 'At the counter' } as const;
export type CashMove = { id: number; kind: MoveKind; day: string; rupees: number; bank: string | null; way: keyof typeof WAYS | null; reference: string | null; note: string | null; enteredBy: string; enteredAt: Date };
const MOVE = `select m.id, m.kind, m.day::text as day, m.rupees::float8 as rupees, b.name as bank, m.way, m.reference, m.note, u.name as "enteredBy", m.entered_at as "enteredAt" from cash_move m join app_user u on u.id = m.entered_by left join bank_account b on b.id = m.bank_id where m.cancelled_at is null`;
export async function cashMoves(ctx: Ctx): Promise<CashMove[]> { need(ctx, 'manageBank'); return ctx.sql.query<CashMove>(`${MOVE} and m.day > $1 order by m.day desc, m.id desc`, [addDays(dayOf(ctx.now), -LOOK_BACK)]); }

const moveText = (m: Pick<CashMove, 'day' | 'kind' | 'rupees' | 'bank'>) => `${plainDay(m.day)}, ${CASH_KINDS[m.kind as CashKind].toLowerCase()}${m.bank ? `, ${m.bank}` : ''}: ${money(m.rupees)}`;

/** Gives the cash that is left in hand after it, or null when it was never counted */
export async function enterMove(ctx: Ctx, input: Record<string, unknown>): Promise<{ kind: MoveKind; rupees: number; inHand: number | null }> {
  need(ctx, 'manageBank');
  const errors: Record<string, string> = {}, kind = String(input.kind ?? '') as MoveKind, atBank = kind === 'deposit' || kind === 'withdrawal', p = await readPaid(ctx, input, [atBank ? 'bank' : 'cash'] as const, errors), way = kind === 'deposit' ? (String(input.way ?? '') as CashMove['way']) : null, note = noteOf(input.note);
  if (!['deposit', 'withdrawal', 'owner_out', 'owner_in'].includes(kind)) errors.kind = 'Choose what happened.';
  if (kind === 'deposit' && !Object.hasOwn(WAYS, way ?? '')) errors.way = 'Choose how it was paid in.';
  if (kind === 'deposit' && !p.reference) errors.reference = 'Enter the number on the slip or the receipt.';
  if (Object.keys(errors).length) throw new RuleError('Some details are missing or wrong.', errors);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into cash_move (kind, day, rupees, bank_id, way, reference, note, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id', [kind, p.day, p.rupees, p.bankId, way, p.reference, note, ctx.user.id, ctx.now]);
  await audit(ctx, { action: kind === 'deposit' ? 'cash taken to the bank' : 'cash moved', subject: 'cash_move', id, new: p.rupees, reason: note, summary: `${moveText({ ...p, kind })}${p.reference ? `, ${p.reference}` : ''}` });
  return { kind, rupees: p.rupees, inHand: (await loadCash(ctx.sql, ctx.now))?.inHand ?? null };
}
export async function cancelMove(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'manageBank');
  const m = await one(ctx.sql.query<CashMove>(`${MOVE} and m.id = $1`, [id]));
  await takeOut(ctx, 'cash_move', m, why, { action: m?.kind === 'deposit' ? 'bank deposit taken out' : 'cash movement taken out', summary: m ? moveText(m) : '' });
}

// Card money (E10)

export type CardReceipt = { id: number; day: string; rupees: number; charge: number; bank: string; enteredBy: string; enteredAt: Date };
const RECEIPT = `select r.id, r.day::text as day, r.rupees::float8 as rupees, r.charge::float8 as charge, b.name as bank, u.name as "enteredBy", r.entered_at as "enteredAt" from card_receipt r join bank_account b on b.id = r.bank_id join app_user u on u.id = r.entered_by where r.cancelled_at is null`;
export type Cards = { /** Below zero: more came in than the card totals say */ waiting: number; days: (Left & { late: boolean })[]; late: number; receipts: CardReceipt[] };

/** E10: what the card machines took, less what reached the bank and what it kept. Null until the cash is counted for the first time. */
export async function cardsNow(ctx: Ctx): Promise<Cards | null> { need(ctx, 'manageBank'); return loadCards(ctx.sql, ctx.now); }
async function loadCards(sql: Sql, now: Date): Promise<Cards | null> {
  const [{ start }] = await sql.query<{ start: string | null }>('select min(day)::text as start from cash_count where cancelled_at is null');
  if (!start) return null;
  const taken = await sql.query<Left>(
    `select day::text as day, sum(rupees)::float8 as rupees from (
       select d.day, m.card as rupees from handover h join stock_day d on d.id = h.stock_day_id join lateral (select card from handover_money where handover_id = h.id order by id desc limit 1) m on true where h.cancelled_at is null and h.confirmed_at is not null
       union all select paid_on, rupees from customer_payment where method = 'card' and pump_id is null and cancelled_at is null) x where day > $1::date and rupees > 0 group by day order by day`, [start]);
  const receipts = await sql.query<CardReceipt>(`${RECEIPT} order by r.day desc, r.id desc`), today = dayOf(now), { cardDays } = await getSettings(sql), holidays = new Set((await listHolidays(sql, start)).map((h) => h.day));
  const waiting = round2(sumOf(taken) - sumOf(receipts) - receipts.reduce((a, r) => a + r.charge, 0)), days = leftOf(taken, waiting, start).map((d) => ({ ...d, late: bankDaysSince(d.day, today, holidays) > cardDays }));
  return { waiting, days, late: sumOf(days.filter((d) => d.late)), receipts: receipts.filter((r) => r.day > addDays(today, -LOOK_BACK)) };
}

export async function enterCardReceipt(ctx: Ctx, input: Record<string, unknown>): Promise<{ rupees: number; waiting: number }> {
  need(ctx, 'manageBank');
  const errors: Record<string, string> = {}, p = await readPaid(ctx, input, ['bank'] as const, errors), typed = String(input.charge ?? '').trim(), charge = typed ? parseNumber(typed) : 0, cards = await loadCards(ctx.sql, ctx.now);
  if (!cards) throw new RuleError('Count the cash first. The card money is followed from the same day on.');
  if (charge == null) errors.charge = 'Enter the rupees, or leave it empty.';
  if (Object.keys(errors).length || charge == null) throw new RuleError('Some details are missing or wrong.', errors);
  if (round2(p.rupees + charge) > cards.waiting) throw new RuleError(`Only ${money(Math.max(0, cards.waiting))} of card money is on its way. If the card total of a shift is wrong, correct it on the Sales and cash page first.`, { rupees: 'This is more than what is on its way.' });
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into card_receipt (day, bank_id, rupees, charge, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6) returning id', [p.day, p.bankId, p.rupees, charge, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'card money received', subject: 'card_receipt', id, new: { reached: p.rupees, charge }, summary: `${plainDay(p.day)}, ${p.bank}: ${money(p.rupees)}${charge ? `, and ${money(charge)} kept by the bank` : ''}` });
  return { rupees: p.rupees, waiting: round2(cards.waiting - p.rupees - charge) };
}
export async function cancelCardReceipt(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'manageBank');
  const r = await one(ctx.sql.query<CardReceipt>(`${RECEIPT} and r.id = $1`, [id]));
  await takeOut(ctx, 'card_receipt', r, why, { action: 'card money taken out', summary: r ? `${plainDay(r.day)}, ${r.bank}: ${money(r.rupees)}` : '' });
}

// Fuel paid ahead (E12)

export type SupplierPayment = { id: number; day: string; rupees: number; bank: string; reference: string | null; enteredBy: string; enteredAt: Date };
const FUEL_PAID = `select p.id, p.day::text as day, p.rupees::float8 as rupees, b.name as bank, p.reference, u.name as "enteredBy", p.entered_at as "enteredAt" from supplier_payment p join bank_account b on b.id = p.bank_id join app_user u on u.id = p.entered_by where p.cancelled_at is null`;
export type FuelAccount = { payments: SupplierPayment[]; paid: number; came: number; /** Below zero: fuel came that no payment is entered for */ ahead: number; from: string } | null;

/** E12: what was paid from the first payment on record, less the fuel that came since. Null before the first payment. */
export async function fuelAccount(ctx: Ctx): Promise<FuelAccount> {
  need(ctx, 'manageBank');
  const payments = await ctx.sql.query<SupplierPayment>(`${FUEL_PAID} order by p.day desc, p.id desc`), from = payments.at(-1)?.day;
  if (!from) return null;
  const [{ came }] = await ctx.sql.query<{ came: number }>(`select coalesce(sum(round(d.invoice_litres * d.cost_per_litre, 2)), 0)::float8 as came from delivery d join stock_day s on s.id = d.stock_day_id where d.status = 'confirmed' and d.replaced_by_id is null and s.day >= $1`, [from]), paid = sumOf(payments);
  return { payments: payments.filter((p) => p.day > addDays(dayOf(ctx.now), -LOOK_BACK)), paid, came, ahead: round2(paid - came), from };
}
export async function paySupplier(ctx: Ctx, input: Record<string, unknown>): Promise<{ rupees: number }> {
  need(ctx, 'manageBank');
  const errors: Record<string, string> = {}, p = await readPaid(ctx, input, ['bank'] as const, errors);
  if (Object.keys(errors).length) throw new RuleError('Some details are missing or wrong.', errors);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into supplier_payment (day, rupees, bank_id, reference, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6) returning id', [p.day, p.rupees, p.bankId, p.reference, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'fuel paid for', subject: 'supplier_payment', id, new: p.rupees, summary: `${plainDay(p.day)}, ${SUPPLIER}: ${money(p.rupees)}, ${howPaid(p)}` });
  return p;
}
export async function cancelSupplierPayment(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'manageBank');
  const p = await one(ctx.sql.query<SupplierPayment>(`${FUEL_PAID} and p.id = $1`, [id]));
  await takeOut(ctx, 'supplier_payment', p, why, { action: 'fuel payment taken out', summary: p ? `${plainDay(p.day)}, ${SUPPLIER}: ${money(p.rupees)}` : '' });
}

/** For the number in the menu: cash and card money that should be at the bank by now */
export const countBankWarnings = async (sql: Sql, now: Date) => Number(!!(await loadCash(sql, now))?.late) + Number(!!(await loadCards(sql, now))?.late);
