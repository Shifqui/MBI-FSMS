// Fills an empty database with 4 weeks of made-up days, through the same rules people use.
// The litres, invoices and prices are invented. The shift times are the real ones (R12). Daily sales follow L8: about 1,800 L of petrol and 1,000 L of diesel.
import { randomBytes } from 'node:crypto';
import { migrate, openFromEnv } from '@/server/db';
import { change, type User } from '@/server/context';
import { addUser, createFirstOwner, hasStation } from '@/server/users';
import { listTanks, openDay, startStation } from '@/server/station';
import { saveStart, saveWater } from '@/server/checks';
import { saveShift } from '@/server/shift-readings';
import { dayShifts } from '@/server/shifts';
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

// Each nozzle sells a share of its tank's day, evenly over the shifts of its pump
const pumpOf: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 3 }, nozzlesOf: Record<number, [number, number][]> = { 1: [[1, 0.35], [3, 0.65]], 2: [[2, 0.35], [4, 0.65]] };
const costs: Record<number, number> = { 1: 400, 2: 380 }, due: Record<number, string> = {};
const round1 = (v: number) => Math.round(v * 10) / 10, clockTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
let invoice = 1029;

for (let d = 1; d <= DAYS; d++) {
  const day = addDays(asOf, d), stock = new Map((await tankLevels({ sql: db, now })).map((l) => [l.tank.id, l.now])), shifts = await dayShifts(db, { id: 0, day }), opening = { ...meters };
  const events: { minute: number; run: () => Promise<unknown> }[] = [], sells: Record<number, number> = {};
  const meterAt = (n: number, minute: number) => {
    const mine = shifts.filter((s) => s.pumpId === pumpOf[n]).map((s) => [minutesOf(s.starts), minutesOf(s.ends)]), length = mine.reduce((a, [from, to]) => a + to - from, 0);
    return round1(opening[n] + (sells[n] * mine.reduce((a, [from, to]) => a + Math.min(Math.max(minute - from, 0), to - from), 0)) / length);
  };
  for (const tank of await listTanks(db)) {
    const sold = Math.round(tank.normalDaily * (0.9 + random() * 0.2)), nozzles = nozzlesOf[tank.id];
    for (const [n, share] of nozzles) sells[n] = sold * share;
    if (!due[tank.id] || due[tank.id] > day) continue;
    // The truck unloads as soon as the fuel fits, or comes back the next day
    const room = safeFill(tank) - tank.orderLitres;
    for (let minute = 9 * 60 + 20; minute < 20 * 60; minute += 60) {
      if (stock.get(tank.id)! - nozzles.reduce((a, [n]) => a + meterAt(n, minute) - opening[n], 0) > room) continue;
      events.push({ minute, run: async () => {
        const { id } = await as(operator, (c) => enterDelivery(c, {
          tankId: tank.id, fuelId: tank.fuelId, arrivedAt: `${day}T${clockTime(minute)}`, supplier: 'Sample supplier', invoiceNo: `S-${invoice++}`, tankerNo: 'LX-0000', driver: 'Sample driver', litres: tank.orderLitres,
          ...Object.fromEntries(nozzles.map(([n]) => [`nozzle-${n}`, meterAt(n, minute)])),
        }));
        await as(manager, (c) => confirmDelivery(c, id, costs[tank.id]));
      } });
      delete due[tank.id];
      break;
    }
  }
  for (const s of shifts) {
    // The second shift of Pump 1 starts when the first one ends, so its check comes just after those readings
    const readingsAt = (minute: number) => Object.fromEntries(Object.keys(meters).filter((n) => pumpOf[Number(n)] === s.pumpId).map((n) => [`nozzle-${n}`, meterAt(Number(n), minute)]));
    const start = minutesOf(s.starts), follows = shifts.some((x) => x.pumpId === s.pumpId && x.ends === s.starts), end = minutesOf(s.ends);
    events.push({ minute: follows ? start + 3 : start - 5, run: () => as(operator, (c) => saveStart(c, s.id, day, readingsAt(start))) });
    events.push({ minute: follows || !shifts.some((x) => x.pumpId === s.pumpId && x.starts === s.ends) ? end + 5 : end + 1, run: () => as(operator, (c) => saveShift(c, s.id, day, readingsAt(end))) });
  }
  for (const e of events.sort((a, b) => a.minute - b.minute)) { now = at(day, clockTime(e.minute)); await e.run(); }
  for (const n of Object.keys(meters).map(Number)) meters[n] = meterAt(n, 24 * 60);
  now = at(day, '22:05');
  await as(manager, (c) => saveWater(c, { 'water-1': round1(random()), 'water-2': round1(random()) }));
  await as(manager, async (c) => closeDay(c, (await openDay(c.sql))!.id));
  const low = new Set((await openAlerts(db)).map((a) => a.tankId));
  for (const l of await tankLevels({ sql: db, now })) if (low.has(l.tank.id)) due[l.tank.id] ??= l.check.arrives;
}
await db.close();
console.log(`Added ${daysBetween(asOf, today) - 1} sample days. Sign in as owner, manager or operator with the password ${password}`);
