// Fills an empty database with 4 weeks of made-up days, through the same rules people use.
// The litres, invoices, prices and money are invented. The shift times are the real ones (R12). Daily sales follow L8: about 1,800 L of petrol and 1,000 L of diesel.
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
import { accounts, addCustomer, enterPayment, makeDueBills, setLetterhead } from '@/server/accounts';
import { enterLateSlip } from '@/server/corrections';
import { countMoney, enterMoney } from '@/server/handovers';
import { keyOf, openMoney, setPrice } from '@/server/money';
import { markShortagesSeen } from '@/server/reports';
import { addSlip, paySameDay } from '@/server/slips';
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
const second = await as(owner, (c) => addUser(c, { name: 'Second Operator', username: 'operator2', password, role: 'operator' }));
const third = await as(owner, (c) => addUser(c, { name: 'Third Operator', username: 'operator3', password, role: 'operator' }));
// Pump 1 has another operator in the morning and in the evening. One person runs Pumps 2 and 3 in the peak shifts.
const worker = (s: { pumpId: number; starts: string }) => (s.pumpId !== 1 ? second : s.starts < '12:00' ? operator : third);

const meters: Record<number, number> = { 1: 481220.4, 2: 396518.2, 3: 522087.9, 4: 713440.6 };
await as(manager, (c) => startStation(c, { asOf, values: { 'tank-1': 6800, 'tank-2': 5200, ...Object.fromEntries(Object.entries(meters).map(([n, v]) => [`nozzle-${n}`, v])) } }));
for (const [fuelId, rupees, from] of [[1, 424, 1], [2, 390, 1], [1, 414, 15]]) await as(manager, (c) => setPrice(c, { fuelId, rupees, from: addDays(asOf, from) }));

