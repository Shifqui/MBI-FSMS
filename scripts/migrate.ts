// Brings the database in DATABASE_URL up to date. Safe to run again.
import { migrate, openPostgres } from '@/server/db';

const url = process.env.DATABASE_URL;
if (!url) {
  console.log('DATABASE_URL is not set. The built-in database updates itself when the system starts.');
} else {
  const db = await openPostgres(url), done = await migrate(db);
  await db.close();
  console.log(done.length ? `Applied ${done.join(', ')}` : 'Already up to date.');
}
