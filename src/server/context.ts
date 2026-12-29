import type { Db, Sql } from './db';
import { can, type Action, type Role } from '@/domain/roles';

export type User = { id: number; name: string; username: string; role: Role };

/** Who is doing what, and when. Every rule takes the time from here, so tests and sample data can set it. */
export type Ctx = { sql: Sql; user: User; now: Date };

/** A rule said no. The message is shown to the person; fields point at the inputs to fix. */
export class RuleError extends Error {
  constructor(message: string, readonly fields: Record<string, string> = {}) {
    super(message);
    this.name = 'RuleError';
  }
}

export function need(ctx: Ctx, action: Action) {
  if (!can(ctx.user.role, action)) throw new RuleError('Your account can’t do this.');
}

/** Changes run one at a time for the station, so two people can’t close a day or confirm a delivery at the same moment. */
export function change<T>(db: Db, user: User, now: Date, run: (ctx: Ctx) => Promise<T>): Promise<T> {
  return db.transaction(async (sql) => {
    await sql.query('select id from station where id = 1 for update');
    return run({ sql, user, now });
  });
}

export async function one<T>(rows: Promise<T[]>): Promise<T | null> {
  return (await rows)[0] ?? null;
}

export async function audit(ctx: Ctx, entry: {
  action: string; summary: string; subject: string; id?: number | null; old?: unknown; new?: unknown; reason?: string | null; approvedBy?: number | null;
}) {
  const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
  await ctx.sql.query(
    `insert into audit_entry (at, user_id, action, summary, subject_type, subject_id, old_value, new_value, reason, approved_by)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)`,
    [ctx.now, ctx.user.id, entry.action, entry.summary, entry.subject, entry.id ?? null, json(entry.old), json(entry.new), entry.reason ?? null, entry.approvedBy ?? null],
  );
}

export function text(value: unknown, field: string, message: string, max = 200): string {
  const clean = String(value ?? '').trim();
  if (!clean) throw new RuleError(message, { [field]: message });
  if (clean.length > max) throw new RuleError('This is too long.', { [field]: `Use ${max} characters or fewer.` });
  return clean;
}
