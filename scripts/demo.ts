// Fills an empty database with 4 weeks of made-up days, through the same rules people use.
// The litres, invoices and prices are invented. Daily sales follow L8: about 1,800 L of petrol and 1,000 L of diesel.
import { randomBytes } from 'node:crypto';
import { migrate, openFromEnv } from '@/server/db';
import { change, type User } from '@/server/context';
import { addUser, createFirstOwner, hasStation } from '@/server/users';
import { listTanks, openDay, startStation } from '@/server/station';
import { saveClosing } from '@/server/readings';
import { closeDay } from '@/server/closing';
import { confirmDelivery, enterDelivery } from '@/server/deliveries';
import { openAlerts, tankLevels } from '@/server/stock';
import { safeFill } from '@/domain/lowstock';
import { addDays, at, dayOf, daysBetween } from '@/domain/time';

const DAYS = 28;
if (process.env.NODE_ENV === 'production') throw new Error('Sample data is not for a real station.');
const db = await openFromEnv();
await migrate(db);
if (await hasStation(db)) {
  console.log('This database already has a station, so nothing was changed. To start over with the built-in database, delete the .data folder.');
  process.exit(1);
}

let seed = 151;
const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const today = dayOf(new Date()), asOf = addDays(today, -DAYS - 1);
let now = at(asOf, '22:00');
const as = <T>(user: User, run: Parameters<typeof change<T>>[3]) => change(db, user, now, run);

const password = `demo-${randomBytes(4).toString('hex')}`;
const owner = await createFirstOwner(db, { name: 'Sample Owner', username: 'owner', password }, now);
const manager = await as(owner, (c) => addUser(c, { name: 'Sample Manager', username: 'manager', password, role: 'manager' }));
const operator = await as(owner, (c) => addUser(c, { name: 'Sample Operator', username: 'operator', password, role: 'operator' }));

const meters: Record<number, number> = { 1: 481220.4, 2: 396518.2, 3: 522087.9, 4: 713440.6 };
await as(manager, (c) => startStation(c, { asOf, values: { 'tank-1': 6800, 'tank-2': 5200, ...Object.fromEntries(Object.entries(meters).map(([n, v]) => [`nozzle-${n}`, v])) } }));

const nozzlesOf: Record<number, [number, number][]> = { 1: [[1, 0.35], [3, 0.65]], 2: [[2, 0.35], [4, 0.65]] };
const costs: Record<number, number> = { 1: 400, 2: 380 }, due: Record<number, string> = {};
const round1 = (v: number) => Math.round(v * 10) / 10;
let invoice = 1029;

for (let d = 1; d <= DAYS; d++) {
  const day = addDays(asOf, d), stock = new Map((await tankLevels({ sql: db, now })).map((l) => [l.tank.id, l.now]));
  for (const tank of await listTanks(db)) {
    const sells = Math.round(tank.normalDaily * (0.9 + random() * 0.2)), opening = { ...meters }, room = safeFill(tank) - tank.orderLitres;
    const soldAt = (part: number) => Object.fromEntries(nozzlesOf[tank.id].map(([n, share]) => [n, round1(opening[n] + sells * share * part)]));
    if (due[tank.id] && due[tank.id] <= day) {
      // The truck unloads as soon as the fuel fits, or comes back the next day
      const part = Math.max(0.3, (stock.get(tank.id)! - room) / sells + 0.02);
      if (part < 0.95) {
        const readings = soldAt(part), time = `${String(6 + Math.floor(part * 16)).padStart(2, '0')}:20`;
        now = at(day, time);
        const { id } = await as(operator, (c) => enterDelivery(c, {
          tankId: tank.id, fuelId: tank.fuelId, arrivedAt: `${day}T${time}`, supplier: 'Sample supplier', invoiceNo: `S-${invoice++}`, tankerNo: 'LX-0000', driver: 'Sample driver', litres: tank.orderLitres,
          ...Object.fromEntries(Object.entries(readings).map(([n, v]) => [`nozzle-${n}`, v])),
        }));
        await as(manager, (c) => confirmDelivery(c, id, costs[tank.id]));
        delete due[tank.id];
      }
    }
    Object.assign(meters, soldAt(1));
  }
  now = at(day, '22:05');
  await as(operator, (c) => saveClosing(c, 1, { 'nozzle-1': meters[1], 'nozzle-2': meters[2] }));
  await as(operator, (c) => saveClosing(c, 2, { 'nozzle-3': meters[3] }));
  await as(operator, (c) => saveClosing(c, 3, { 'nozzle-4': meters[4] }));
  await as(manager, async (c) => closeDay(c, (await openDay(c.sql))!.id));
  const low = new Set((await openAlerts(db)).map((a) => a.tankId));
  for (const l of await tankLevels({ sql: db, now })) if (low.has(l.tank.id)) due[l.tank.id] ??= l.check.arrives;
}
await db.close();
console.log(`Added ${daysBetween(asOf, today) - 1} sample days. Sign in as owner, manager or operator with the password ${password}`);
