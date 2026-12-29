import { beforeEach, expect, it } from 'vitest';
import { addUser, createFirstOwner, listUsers, resetPassword, sessionUser, setUserActive, signIn, signOut } from '@/server/users';
import { newStation, refused, type World } from './helpers';

let w: World;
beforeEach(async () => { w = await newStation(); });

it('signs people in and out with their own account', async () => {
  const token = await signIn(w.db, ' Manager ', 'manager-password', w.now);
  expect(await sessionUser(w.db, token, w.now)).toMatchObject({ name: 'Test Manager', role: 'manager' });
  expect(await sessionUser(w.db, token, new Date(w.now.getTime() + 15 * 86_400_000))).toBeNull();
  await signOut(w.db, token);
  expect(await sessionUser(w.db, token, w.now)).toBeNull();
});

it('locks an account for 5 minutes after 5 wrong passwords', async () => {
  for (let i = 0; i < 5; i++) expect((await refused(signIn(w.db, 'manager', 'wrong', w.now))).message).toContain('wrong');
  expect((await refused(signIn(w.db, 'manager', 'manager-password', w.now))).message).toContain('Too many');
  expect((await refused(signIn(w.db, 'nobody', 'wrong', w.now))).message).toBe('The username or password is wrong.');
  await signIn(w.db, 'manager', 'manager-password', new Date(w.now.getTime() + 5 * 60_000 + 1));
});

it('lets only the owner manage people, and always keeps one owner (P11)', async () => {
  await refused(w.as(w.manager, (c) => addUser(c, { name: 'A', username: 'aaa', password: 'long-enough', role: 'owner' })));
  await refused(w.as(w.manager, (c) => listUsers(c)));
  await refused(w.as(w.owner, (c) => addUser(c, { name: 'A', username: 'manager', password: 'long-enough', role: 'operator' })));
  await refused(w.as(w.owner, (c) => setUserActive(c, w.owner.id, false)));
  const token = await signIn(w.db, 'manager', 'manager-password', w.now);
  await w.as(w.owner, (c) => setUserActive(c, w.manager.id, false));
  expect(await sessionUser(w.db, token, w.now)).toBeNull();
  await refused(signIn(w.db, 'manager', 'manager-password', w.now));
});

it('ends old sessions when a password is changed', async () => {
  const token = await signIn(w.db, 'operator', 'operator-password', w.now);
  await w.as(w.owner, (c) => resetPassword(c, w.operator.id, 'a-new-password'));
  expect(await sessionUser(w.db, token, w.now)).toBeNull();
  await signIn(w.db, 'operator', 'a-new-password', w.now);
});

it('creates only one first owner', async () => {
  await refused(createFirstOwner(w.db, { name: 'B', username: 'second', password: 'long-enough' }, w.now));
});
