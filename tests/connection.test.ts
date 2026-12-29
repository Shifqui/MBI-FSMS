import { expect, test } from 'vitest';
import { openPostgres } from '@/server/db';

// The built-in database has no connections to lose
const url = process.env.TEST_DATABASE_URL;

test.runIf(url)('a connection the server drops while idle is replaced, without an error', async () => {
  const db = await openPostgres(url!), other = await openPostgres(url!);
  const pid = async () => (await db.query<{ pid: number }>('select pg_backend_pid() as pid'))[0].pid;
  const first = await pid();
  await other.query('select pg_terminate_backend($1)', [first]);
  await new Promise((done) => setTimeout(done, 200));
  expect(await pid()).not.toBe(first);
  await Promise.all([db.close(), other.close()]);
});