// Customers on credit. The names are invented. Each one buys the same fuel most days: the first at Pump 1 in the morning, the others at Pump 3 or Pump 2.
await as(manager, (c) => setLetterhead(c, { address: 'Sample Road, Sample Town', phone: '000 000 0000', vatNo: '000000001-7000', lastInvoice: 14, supplyPlace: 'Sample Town' }));
const customers = [
  { name: 'Sample Transport', limit: 400000, pumpId: 3, fuelId: 2, litres: 60, vehicles: ['LX-0001', 'LX-0002', 'LX-0003'], often: 0.8, payDays: 15 },
  { name: 'Sample District Office', limit: 250000, pumpId: 1, fuelId: 2, litres: 35, vehicles: ['WP-0010', 'WP-0011'], often: 0.5, payDays: 30 },
  { name: 'Sample Rice Mill', limit: 60000, pumpId: 3, fuelId: 2, litres: 40, vehicles: [''], often: 0.3, payDays: 7 },
  { name: 'Sample Taxi Service', limit: 150000, pumpId: 2, fuelId: 1, litres: 12, vehicles: ['CAB-0020', 'CAB-0021'], often: 0.6, payDays: 7 },
];
const ids = new Map<string, number>();
for (const c of customers) ids.set(c.name, (await as(owner, (x) => addCustomer(x, { name: c.name, limit: c.limit, payDays: c.payDays, address: 'Sample Street, Sample Town', vatNo: c.name === 'Sample Transport' ? '000000002' : '', oldBalance: c.name === 'Sample Transport' ? 45000 : '' }))).id);
const DRIVERS = ['Sample Driver', 'Second Driver', 'Third Driver'];
const FORGOTTEN = 25;
let slipNo = 501;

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
    events.push({ minute: follows ? start + 3 : start - 5, run: () => as(worker(s), (c) => saveStart(c, s.id, day, readingsAt(start))) });
    events.push({ minute: follows || !shifts.some((x) => x.pumpId === s.pumpId && x.starts === s.ends) ? end + 5 : end + 1, run: () => as(worker(s), (c) => saveShift(c, s.id, day, readingsAt(end))) });
  }
  // Fuel on credit, in the first shift of the pump
  for (const x of customers) {
    if (random() > x.often) continue;
    const s = shifts.find((y) => y.pumpId === x.pumpId)!, litres = round1(x.litres * (0.7 + random() * 0.6)), vehicle = x.vehicles[Math.floor(random() * x.vehicles.length)];
    events.push({ minute: minutesOf(s.starts) + 30 + Math.floor(random() * 180), run: () => as(worker(s), (c) => addSlip(c, { place: `${day}_${keyOf(s.pumpId, s.id)}_${x.fuelId}`, customerId: ids.get(x.name), vehicle, noPlate: vehicle ? '' : 'on', receiver: DRIVERS[slipNo % DRIVERS.length], slipNo: String(slipNo++), litres })) });
  }
  // A three-wheeler takes fuel in the morning, and pays the evening operator of the same pump
  const [morning, evening] = shifts.filter((y) => y.pumpId === 1), amount = 500 * (1 + Math.floor(random() * 4));
  let sameDay = 0;
  events.push({ minute: minutesOf(morning.starts) + 95, run: async () => { sameDay = (await as(worker(morning), (c) => addSlip(c, { place: `${day}_${keyOf(1, morning.id)}_1`, person: DRIVERS[d % DRIVERS.length], vehicle: `ABC-00${10 + (d % 7)}`, rupees: amount }, true))).id; } });
  events.push({ minute: minutesOf(evening.starts) + 150, run: () => as(worker(evening), (c) => paySameDay(c, sameDay, { method: 'cash', into: `${day}_${keyOf(1, evening.id)}` })) });
  // On the last day one credit slip turns up only after closing
  const first3 = shifts.find((x) => x.pumpId === 3)!;
  // The money comes in a few minutes after the readings, and the manager counts it. Now and then it is out by more than the limit.
  for (const s of shifts.filter((x, i) => shifts.findIndex((y) => y.ends === x.ends && worker(y) === worker(x)) === i)) {
    const keys = shifts.filter((x) => x.ends === s.ends && worker(x) === worker(s)).map((x) => keyOf(x.pumpId, x.id)), who = worker(s);
    events.push({ minute: minutesOf(s.ends) + 8, run: async () => {
      const today = (await openDay(db))!, due = (await openMoney(db, today, now)).checks.filter((c) => keys.includes(c.keys[0])).reduce((a, c) => a + c.due! - c.credit, 0);
      const large = random() < 0.03, forgot = d === DAYS && keys.includes(keyOf(3, first3.id)), off = (large ? -Math.round(150 + random() * 300) : Math.round(random() * 60 - 35)) - (forgot ? FORGOTTEN * 390 : 0), card = Math.round(due * (0.15 + random() * 0.15)), cash = Math.round(due - card + off);
      await as(who, (c) => enterMoney(c, { dayId: today.id, cash, card, ...Object.fromEntries(keys.map((k) => [`shift-${k}`, 'on'])) }));
      now = at(day, clockTime(minutesOf(s.ends) + 14));
      const [{ id }] = await db.query<{ id: number }>('select max(id)::int as id from handover');
      await as(manager, (c) => countMoney(c, id, { cash, card, note: forgot ? 'Counted twice. A credit slip may be missing.' : large ? 'Counted twice. The operator thinks a customer drove off.' : '' }));
    } });
  }
  for (const e of events.sort((a, b) => a.minute - b.minute)) { now = at(day, clockTime(e.minute)); await e.run(); }
  for (const n of Object.keys(meters).map(Number)) meters[n] = meterAt(n, 24 * 60);
  now = at(day, '22:05');
  await as(manager, (c) => saveWater(c, { 'water-1': round1(random()), 'water-2': round1(random()) }));
  await as(manager, async (c) => closeDay(c, (await openDay(c.sql))!.id));
  // Each customer gets a bill when their days are over, and pays it 5 days later. The Rice Mill does not.
  const list = await accounts({ sql: db, user: manager, now });
  if (list.some((a) => a.billUpTo)) await as(manager, (c) => makeDueBills(c));
  for (const a of list.filter((x) => x.name !== 'Sample Rice Mill')) for (const b of a.bills) {
    if (b.left > 0 && daysBetween(dayOf(b.madeAt), day) === 5) await as(manager, (c) => enterPayment(c, a.id, { what: `bill-${b.id}`, rupees: b.left, paidOn: day, ...(a.name === 'Sample Transport' ? { method: 'cheque', reference: '004512' } : { method: 'bank' }) }));
  }
  if (d === DAYS - 2) await as(owner, (c) => markShortagesSeen(c, day));
  if (d === DAYS) await as(manager, (c) => enterLateSlip(c, { place: `${day}_${keyOf(3, first3.id)}_2`, customerId: ids.get('Sample Transport'), vehicle: 'LX-0002', receiver: 'Second Driver', slipNo: String(slipNo++), litres: FORGOTTEN, reason: 'The slip was found in the drawer' }));
  const low = new Set((await openAlerts(db)).map((a) => a.tankId));
  for (const l of await tankLevels({ sql: db, now })) if (low.has(l.tank.id)) due[l.tank.id] ??= l.check.arrives;
}
await db.close();
console.log(`Added ${daysBetween(asOf, today) - 1} sample days. Sign in as owner, manager or operator with the password ${password}`);
