// Fills an empty database with 4 weeks of made-up days, through the same rules people use. The staff have worked here since the start of last month.
// The litres, invoices, prices, money, names and salaries are invented. The shift times are the real ones (R12). Daily sales follow L8: about 1,800 L of petrol and 1,000 L of diesel.
import { randomBytes } from 'node:crypto';
import { migrate, openFromEnv } from '@/server/db';
import { change, type User } from '@/server/context';
import { addUser, createFirstOwner, hasStation } from '@/server/users';
import { listTanks, openDay, startStation } from '@/server/station';
import { saveStart, saveWater } from '@/server/checks';
import { saveShift } from '@/server/shift-readings';
import { closeDay } from '@/server/closing';
import { confirmDelivery, enterDelivery } from '@/server/deliveries';
import { addCustomer, enterPayment, makeBills, setLetterhead } from '@/server/accounts';
import { countMoney, enterMoney } from '@/server/handovers';
import { keyOf, openMoney, setPrice } from '@/server/money';
import { addAttendance, saveAttendance, savePlan } from '@/server/roster';
import { addExtra, approveSalaries, decideAdvance, enterAdvance, paySalaries, salaryMonth, sendSalaries } from '@/server/salaries';
import { dayShifts, shiftsFrom } from '@/server/shifts';
import { addSlip } from '@/server/slips';
import { addPerson, setPay } from '@/server/staff';
import { openAlerts, tankLevels } from '@/server/stock';
import { safeFill } from '@/domain/lowstock';
import { addDays, addMonths, at, dayOf, daysBetween, mondayOf, monthOf } from '@/domain/time';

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
const today = dayOf(new Date()), asOf = addDays(today, -DAYS - 1), thisMonth = monthOf(today), lastMonth = addMonths(thisMonth, -1);
let now = at(addDays(lastMonth, -3), '10:00');
const as = <T>(user: User, run: Parameters<typeof change<T>>[3]) => change(db, user, now, run);

const password = `demo-${randomBytes(4).toString('hex')}`;
const owner = await createFirstOwner(db, { name: 'Sample Owner', username: 'owner', password }, now);
const manager = await as(owner, (c) => addUser(c, { name: 'Sample Manager', username: 'manager', password, role: 'manager' }));
const operator = await as(owner, (c) => addUser(c, { name: 'Sample Operator', username: 'operator', password, role: 'operator' }));
const second = await as(owner, (c) => addUser(c, { name: 'Second Operator', username: 'operator2', password, role: 'operator' }));
const third = await as(owner, (c) => addUser(c, { name: 'Third Operator', username: 'operator3', password, role: 'operator' }));
// Pump 1 has another operator in the morning and in the evening. One person runs Pumps 2 and 3 in the peak shifts.
type Turn = { pumpId: number; starts: string };
const usual = (s: Turn) => (s.pumpId !== 1 ? second : s.starts < '12:00' ? operator : third);
// On three days someone does not come, and someone else takes the shift. The days are counted from the start of last month.
const count = (day: string) => daysBetween(lastMonth, day);
const away: Record<number, { who: User; from: string; to: string; hours: number; status: 'absent' | 'leave'; instead: User }> = {
  8: { who: second, from: '16:00', to: '20:30', hours: 4.5, status: 'absent', instead: operator }, 17: { who: third, from: '13:30', to: '21:30', hours: 8, status: 'absent', instead: operator }, 35: { who: operator, from: '05:00', to: '13:30', hours: 8.5, status: 'leave', instead: third },
};
const worker = (s: Turn, day: string) => { const a = away[count(day)]; return a && a.who === usual(s) && a.from === s.starts ? a.instead : usual(s); };

