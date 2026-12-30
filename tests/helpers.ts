import { migrate, openEmbedded, openPostgres, type Db } from '@/server/db';
import { change, RuleError, type Ctx, type User } from '@/server/context';
import { addUser, createFirstOwner } from '@/server/users';
import { startStation } from '@/server/station';
import { at } from '@/domain/time';
import { saveClosing } from '@/server/readings';
import { closeDay } from '@/server/closing';
import { openDay } from '@/server/station';

export type World = {
  db: Db; owner: User; manager: User; operator: User; now: Date;
  as: <T>(user: User, run: (ctx: Ctx) => Promise<T>) => Promise<T>;
  /** Sets the clock: a day and a Sri Lankan time */
  clock: (day: string, time: string) => void;
};

/** One database for each test file, emptied before every test: Postgres inside the process, or the server in TEST_DATABASE_URL */
let shared: Promise<Db> | undefined;
async function emptyDb(): Promise<Db> {
  shared ??= process.env.TEST_DATABASE_URL ? openPostgres(process.env.TEST_DATABASE_URL) : openEmbedded();
  const db = await shared;
  await db.script('drop schema public cascade; create schema public;');
  return db;
}

export async function newStation(day = '2026-12-01', time = '09:00'): Promise<World> {
  const db = await emptyDb();
  await migrate(db);
  const w = { db, now: at(day, time) } as World;
  w.clock = (d, t) => { w.now = at(d, t); };
  w.as = (user, run) => change(db, user, w.now, run);
  w.owner = await createFirstOwner(db, { name: 'Test Owner', username: 'owner', password: 'owner-password' }, w.now);
  w.manager = await w.as(w.owner, (c) => addUser(c, { name: 'Test Manager', username: 'manager', password: 'manager-password', role: 'manager' }));
  w.operator = await w.as(w.owner, (c) => addUser(c, { name: 'Test Operator', username: 'operator', password: 'operator-password', role: 'operator' }));
  return w;
}

// The seeded station: nozzles 1 (Pump 1, petrol), 2 (Pump 1, diesel), 3 (Pump 2, petrol), 4 (Pump 3, diesel); tanks 1 (petrol) and 2 (diesel)
export const START = { 'nozzle-1': '1000', 'nozzle-2': '2000', 'nozzle-3': '3000', 'nozzle-4': '4000' };

/** Starting figures at the close of 30 November, so 1 December is the first stock day */
export const start = (w: World, petrol = '5000', diesel = '5000', asOf = '2026-11-30') =>
  w.as(w.manager, (c) => startStation(c, { asOf, values: { 'tank-1': petrol, 'tank-2': diesel, ...START } }));

/** For rules that have nothing to do with shifts: every pump is read once, at the close */
export const withoutShifts = (w: World) => w.db.query(`update pump_shift set off_from = '0001-01-01'`);

/** Closing readings for every pump. Only for a station without shifts. */
export async function readAll(w: World, n1: number, n2: number, n3: number, n4: number, who: User = w.operator) {
  await w.as(who, (c) => saveClosing(c, 1, { 'nozzle-1': n1, 'nozzle-2': n2 }));
  await w.as(who, (c) => saveClosing(c, 2, { 'nozzle-3': n3 }));
  await w.as(who, (c) => saveClosing(c, 3, { 'nozzle-4': n4 }));
}

export const close = async (w: World, who: User = w.manager) => w.as(who, async (c) => closeDay(c, (await openDay(c.sql))!.id));

export async function refused(run: Promise<unknown>): Promise<RuleError> {
  try { await run; } catch (e) { if (e instanceof RuleError) return e; throw e; }
  throw new Error('Expected a rule to refuse this');
}

export const delivery = (over: Record<string, unknown> = {}) => ({
  tankId: 1, fuelId: 1, arrivedAt: '2026-12-01T14:00', supplier: 'Supplier', invoiceNo: 'A-1', tankerNo: 'LX-1', driver: 'Driver', litres: '6600', cost: '400', ...over,
});
