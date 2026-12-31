// Fills an empty database with 4 weeks of made-up days, through the same rules people use. The staff have worked here since the start of last month.
// The litres, invoices, prices, money, names and salaries are invented. The shift times are the real ones (R12). Daily sales follow L8: about 1,800 L of petrol and 1,000 L of diesel.
import { randomBytes } from 'node:crypto';
import { migrate, openFromEnv } from '@/server/db';
import { change, type User } from '@/server/context';
import { addUser, createFirstOwner, hasStation } from '@/server/users';
import { listTanks, openDay, setStartCost, startStation } from '@/server/station';
import { messageDraft, saveMessage, setMessageDetails } from '@/server/supplier-message';
import { addBank, listBanks } from '@/server/banks';
import { cardsNow, cashNow, enterCardReceipt, enterCount, enterMove, markCountsSeen, paySupplier } from '@/server/cash';
import { saveStart, saveWater } from '@/server/checks';
import { saveShift } from '@/server/shift-readings';
import { closeDay } from '@/server/closing';
import { confirmDelivery, enterDelivery } from '@/server/deliveries';
import { accounts, addCustomer, enterPayment, makeDueBills, setLetterhead } from '@/server/accounts';
import { enterLateSlip } from '@/server/corrections';
import { addTypes, changeType, enterExpense, enterRefreshments, listTypes, markExpensesSeen, refreshmentsToEnter } from '@/server/expenses';
import { countMoney, enterMoney } from '@/server/handovers';
import { addLender, enterLoanMove } from '@/server/loans';
import { keyOf, openMoney, setPrice } from '@/server/money';
import { markShortagesSeen } from '@/server/reports';
import { addAttendance, saveAttendance, savePlan } from '@/server/roster';
import { addExtra, approveSalaries, enterAdvance, paySalaries, salaryMonth, sendSalaries } from '@/server/salaries';
import { dayShifts, shiftsFrom } from '@/server/shifts';
import { addSlip, paySameDay } from '@/server/slips';
import { addPerson, setPay } from '@/server/staff';
import { openAlerts, tankLevels } from '@/server/stock';
import { bankDaysSince } from '@/domain/cash';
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
// On three days someone else takes a shift: twice because a person is absent, and once because two people swapped. The days are counted from the start of last month.
const count = (day: string) => daysBetween(lastMonth, day);
const away: Record<number, { who: User; from: string; to: string; status: 'absent' | 'swapped'; instead: User; as: 'cover' | 'present' }> = {
  8: { who: second, from: '16:00', to: '20:30', status: 'absent', instead: operator, as: 'cover' }, 17: { who: third, from: '13:30', to: '21:30', status: 'absent', instead: operator, as: 'cover' }, 35: { who: operator, from: '05:00', to: '13:30', status: 'swapped', instead: third, as: 'present' },
};
const worker = (s: Turn, day: string) => { const a = away[count(day)]; return a && a.who === usual(s) && a.from === s.starts ? a.instead : usual(s); };