// The staff list, the plan and the attendance
const staff: Record<string, number> = {};
const hire = async (name: string, job: string, works: 'pumps' | 'day', userId: number | '', pay: Record<string, unknown>) => {
  staff[name] = (await as(manager, (c) => addPerson(c, { name, job, works, userId, startedOn: addDays(lastMonth, -200), epfNo: pay.epf === 'no' ? '' : `S/${Object.keys(staff).length + 1}` }))).id;
  await as(owner, (c) => setPay(c, staff[name], { from: lastMonth, epf: 'yes', leaveDays: 14, ...pay }));
};
await hire('Sample Operator', 'Pump operator', 'pumps', operator.id, { kind: 'month', rupees: 42000, allowance: 3000, overtimeRate: 320 });
await hire('Second Operator', 'Pump operator', 'pumps', second.id, { kind: 'shift', rupees: 950, overtimeRate: 320 });
await hire('Third Operator', 'Pump operator', 'pumps', third.id, { kind: 'month', rupees: 42000, allowance: 3000, overtimeRate: 320 });
await hire('Sample Manager', 'Manager', 'day', manager.id, { kind: 'month', rupees: 75000, allowance: 5000 });
await hire('Sample Cleaner', 'Cleaner', 'day', '', { kind: 'day', rupees: 1500, leaveDays: 7 });
const pumpShifts = await shiftsFrom(db, lastMonth), sunday = (day: string) => mondayOf(day) === addDays(day, -6);
const planWeek = (monday: string) => {
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i)).filter((day) => day >= lastMonth);
  return as(manager, (c) => savePlan(c, { monday, ...Object.fromEntries(days.flatMap((day) => [
    ...pumpShifts.map((s) => [`shift_${day}_${s.id}`, staff[usual(s).name]]),
    ...(sunday(day) ? [] : [[`day_${day}_${staff['Sample Manager']}`, 'on'], [`day_${day}_${staff['Sample Cleaner']}`, 'on']]),
  ])) }));
};
/** The evening of a day for the staff: who came, and the salaries of the last month once it is over */
async function staffDay(day: string) {
  if (sunday(day)) { now = at(day, '21:00'); await planWeek(addDays(day, 1)); }
  now = at(day, '21:45');
  const n = count(day), a = away[n], mark = (name: string, time: string, status: string, overtime: number | '' = '') => ({ [`status-${staff[name]}_${time.replace(':', '')}`]: status, [`overtime-${staff[name]}_${time.replace(':', '')}`]: overtime });
  await as(manager, (c) => saveAttendance(c, {
    day, ...mark('Sample Operator', '05:00', 'present'), ...mark('Second Operator', '07:00', 'present'), ...mark('Second Operator', '16:00', 'present', n % 9 === 4 ? 1.5 : ''), ...mark('Third Operator', '13:30', 'present', n % 11 === 5 ? 2 : ''),
    ...mark('Sample Manager', 'day', 'present'), ...mark('Sample Cleaner', 'day', n % 23 === 10 ? 'leave' : 'present'), ...(a && mark(a.who.name, a.from, a.status)),
  }));
  if (a) await as(manager, (c) => addAttendance(c, { day, staffId: staff[a.instead.name], time: `${a.from}-${a.to}`, status: 'present', overtime: a.hours }));
  if (n === 12) { const [{ id }] = await as(manager, async (c) => { await enterAdvance(c, { staffId: staff['Second Operator'], rupees: 10000, givenOn: day, note: 'School books' }); return c.sql.query<{ id: number }>('select max(id)::int as id from salary_advance'); }); await as(owner, (c) => decideAdvance(c, id, true)); }
  if (day === thisMonth) {
    await as(manager, (c) => addExtra(c, { month: lastMonth, staffId: staff['Sample Cleaner'], direction: 'plus', rupees: 1000, reason: 'Extra cleaning of the canopy' }));
    await as(manager, (c) => sendSalaries(c, lastMonth));
    await as(owner, async (c) => approveSalaries(c, (await salaryMonth(c, lastMonth)).run!.id));
  }
  if (day === addDays(thisMonth, 4)) for (const [method, names] of [['bank', ['Sample Operator', 'Third Operator', 'Sample Manager']], ['cash', ['Second Operator', 'Sample Cleaner']]] as const) {
    await as(manager, async (c) => { const { run, lines } = await salaryMonth(c, lastMonth); return paySalaries(c, run!.id, { method, paidOn: day, reference: '', ...Object.fromEntries(lines.filter((l) => (names as readonly string[]).includes(l.name)).map((l) => [`line-${l.id}`, 'on'])) }); });
  }
}
now = at(addDays(lastMonth, -1), '20:00');
await planWeek(mondayOf(lastMonth));
for (let day = lastMonth; day <= asOf; day = addDays(day, 1)) await staffDay(day);
now = at(asOf, '22:00');

const meters: Record<number, number> = { 1: 481220.4, 2: 396518.2, 3: 522087.9, 4: 713440.6 };
await as(manager, (c) => startStation(c, { asOf, values: { 'tank-1': 6800, 'tank-2': 5200, ...Object.fromEntries(Object.entries(meters).map(([n, v]) => [`nozzle-${n}`, v])) } }));
for (const [fuelId, rupees, from] of [[1, 424, 1], [2, 390, 1], [1, 414, 15]]) await as(manager, (c) => setPrice(c, { fuelId, rupees, from: addDays(asOf, from) }));

