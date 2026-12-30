import { PAY_METHODS, type PayMethod } from '@/domain/credit';
import { parseNumber } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { dayOf, isDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, type Ctx } from './context';

// Banks (E11)

export type Bank = { id: number; name: string; /** Used for nothing but the card machines */ cardsOnly: boolean; active: boolean };
/** The bank for daily business first */
export const listBanks = (sql: Sql) => sql.query<Bank>('select id, name, cards_only as "cardsOnly", active from bank_account order by active desc, cards_only, id');

async function bankDetails(ctx: Ctx, input: Record<string, unknown>, id = 0) {
  const name = String(input.name ?? '').trim();
  if (!name || name.length > 80) throw new RuleError('Enter the name of the bank.', { name: name ? 'Use 80 characters or fewer.' : 'Enter the name of the bank.' });
  if (/\d{6}/.test(name.replace(/[\s-]/g, ''))) throw new RuleError('Leave the account number out. Only the name is needed.', { name: 'Leave the account number out.' });
  if (await one(ctx.sql.query('select 1 from bank_account where lower(name) = lower($1) and id <> $2', [name, id]))) throw new RuleError('This bank is already in the list.', { name: 'This bank is already in the list.' });
  return { name, cardsOnly: input.cardsOnly === 'on' };
}

export async function addBank(ctx: Ctx, input: Record<string, unknown>): Promise<{ name: string }> {
  need(ctx, 'manageBank');
  const d = await bankDetails(ctx, input), [{ id }] = await ctx.sql.query<{ id: number }>('insert into bank_account (name, cards_only, added_by, added_at) values ($1, $2, $3, $4) returning id', [d.name, d.cardsOnly, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'bank added', subject: 'bank_account', id, new: d, summary: d.name });
  return d;
}

export async function changeBank(ctx: Ctx, id: number, input: Record<string, unknown>) {
  need(ctx, 'manageBank');
  const old = (await listBanks(ctx.sql)).find((b) => b.id === id);
  if (!old) throw new RuleError('This bank is not in the list.');
  const next = { ...(await bankDetails(ctx, input, id)), active: input.active === 'on' };
  await ctx.sql.query('update bank_account set name = $2, cards_only = $3, active = $4 where id = $1', [id, next.name, next.cardsOnly, next.active]);
  await audit(ctx, { action: 'bank changed', subject: 'bank_account', id, old: { name: old.name, cardsOnly: old.cardsOnly, active: old.active }, new: next, summary: next.name });
}

// What every entry about money has in common

export type Paid<M extends PayMethod = PayMethod> = { day: string; rupees: number; method: M; bankId: number | null; bank: string | null; reference: string | null };

/** Reads the amount, the day, the way of paying and the bank. What is missing or wrong goes into errors, and then the result must not be used. */
export async function readPaid<M extends PayMethod>(ctx: Ctx, input: Record<string, unknown>, methods: readonly M[], errors: Record<string, string>): Promise<Paid<M>> {
  const rupees = parseNumber(input.rupees), day = String(input.day ?? ''), method = (methods.length === 1 ? methods[0] : String(input.method ?? '')) as M, reference = String(input.reference ?? '').trim().slice(0, 60) || null;
  if (!rupees) errors.rupees = 'Enter the amount.';
  if (!isDay(day)) errors.day = 'Choose a date.'; else if (day > dayOf(ctx.now)) errors.day = 'This date is in the future.';
  if (!methods.includes(method)) errors.method = 'Choose how it was paid.'; else if (method === 'cheque' && !reference) errors.reference = 'Enter the cheque number.';
  const bank = method === 'cash' ? null : (await listBanks(ctx.sql)).find((b) => b.id === Number(input.bankId) && b.active) ?? null;
  if (methods.includes(method) && method !== 'cash' && !bank) errors.bankId = 'Choose the bank.';
  return { day, rupees: rupees ?? 0, method, bankId: bank?.id ?? null, bank: bank?.name ?? null, reference };
}

/** Cash, or: Cheque 004512, Sample Bank */
export const howPaid = (p: { method: PayMethod; bank: string | null; reference: string | null }) => [`${PAY_METHODS[p.method]}${p.reference ? ` ${p.reference}` : ''}`, ...(p.bank ? [p.bank] : [])].join(', ');

export const noteOf = (value: unknown, max = 200) => String(value ?? '').trim().slice(0, max) || null;

// Taking out an entry that is wrong (E6)

type Entered = { id: number; enteredAt: Date };
/** The manager can take out what was entered today, and the owner also what is older */
export const canTakeOut = (ctx: Ctx, e: Entered) => can(ctx.user.role, 'approve') || dayOf(e.enteredAt) === dayOf(ctx.now);

export async function takeOut(ctx: Ctx, table: 'expense' | 'cash_count' | 'cash_move' | 'card_receipt' | 'supplier_payment' | 'loan_move', e: (Entered & { rupees: number }) | null | undefined, why: unknown, what: { action: string; summary: string }) {
  const reason = String(why ?? '').trim().slice(0, 200);
  if (!e) throw new RuleError('This has already been taken out. Load the page again.');
  if (!canTakeOut(ctx, e)) throw new RuleError('This was entered on an earlier day. Only the owner can take it out.');
  if (!reason) throw new RuleError('Write what went wrong.', { reason: 'Write what went wrong.' });
  await ctx.sql.query(`update ${table} set cancelled_at = $2, cancelled_by = $3, cancel_reason = $4 where id = $1`, [e.id, ctx.now, ctx.user.id, reason]);
  await audit(ctx, { action: what.action, subject: table, id: e.id, old: e.rupees, reason, approvedBy: dayOf(e.enteredAt) === dayOf(ctx.now) ? null : ctx.user.id, summary: what.summary });
}
