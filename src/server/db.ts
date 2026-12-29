import path from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import type { PGlite } from '@electric-sql/pglite';

export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Sql {
  transaction<T>(run: (tx: Sql) => Promise<T>): Promise<T>;
  script(text: string): Promise<void>;
  close(): Promise<void>;
}

/** A Postgres server, for real use */
export async function openPostgres(url: string): Promise<Db> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  // The server may drop a connection nobody is using, for example when an online database goes to sleep. The pool opens a new one.
  pool.on('error', (error) => console.warn('A database connection was dropped while idle:', error.message));
  return {
    query: async <T>(text: string, params?: unknown[]) => (await pool.query(text, params)).rows as T[],
    script: async (text) => { await pool.query(text); },
    close: () => pool.end(),
    transaction: async (run) => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await run({ query: async <T>(text: string, params?: unknown[]) => (await client.query(text, params)).rows as T[] });
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

/** Postgres inside this process, for trying the system out and for tests. No folder means in memory. */
export async function openEmbedded(folder?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite: PGlite = await PGlite.create(folder);
  return {
    query: async <T>(text: string, params?: unknown[]) => (await lite.query<T>(text, params)).rows,
    script: async (text) => { await lite.exec(text); },
    close: () => lite.close(),
    transaction: (run) => lite.transaction((tx) => run({ query: async <T>(text: string, params?: unknown[]) => (await tx.query<T>(text, params)).rows })) as never,
  };
}

/** Runs the files in db/migrations that this database has not had yet, each in one go */
export async function migrate(db: Db): Promise<string[]> {
  const folder = path.join(process.cwd(), 'db', 'migrations');
  await db.script('create table if not exists schema_migration (name text primary key, applied_at timestamptz not null default now())');
  const done = new Set((await db.query<{ name: string }>('select name from schema_migration')).map((r) => r.name));
  const applied: string[] = [];
  for (const name of (await readdir(/* turbopackIgnore: true */ folder)).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    const text = await readFile(/* turbopackIgnore: true */ path.join(folder, name), 'utf8');
    await db.script(`begin;\n${text}\ninsert into schema_migration (name) values ('${name}');\ncommit;`);
    applied.push(name);
  }
  return applied;
}

export async function openFromEnv(): Promise<Db> {
  if (process.env.DATABASE_URL) return openPostgres(process.env.DATABASE_URL);
  if (process.env.NODE_ENV === 'production' && !process.env.DATA_DIR) {
    throw new Error('Set DATABASE_URL to a Postgres database. Without one, records would be lost when the server moves.');
  }
  const db = await openEmbedded(path.resolve(/* turbopackIgnore: true */ process.env.DATA_DIR ?? '.data'));
  await migrate(db);
  return db;
}

// One connection for the whole process, also when the dev server reloads this file
const shared = globalThis as unknown as { fsmsDb?: Promise<Db> };
export function getDb(): Promise<Db> {
  shared.fsmsDb ??= openFromEnv().catch((error) => { shared.fsmsDb = undefined; throw error; });
  return shared.fsmsDb;
}
