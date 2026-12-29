import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { ROLES, ROLE_NAMES, type Role } from '@/domain/roles';
import type { Db, Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx, type User } from './context';
import { seedStation } from './station';

const SESSION_DAYS = 14, TRIES = 5, LOCK_MINUTES = 5;

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((ok, fail) => scrypt(password.normalize('NFKC'), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, key) => (e ? fail(e) : ok(key))));

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await derive(password, salt)).toString('base64')}`;
}

async function passwordMatches(password: string, stored: string) {
  const [, salt, key] = stored.split('$');
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64')), Buffer.from(key, 'base64'));
}
// Checked when the username does not exist, so that a wrong username takes as long as a wrong password
const NOBODY = `scrypt$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`;

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

function newPassword(value: unknown): string {
  const password = String(value ?? '');
  if (password.length < 8) throw new RuleError('Use at least 8 characters.', { password: 'Use at least 8 characters.' });
  if (password.length > 200) throw new RuleError('This password is too long.', { password: 'Use 200 characters or fewer.' });
  return password;
}

function cleanUsername(value: unknown): string {
  const username = String(value ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    const message = 'Use 3 to 40 letters, numbers, dots or dashes, with no spaces.';
    throw new RuleError(message, { username: message });
  }
  return username;
}

async function insertUser(sql: Sql, input: Record<string, unknown>, role: Role): Promise<User> {
  const name = text(input.name, 'name', 'Enter a name.', 80), username = cleanUsername(input.username), password = newPassword(input.password);
  if (await one(sql.query('select 1 from app_user where username = $1', [username]))) throw new RuleError('This username is taken.', { username: 'This username is taken.' });
  const [{ id }] = await sql.query<{ id: number }>('insert into app_user (name, username, role, password_hash) values ($1, $2, $3, $4) returning id', [name, username, role, await hashPassword(password)]);
  return { id, name, username, role };
}

export const hasStation = async (sql: Sql) => !!(await one(sql.query('select 1 from station')));

/** The first person to open a new system becomes the owner. The station’s fuels, tanks, pumps and limits are filled in from the rules. */
export function createFirstOwner(db: Db, input: Record<string, unknown>, now: Date): Promise<User> {
  return db.transaction(async (sql) => {
    await sql.query('lock table station in exclusive mode');
    if (await hasStation(sql)) throw new RuleError('This station already has an owner. Sign in instead.');
    const owner = await insertUser(sql, input, 'owner');
    await seedStation({ sql, user: owner, now });
    await audit({ sql, user: owner, now }, { action: 'user added', subject: 'app_user', id: owner.id, new: { name: owner.name, role: 'owner' }, summary: `${owner.name}, Owner` });
    return owner;
  });
}

export type UserRow = User & { active: boolean };
export async function listUsers(ctx: Ctx): Promise<UserRow[]> {
  need(ctx, 'manageUsers');
  return ctx.sql.query<UserRow>('select id, name, username, role, active from app_user order by active desc, name');
}

export async function addUser(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, 'manageUsers');
  if (!ROLES.includes(input.role as Role)) throw new RuleError('Choose a role.', { role: 'Choose a role.' });
  const user = await insertUser(ctx.sql, input, input.role as Role);
  await audit(ctx, { action: 'user added', subject: 'app_user', id: user.id, new: { name: user.name, role: user.role }, summary: `${user.name}, ${ROLE_NAMES[user.role]}` });
  return user;
}

const findUser = async (ctx: Ctx, id: number) => {
  const user = await one(ctx.sql.query<UserRow>('select id, name, username, role, active from app_user where id = $1', [id]));
  if (!user) throw new RuleError('This person is not in the list.');
  return user;
};

export async function setUserActive(ctx: Ctx, id: number, active: boolean) {
  need(ctx, 'manageUsers');
  const user = await findUser(ctx, id);
  if (user.active === active) return;
  if (!active && user.role === 'owner' && !(await one(ctx.sql.query(`select 1 from app_user where role = 'owner' and active and id <> $1`, [id])))) {
    throw new RuleError('The station needs at least one owner who can sign in.');
  }
  await ctx.sql.query('update app_user set active = $2 where id = $1', [id, active]);
  if (!active) await ctx.sql.query('delete from user_session where user_id = $1', [id]);
  await audit(ctx, { action: active ? 'user switched on' : 'user switched off', subject: 'app_user', id, old: { active: !active }, new: { active }, summary: `${user.name}, ${ROLE_NAMES[user.role]}` });
}

export async function resetPassword(ctx: Ctx, id: number, password: unknown) {
  need(ctx, 'manageUsers');
  const user = await findUser(ctx, id);
  await ctx.sql.query('update app_user set password_hash = $2, failed_logins = 0, locked_until = null where id = $1', [id, await hashPassword(newPassword(password))]);
  await ctx.sql.query('delete from user_session where user_id = $1', [id]);
  await audit(ctx, { action: 'password changed', subject: 'app_user', id, summary: user.name });
}

/** Returns a session token for the cookie. Only its hash is stored. */
export async function signIn(db: Db, usernameText: unknown, password: unknown, now: Date): Promise<string> {
  const username = String(usernameText ?? '').trim().toLowerCase();
  const user = await one(db.query<{ id: number; passwordHash: string; lockedUntil: Date | null }>(
    'select id, password_hash as "passwordHash", locked_until as "lockedUntil" from app_user where username = $1 and active', [username],
  ));
  if (user?.lockedUntil && user.lockedUntil > now) throw new RuleError('Too many wrong passwords. Wait 5 minutes and try again.');
  if (!(await passwordMatches(String(password ?? '').slice(0, 200), user?.passwordHash ?? NOBODY)) || !user) {
    if (user) {
      await db.query(
        `update app_user set failed_logins = case when failed_logins + 1 >= $2 then 0 else failed_logins + 1 end,
           locked_until = case when failed_logins + 1 >= $2 then $3::timestamptz else locked_until end where id = $1`,
        [user.id, TRIES, new Date(now.getTime() + LOCK_MINUTES * 60_000)],
      );
    }
    throw new RuleError('The username or password is wrong.');
  }
  const token = randomBytes(32).toString('base64url');
  await db.query('update app_user set failed_logins = 0, locked_until = null where id = $1', [user.id]);
  await db.query('delete from user_session where expires_at < $1', [now]);
  await db.query('insert into user_session (token_hash, user_id, expires_at) values ($1, $2, $3)', [tokenHash(token), user.id, new Date(now.getTime() + SESSION_DAYS * 86_400_000)]);
  return token;
}

export const signOut = (sql: Sql, token: string) => sql.query('delete from user_session where token_hash = $1', [tokenHash(token)]);

export const sessionUser = (sql: Sql, token: string, now: Date) =>
  one(sql.query<User>(
    'select u.id, u.name, u.username, u.role from user_session s join app_user u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > $2 and u.active',
    [tokenHash(token), now],
  ));
