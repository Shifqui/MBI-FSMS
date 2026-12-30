import { sumOf } from '@/domain/cash';
import { payOff } from '@/domain/credit';
import { money, parseNumber, round2 } from '@/domain/numbers';
import { dayOf, isDay, plainDay } from '@/domain/time';
import type { Sql } from './db';
import { howPaid, noteOf, readPaid, takeOut } from './banks';
import { audit, need, one, RuleError, type Ctx } from './context';

export type LoanMove = {
  id: number; lenderId: number; kind: 'borrowed' | 'repaid'; day: string; rupees: number; method: 'cash' | 'cheque' | 'bank'; bank: string | null; reference: string | null; dueOn: string | null; note: string | null; enteredBy: string; enteredAt: Date;
};
export type Lender = {
  id: number; name: string; phone: string | null; oldBalance: number; /** Still to pay back */ owed: number; oldLeft: number;
  /** The oldest first. left: still to pay back of a loan. late: past the day it was to be paid back. */
  moves: (LoanMove & { left: number; late: boolean; /** Owed after it */ balance: number })[]; late: number; /** The next day on which something is to be paid back */ nextDue: string | null;
};
/** E13: the name of the account in the station's books */
export const loanAccount = (name: string) => `Loan Payable – ${name}`;

const MOVE = `select m.id, m.lender_id as "lenderId", m.kind, m.day::text as day, m.rupees::float8 as rupees, m.method, b.name as bank, m.reference, m.due_on::text as "dueOn", m.note, u.name as "enteredBy", m.entered_at as "enteredAt"
  from loan_move m join app_user u on u.id = m.entered_by left join bank_account b on b.id = m.bank_id where m.cancelled_at is null`;

/** E13: what is paid back comes off the oldest loan first */
async function load(sql: Sql, now: Date, id: number | null = null): Promise<Lender[]> {
  const today = dayOf(now), lenders = await sql.query<Pick<Lender, 'id' | 'name' | 'phone' | 'oldBalance'>>('select id, name, phone, old_balance::float8 as "oldBalance" from lender where $1::int is null or id = $1 order by lower(name)', [id]);
  const all = await sql.query<LoanMove>(`${MOVE} and ($1::int is null or m.lender_id = $1) order by m.day, m.kind, m.id`, [id]);
  return lenders.map((l) => {
    const mine = all.filter((m) => m.lenderId === l.id), loans = mine.filter((m) => m.kind === 'borrowed'), { left } = payOff([{ key: 'old', rupees: l.oldBalance }, ...loans.map((m) => ({ key: `${m.id}`, rupees: m.rupees }))], mine.filter((m) => m.kind === 'repaid').map((m) => ({ rupees: m.rupees, key: null })));
    let balance = l.oldBalance;
    const moves = mine.map((m) => {
      const rest = m.kind === 'borrowed' ? left[loans.indexOf(m) + 1] : 0;
      balance = round2(balance + (m.kind === 'borrowed' ? m.rupees : -m.rupees));
      return { ...m, left: rest, late: rest > 0 && m.dueOn != null && m.dueOn < today, balance };
    });
    return { ...l, owed: balance, oldLeft: left[0], moves, late: round2(moves.filter((m) => m.late).reduce((a, m) => a + m.left, 0)), nextDue: moves.filter((m) => m.left > 0 && m.dueOn).map((m) => m.dueOn!).sort()[0] ?? null };
  });
}
export async function listLenders(ctx: Ctx): Promise<Lender[]> { need(ctx, 'manageLoans'); return load(ctx.sql, ctx.now); }
export async function findLender(ctx: Ctx, id: number): Promise<Lender | null> { need(ctx, 'manageLoans'); return (await load(ctx.sql, ctx.now, id))[0] ?? null; }

