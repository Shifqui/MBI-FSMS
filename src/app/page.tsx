import { redirect } from 'next/navigation';
import { getDb } from '@/server/db';
import { hasStation } from '@/server/users';
import { currentUser, HOME } from './session';

export default async function Start() {
  const user = await currentUser();
  if (user) redirect(HOME[user.role]);
  redirect((await hasStation(await getDb())) ? '/login' : '/welcome');
}