// The staff list, the plan and the attendance
const staff: Record<string, number> = {};
const hire = async (name: string, job: string, works: 'pumps' | 'day', userId: number | '', pay: Record<string, unknown>) => {
  staff[name] = (await as(manager, (c) => addPerson(c, { name, job, works, userId, startedOn: addDays(lastMonth, -200), epfNo: '' }))).id;
  await as(owner, (c) => setPay(c, staff[name], { from: lastMonth, epf: 'no', leaveDays: 0, ...pay }));
};
await hire('Sample Operator', 'Pumper', 'pumps', operator.id, { kind: 'month', rupees: 45000, dayAllowance: 300 });
await hire('Second Operator', 'Pumper', 'pumps', second.id, { kind: 'month', rupees: 48000, dayAllowance: 300 });
await hire('Third Operator', 'Pumper', 'pumps', third.id, { kind: 'month', rupees: 45000, dayAllowance: 300 });
await hire('Sample Manager', 'Manager', 'day', manager.id, { kind: 'month', rupees: 75000 });
await hire('Sample Accountant', 'Accountant', 'day', '', { kind: 'day', rupees: 2500 });
const pumpShifts = await shiftsFrom(db, lastMonth), weekday = (day: string) => daysBetween(mondayOf(day), day), sunday = (day: string) => weekday(day) === 6;
const planWeek = (monday: string) => {
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i)).filter((day) => day >= lastMonth);
  return as(manager, (c) => savePlan(c, { monday, ...Object.fromEntries(days.flatMap((day) => [
    ...pumpShifts.map((s) => [`shift_${day}_${s.id}`, staff[usual(s).name]]),
    ...(sunday(day) ? [] : [[`day_${day}_${staff['Sample Manager']}`, 'on'], ...(weekday(day) === 5 ? [[`day_${day}_${staff['Sample Accountant']}`, 'on']] : [])]),
  ])) }));
};
/** The evening of a day for the staff: who came, and the salaries of the last month once it is over */
async function staffDay(day: string) {
  if (sunday(day)) { now = at(day, '21:00'); await planWeek(addDays(day, 1)); }
  now = at(day, '21:45');
  const n = count(day), a = away[n], mark = (name: string, time: string, status: string) => ({ [`status-${staff[name]}_${time.replace(':', '')}`]: status });
  await as(manager, (c) => saveAttendance(c, {
    day, ...mark('Sample Operator', '05:00', 'present'), ...mark('Second Operator', '07:00', 'present'), ...mark('Second Operator', '16:00', 'present'), ...mark('Third Operator', '13:30', 'present'),
    ...mark('Sample Manager', 'day', 'present'), ...mark('Sample Accountant', 'day', 'present'), ...(a && mark(a.who.name, a.from, a.status)),
  }));
  if (a) await as(manager, (c) => addAttendance(c, { day, staffId: staff[a.instead.name], time: `${a.from}-${a.to}`, status: a.as }));
  const advance = { 4: ['Second Operator', 8000, 'School books'], 12: ['Third Operator', 15000, ''], 24: ['Sample Operator', 12000, ''], 34: ['Third Operator', 5000, ''], 41: ['Second Operator', 10000, ''] }[n];
  if (advance) await as(manager, (c) => enterAdvance(c, { staffId: staff[advance[0]], rupees: advance[1], givenOn: day, note: advance[2] }));
  if (day === thisMonth) {
    await as(manager, (c) => addExtra(c, { month: lastMonth, staffId: staff['Sample Manager'], direction: 'plus', rupees: 5000, reason: 'Festival bonus' }));
    await as(manager, (c) => sendSalaries(c, lastMonth));
    await as(owner, async (c) => approveSalaries(c, (await salaryMonth(c, lastMonth)).run!.id));
  }
  if (day === addDays(thisMonth, 4)) for (const [method, names] of [['bank', ['Sample Operator', 'Third Operator', 'Sample Manager']], ['cash', ['Second Operator', 'Sample Accountant']]] as const) {
    await as(manager, async (c) => { const { run, lines } = await salaryMonth(c, lastMonth); return paySalaries(c, run!.id, { method, paidOn: day, reference: '', ...Object.fromEntries(lines.filter((l) => (names as readonly string[]).includes(l.name)).map((l) => [`line-${l.id}`, 'on'])) }); });
  }
}
now = at(addDays(lastMonth, -1), '20:00');
await planWeek(mondayOf(lastMonth));
for (let day = lastMonth; day <= asOf; day = addDays(day, 1)) await staffDay(day);
now = at(asOf, '22:00');

const meters: Record<number, number> = { 1: 481220.4, 2: 396518.2, 3: 522087.9, 4: 713440.6 };
await as(manager, (c) => startStation(c, { asOf, values: { 'tank-1': 6800, 'tank-2': 5200, ...Object.fromEntries(Object.entries(meters).map(([n, v]) => [`nozzle-${n}`, v])) } }));
// What the fuel in the tanks had cost, for the profit, and what the daily message to the supplier holds
for (const [tankId, cost] of [[1, 409.5], [2, 378]]) await as(owner, (c) => setStartCost(c, tankId, cost));
await as(manager, (c) => setMessageDetails(c, { dealerNo: '000000', dealerName: 'Sample Filling Station', phone: '' }));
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