// Customers on credit. The names are invented. Each one buys the same fuel most days: the first at Pump 1 in the morning, the others at Pump 3 or Pump 2.
await as(manager, (c) => setLetterhead(c, { address: 'Sample Road, Sample Town', phone: '000 000 0000' }));
const customers = [
  { name: 'Sample Transport', limit: 400000, pumpId: 3, fuelId: 2, litres: 60, vehicles: ['LX-0001', 'LX-0002', 'LX-0003'], often: 0.8 },
  { name: 'Sample District Office', limit: 250000, pumpId: 1, fuelId: 2, litres: 35, vehicles: ['WP-0010', 'WP-0011'], often: 0.5 },
  { name: 'Sample Rice Mill', limit: 60000, pumpId: 3, fuelId: 2, litres: 40, vehicles: ['CAN'], often: 0.3 },
  { name: 'Sample Taxi Service', limit: 150000, pumpId: 2, fuelId: 1, litres: 12, vehicles: ['CAB-0020', 'CAB-0021'], often: 0.6 },
];
const ids = new Map<string, number>();
for (const c of customers) ids.set(c.name, (await as(owner, (x) => addCustomer(x, { name: c.name, limit: c.limit, oldBalance: c.name === 'Sample Transport' ? 45000 : '' }))).id);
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
    events.push({ minute: follows ? start + 3 : start - 5, run: () => as(worker(s, day), (c) => saveStart(c, s.id, day, readingsAt(start))) });
    events.push({ minute: follows || !shifts.some((x) => x.pumpId === s.pumpId && x.starts === s.ends) ? end + 5 : end + 1, run: () => as(worker(s, day), (c) => saveShift(c, s.id, day, readingsAt(end))) });
  }
  // Fuel on credit, in the first shift of the pump
  for (const x of customers) {
    if (random() > x.often) continue;
    const s = shifts.find((y) => y.pumpId === x.pumpId)!, litres = round1(x.litres * (0.7 + random() * 0.6)), vehicle = x.vehicles[Math.floor(random() * x.vehicles.length)];
    events.push({ minute: minutesOf(s.starts) + 30 + Math.floor(random() * 180), run: () => as(worker(s, day), (c) => addSlip(c, { place: `${day}_${keyOf(s.pumpId, s.id)}_${x.fuelId}`, customerId: ids.get(x.name), vehicle, slipNo: String(slipNo++), litres })) });
  }
  // The money comes in a few minutes after the readings, and the manager counts it. Now and then it is out by more than the limit.
  for (const s of shifts.filter((x, i) => shifts.findIndex((y) => y.ends === x.ends && worker(y, day) === worker(x, day)) === i)) {
    const keys = shifts.filter((x) => x.ends === s.ends && worker(x, day) === worker(s, day)).map((x) => keyOf(x.pumpId, x.id)), who = worker(s, day);
    events.push({ minute: minutesOf(s.ends) + 8, run: async () => {
      const today = (await openDay(db))!, due = (await openMoney(db, today, now)).checks.filter((c) => keys.includes(c.keys[0])).reduce((a, c) => a + c.due! - c.credit, 0);
      const large = random() < 0.03, off = large ? -Math.round(150 + random() * 300) : Math.round(random() * 60 - 35), card = Math.round(due * (0.15 + random() * 0.15)), cash = Math.round(due - card + off);
      await as(who, (c) => enterMoney(c, { dayId: today.id, cash, card, ...Object.fromEntries(keys.map((k) => [`shift-${k}`, 'on'])) }));
      now = at(day, clockTime(minutesOf(s.ends) + 14));
      const [{ id }] = await db.query<{ id: number }>('select max(id)::int as id from handover');
      await as(manager, (c) => countMoney(c, id, { cash, card, note: large ? 'Counted twice. The operator thinks a customer drove off.' : '' }));
    } });
  }
  for (const e of events.sort((a, b) => a.minute - b.minute)) { now = at(day, clockTime(e.minute)); await e.run(); }
  for (const n of Object.keys(meters).map(Number)) meters[n] = meterAt(n, 24 * 60);
  await staffDay(day);
  now = at(day, '22:05');
  await as(manager, (c) => saveWater(c, { 'water-1': round1(random()), 'water-2': round1(random()) }));
  await as(manager, async (c) => closeDay(c, (await openDay(c.sql))!.id));
  // One bill for everybody after 9 days, and most of them pay it. The Rice Mill does not.
  if (d === 9) await as(manager, (c) => makeBills(c, { upTo: day }));
  if (d === 16) await as(manager, (c) => enterPayment(c, ids.get('Sample Transport')!, { rupees: 150000, method: 'cheque', reference: '004512', paidOn: day }));
  if (d === 18) await as(manager, (c) => enterPayment(c, ids.get('Sample District Office')!, { rupees: 60000, method: 'bank', paidOn: day }));
  if (d === 20) await as(manager, (c) => enterPayment(c, ids.get('Sample Taxi Service')!, { rupees: 40000, method: 'cash', paidOn: day }));
  const low = new Set((await openAlerts(db)).map((a) => a.tankId));
  for (const l of await tankLevels({ sql: db, now })) if (low.has(l.tank.id)) due[l.tank.id] ??= l.check.arrives;
}
// Today: next week has no plan yet, and one advance waits for the owner
now = at(today, '00:30');
await as(manager, (c) => enterAdvance(c, { staffId: staff['Third Operator'], rupees: 7500, givenOn: today, note: 'Medicine' }));
await db.close();
console.log(`Added ${daysBetween(asOf, today) - 1} sample days. Sign in as owner, manager or operator with the password ${password}`);
