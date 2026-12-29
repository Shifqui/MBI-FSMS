import 'server-only';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { can, type Action, type Role } from '@/domain/roles';
import { getDb } from '@/server/db';
import type { Ctx, User } from '@/server/context';
import { sessionUser } from '@/server/users';

const COOKIE = 'fsms_session';

export const HOME: Record<Role, string> = { operator: '/readings', manager: '/tanks', owner: '/overview' };

export const currentUser = cache(async (): Promise<User | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  return token ? sessionUser(await getDb(), token, new Date()) : null;
});

export async function setSession(token: string) {
  // Browsers drop a secure cookie on a plain http address, such as a station computer on the local network
  const secure = (await headers()).get('x-forwarded-proto')?.split(',')[0] === 'https';
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 14 * 86_400 });
}

export async function takeSession(): Promise<string | null> {
  const jar = await cookies(), token = jar.get(COOKIE)?.value ?? null;
  jar.delete(COOKIE);
  return token;
}

/** For pages: the signed-in person, if their role may see this page. Anyone else goes to their own start page. */
export async function pageCtx(action: Action): Promise<Ctx> {
  const user = await currentUser();
  if (!user) redirect('/login');
  if (!can(user.role, action)) redirect(HOME[user.role]);
  return { sql: await getDb(), user, now: new Date() };
}