// Banks, types of expenses, the cash to start with, and two people who lend money. All of it is invented.
await as(manager, (c) => addBank(c, { name: 'Sample Bank' }));
await as(manager, (c) => addBank(c, { name: 'Second Bank', cardsOnly: 'on' }));
const [bank, cardBank] = (await listBanks(db)).map((b) => b.id);
await as(manager, (c) => addTypes(c, { names: 'Unloading fuel\nGifts and donations\nIncome tax' }));
const types = Object.fromEntries((await listTypes(db)).map((t) => [t.name, t.id]));
await as(owner, (c) => changeType(c, types['Unloading fuel'], { name: 'Unloading fuel', limit: 500, per: 'expense', active: 'on' }));
await as(owner, (c) => changeType(c, types['Income tax'], { name: 'Income tax', limit: '', per: 'expense', active: 'on', inProfit: 'no' }));
await as(manager, (c) => enterCount(c, { day: asOf, rupees: 3500 }));
const lenders = [await as(manager, (c) => addLender(c, { name: 'Sample Lender', phone: '000 000 0001', oldBalance: 300000 })), await as(manager, (c) => addLender(c, { name: 'Second Lender', phone: '', oldBalance: '' }))].map((l) => l.id);
type Loan = [day: number, lender: number, kind: string, rupees: number, method: 'bank' | 'cash', due?: number];
const LOANS: Loan[] = [[3, 0, 'borrowed', 500000, 'bank', 60], [9, 1, 'borrowed', 200000, 'cash', DAYS - 2], [15, 0, 'repaid', 350000, 'bank'], [20, 1, 'repaid', 50000, 'cash']];
const SPENT: [day: number, type: string, rupees: number, more: Record<string, unknown>][] = [
  [2, 'Stationery', 1450, { note: 'Receipt books' }], [4, 'Cleaning', 1800, {}], [6, 'Water', 3260, { method: 'bank', bankId: bank, billNo: 'W-0110' }], [8, 'Phone and internet', 4890, { method: 'bank', bankId: bank, billNo: 'P-2204' }], [11, 'Cleaning', 1800, {}],
  [12, 'Electricity', 38600, { method: 'bank', bankId: bank, billNo: 'E-5531', reference: 'T-20418' }], [14, 'Gifts and donations', 1000, {}], [18, 'Cleaning', 1800, {}], [19, 'Transport', 2400, { paidTo: 'Sample Taxi Service' }], [21, 'Income tax', 30000, { method: 'bank', bankId: bank, billNo: 'IT-01' }], [22, 'Bank charges', 750, { method: 'bank', bankId: bank }],
  [25, 'Cleaning', 1800, {}], [26, 'Repairs and maintenance', 14500, { paidTo: 'Sample Pump Repairs', billNo: '0087', note: 'New hose for Pump 2' }], [27, 'Stationery', 900, {}],
];
/** The morning: cash and card money at the bank */
async function bankDay(day: string) {
  const { inHand } = (await cashNow({ sql: db, user: manager, now }))!, rupees = Math.floor((inHand - 2000) / 1000) * 1000;
  if (rupees > 0) await as(manager, (c) => enterMove(c, { kind: 'deposit', day, rupees, bankId: bank, way: weekday(day) === 0 ? 'counter' : 'machine', reference: `S-${4400 + count(day)}` }));
  const came = (await cardsNow({ sql: db, user: manager, now }))!.days.filter((x) => bankDaysSince(x.day, day, new Set()) >= 2).reduce((a, x) => a + x.rupees, 0), charge = Math.round(came * 0.015);
  if (came) await as(manager, (c) => enterCardReceipt(c, { day, rupees: came - charge, charge, bankId: cardBank }));
}
/** The morning: the message to the supplier, with an order when a fuel is low. The one of the last day is still to be sent. */
async function messageDay() {
  const draft = await messageDraft({ sql: db, user: manager, now });
  if (draft) await as(manager, (c) => saveMessage(c, { dayId: draft.dayId, ...Object.fromEntries(draft.products.map((p) => [`order-${p.code}`, p.litres ?? ''])), bowser: draft.bowser || 'LX-0000', deliveryDay: draft.deliveryDay }));
}
/** The evening: what was spent and borrowed */
async function moneyDay(day: string, d: number) {
  for (const [n, type, rupees, more] of SPENT) if (n === d) await as(manager, (c) => enterExpense(c, { typeId: types[type], rupees, day, method: 'cash', ...more }));
  for (const [n, lender, kind, rupees, method, due] of LOANS) if (n === d) await as(manager, (c) => enterLoanMove(c, lenders[lender], { kind, day, rupees, method, bankId: bank, dueOn: due ? addDays(asOf, due) : '' }));
  if (d === 16) await as(manager, (c) => enterMove(c, { kind: 'owner_out', day, rupees: 25000 }));
  // The refreshment money of the last day is still to be ticked off
  const [first] = d < DAYS ? await refreshmentsToEnter({ sql: db, user: manager, now }) : [];
  if (first) await as(manager, (c) => enterRefreshments(c, { [`day-${first.day}`]: 'on' }));
}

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
        await as(manager, (c) => enterExpense(c, { typeId: types['Unloading fuel'], rupees: 400, day, method: 'cash' }));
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
    events.push({ minute: minutesOf(s.starts) + 30 + Math.floor(random() * 180), run: () => as(worker(s, day), (c) => addSlip(c, { place: `${day}_${keyOf(s.pumpId, s.id)}_${x.fuelId}`, customerId: ids.get(x.name), vehicle, noPlate: vehicle ? '' : 'on', receiver: DRIVERS[slipNo % DRIVERS.length], slipNo: String(slipNo++), litres })) });
  }
  // A three-wheeler takes fuel in the morning, and pays the evening operator of the same pump
  const [morning, evening] = shifts.filter((y) => y.pumpId === 1), amount = 500 * (1 + Math.floor(random() * 4));
  let sameDay = 0;
  events.push({ minute: minutesOf(morning.starts) + 95, run: async () => { sameDay = (await as(worker(morning, day), (c) => addSlip(c, { place: `${day}_${keyOf(1, morning.id)}_1`, person: DRIVERS[d % DRIVERS.length], vehicle: `ABC-00${10 + (d % 7)}`, rupees: amount }, true))).id; } });
  events.push({ minute: minutesOf(evening.starts) + 150, run: () => as(worker(evening, day), (c) => paySameDay(c, sameDay, { method: 'cash', into: `${day}_${keyOf(1, evening.id)}` })) });
  // On the last day one credit slip turns up only after closing
  const first3 = shifts.find((x) => x.pumpId === 3)!;
  // The money comes in a few minutes after the readings, and the manager counts it. Now and then it is out by more than the limit.
  for (const s of shifts.filter((x, i) => shifts.findIndex((y) => y.ends === x.ends && worker(y, day) === worker(x, day)) === i)) {
    const keys = shifts.filter((x) => x.ends === s.ends && worker(x, day) === worker(s, day)).map((x) => keyOf(x.pumpId, x.id)), who = worker(s, day);
    events.push({ minute: minutesOf(s.ends) + 8, run: async () => {
      const today = (await openDay(db))!, due = (await openMoney(db, today, now)).checks.filter((c) => keys.includes(c.keys[0])).reduce((a, c) => a + c.due! - c.credit, 0);
      const large = random() < 0.03, forgot = d === DAYS && keys.includes(keyOf(3, first3.id)), off = (large ? -Math.round(150 + random() * 300) : Math.round(random() * 60 - 35)) - (forgot ? FORGOTTEN * 390 : 0), card = Math.round(due * (0.15 + random() * 0.15)), cash = Math.round(due - card + off);
      await as(who, (c) => enterMoney(c, { dayId: today.id, cash, card, ...Object.fromEntries(keys.map((k) => [`shift-${k}`, 'on'])) }));
      now = at(day, clockTime(minutesOf(s.ends) + 14));
      const [{ id }] = await db.query<{ id: number }>('select max(id)::int as id from handover');
      await as(manager, (c) => countMoney(c, id, { cash, card, note: forgot ? 'Counted twice. A credit slip may be missing.' : large ? 'Counted twice. The operator thinks a customer drove off.' : '' }));
    } });
  }
  events.push({ minute: 7 * 60 + 40, run: messageDay }, { minute: 10 * 60, run: () => bankDay(day) });
  for (const e of events.sort((a, b) => a.minute - b.minute)) { now = at(day, clockTime(e.minute)); await e.run(); }
  for (const n of Object.keys(meters).map(Number)) meters[n] = meterAt(n, 24 * 60);
  await staffDay(day);
  now = at(day, '21:55');
  await moneyDay(day, d);
  now = at(day, '22:05');
  await as(manager, (c) => saveWater(c, { 'water-1': round1(random()), 'water-2': round1(random()) }));
  await as(manager, async (c) => closeDay(c, (await openDay(c.sql))!.id));
  // The manager counts the cash every Sunday. Once it is out by more than the limit.
  if (sunday(day)) await as(manager, async (c) => enterCount(c, { day, rupees: (await cashNow(c))!.inHand - (d > DAYS - 7 ? 370 : 20), note: d > DAYS - 7 ? 'Counted twice. Nothing was found.' : '' }));
  // Each customer gets a bill when their days are over, and pays it 5 days later. The Rice Mill does not.
  const list = await accounts({ sql: db, user: manager, now });
  if (list.some((a) => a.billUpTo)) await as(manager, (c) => makeDueBills(c));
  for (const a of list.filter((x) => x.name !== 'Sample Rice Mill')) for (const b of a.bills) {
    if (b.left > 0 && daysBetween(dayOf(b.madeAt), day) === 5) await as(manager, (c) => enterPayment(c, a.id, { what: `bill-${b.id}`, rupees: b.left, paidOn: day, ...(a.name === 'Sample Transport' ? { method: 'cheque', reference: '004512' } : { method: 'bank' }) }));
  }
  if (d === DAYS - 2) await as(owner, (c) => markShortagesSeen(c, day));
  if (d === DAYS - 4) await as(owner, async (c) => { await markExpensesSeen(c, 2 ** 31 - 1); await markCountsSeen(c, 2 ** 31 - 1); });
  if (d === DAYS) await as(manager, (c) => enterLateSlip(c, { place: `${day}_${keyOf(3, first3.id)}_2`, customerId: ids.get('Sample Transport'), vehicle: 'LX-0002', receiver: 'Second Driver', slipNo: String(slipNo++), litres: FORGOTTEN, reason: 'The slip was found in the drawer' }));
  const low = new Set((await openAlerts(db)).map((a) => a.tankId));
  for (const l of await tankLevels({ sql: db, now })) if (low.has(l.tank.id) && !due[l.tank.id]) {
    due[l.tank.id] = l.check.arrives;
    // Fuel is paid for before it comes
    await as(manager, (c) => paySupplier(c, { day, rupees: l.tank.orderLitres * costs[l.tank.id], bankId: bank, reference: `F-${700 + d}${l.tank.id}` }));
  }
}
// Today: next week has no plan yet, and one advance waits for the owner
now = at(today, '00:30');
await as(manager, (c) => enterAdvance(c, { staffId: staff['Third Operator'], rupees: 45000, givenOn: today, note: 'Medicine' }));
await db.close();
console.log(`Added ${daysBetween(asOf, today) - 1} sample days. Sign in as owner, manager or operator with the password ${password}`);