async function lenderDetails(ctx: Ctx, input: Record<string, unknown>, id = 0) {
  const errors: Record<string, string> = {}, name = String(input.name ?? '').trim(), typed = String(input.oldBalance ?? '').trim(), oldBalance = typed ? parseNumber(typed) : 0;
  if (!name || name.length > 80) errors.name = name ? 'Use 80 characters or fewer.' : 'Enter the name.';
  else if (await one(ctx.sql.query('select 1 from lender where lower(name) = lower($1) and id <> $2', [name, id]))) errors.name = 'This name is already in the list.';
  if (oldBalance == null) errors.oldBalance = 'Enter the rupees, or leave it empty.';
  if (Object.keys(errors).length || oldBalance == null) throw new RuleError('Check the details.', errors);
  return { name, phone: noteOf(input.phone, 40), oldBalance };
}
export async function addLender(ctx: Ctx, input: Record<string, unknown>): Promise<{ id: number; name: string }> {
  need(ctx, 'manageLoans');
  const d = await lenderDetails(ctx, input), [{ id }] = await ctx.sql.query<{ id: number }>('insert into lender (name, phone, old_balance, added_by, added_at) values ($1, $2, $3, $4, $5) returning id', [d.name, d.phone, d.oldBalance, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'lender added', subject: 'lender', id, new: d, summary: loanAccount(d.name) });
  return { id, name: d.name };
}
/** What was owed before the system can only be changed by the owner, as with credit customers (K10) */
export async function changeLender(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'manageLoans');
  const old = await findLender(ctx, id);
  if (!old) throw new RuleError('This lender is not in the list.');
  const next = await lenderDetails(ctx, { oldBalance: String(old.oldBalance), ...input }, id);
  if (next.oldBalance !== old.oldBalance) {
    need(ctx, 'approve');
    if (round2(old.owed - old.oldBalance + next.oldBalance) < 0) throw new RuleError('More than this is already paid back.', { oldBalance: 'More than this is already paid back.' });
  }
  await ctx.sql.query('update lender set name = $2, phone = $3, old_balance = $4 where id = $1', [id, next.name, next.phone, next.oldBalance]);
  await audit(ctx, { action: 'lender changed', subject: 'lender', id, old: { name: old.name, phone: old.phone, oldBalance: old.oldBalance }, new: next, summary: loanAccount(next.name) });
}

const what = { borrowed: 'borrowed', repaid: 'paid back' };
const moveText = (name: string, m: Pick<LoanMove, 'kind' | 'day' | 'rupees'>) => `${loanAccount(name)}, ${plainDay(m.day)}: ${money(m.rupees)} ${what[m.kind]}`;

/** E13 */
export async function enterLoanMove(ctx: Ctx, lenderId: number, input: Record<string, unknown>): Promise<{ name: string; rupees: number; owed: number }> {
  need(ctx, 'manageLoans');
  const l = await findLender(ctx, lenderId), errors: Record<string, string> = {}, kind = String(input.kind ?? '') as LoanMove['kind'], p = await readPaid(ctx, input, ['cash', 'cheque', 'bank'] as const, errors), dueOn = kind === 'borrowed' ? String(input.dueOn ?? '') || null : null, note = noteOf(input.note);
  if (!l) throw new RuleError('This lender is not in the list.');
  if (!Object.hasOwn(what, kind)) errors.kind = 'Choose what happened.';
  if (dueOn && !isDay(dueOn)) errors.dueOn = 'Choose a date.'; else if (dueOn && dueOn < p.day) errors.dueOn = 'This is before the money came.';
  if (kind === 'repaid' && p.rupees > l.owed) errors.rupees = l.owed ? `Only ${money(l.owed)} is owed.` : 'Nothing is owed.';
  if (Object.keys(errors).length) throw new RuleError('Some details are missing or wrong.', errors);
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into loan_move (lender_id, kind, day, rupees, method, bank_id, reference, due_on, note, entered_by, entered_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id', [lenderId, kind, p.day, p.rupees, p.method, p.bankId, p.reference, dueOn, note, ctx.user.id, ctx.now]);
  await audit(ctx, { action: kind === 'borrowed' ? 'money borrowed' : 'loan paid back', subject: 'loan_move', id, new: p.rupees, reason: note, summary: `${moveText(l.name, { ...p, kind })}, ${howPaid(p)}${dueOn ? `, to pay back by ${plainDay(dueOn)}` : ''}` });
  return { name: l.name, rupees: p.rupees, owed: round2(l.owed + (kind === 'borrowed' ? p.rupees : -p.rupees)) };
}
export async function cancelLoanMove(ctx: Ctx, id: number, why: unknown) {
  need(ctx, 'manageLoans');
  const m = await one(ctx.sql.query<LoanMove>(`${MOVE} and m.id = $1`, [id])), l = m && (await findLender(ctx, m.lenderId));
  if (m && l && m.kind === 'borrowed' && l.owed < m.rupees) throw new RuleError('A part of this loan is already paid back. Take that payment out first.');
  await takeOut(ctx, 'loan_move', m, why, { action: 'loan entry taken out', summary: m && l ? moveText(l.name, m) : '' });
}
export const owedToLenders = (list: Lender[]) => sumOf(list.map((l) => ({ rupees: l.owed })));
