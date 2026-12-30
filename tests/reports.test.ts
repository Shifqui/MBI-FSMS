import { beforeEach, describe, expect, it } from 'vitest';
import { forecast, fuelCosts, loads, partOfSalaries, type TankDay } from '@/domain/report';
import { addDays, daysBetween } from '@/domain/time';
import { addCustomer } from '@/server/accounts';
import { addBank, listBanks } from '@/server/banks';
import { cashNow, enterCardReceipt, enterCount } from '@/server/cash';
import { adjustStock, closeDay } from '@/server/closing';
import { dailyReport } from '@/server/daily-report';
import { enterDelivery } from '@/server/deliveries';
import { addTypes, changeType, enterExpense, expenseMonth, listTypes } from '@/server/expenses';
import { enterMoney } from '@/server/handovers';
import { openMoney, setPrice } from '@/server/money';
import { periodReport } from '@/server/period-report';
import { addExtra, salaryCost } from '@/server/salaries';
import { addSlip, paySameDay, TO_MANAGER } from '@/server/slips';
import { addPerson, setPay } from '@/server/staff';
import { openDay, setStartCost, startStation } from '@/server/station';
import { delivery, newStation, readAll, refused, START, start, withoutShifts, type World } from './helpers';

const tank = (day: string, opening: number, sold: number, came: TankDay['came'] = [], adjusted = 0): TankDay => ({ day, opening, sold, adjusted, came });

describe('loads and shares', () => {
  it('counts loads with one decimal (B4)', () => {
    expect([loads(6600, 6600), loads(49680, 6600), loads(3000, 6600), loads(0, 6600), loads(9_999_999, 6600)]).toEqual(['1.0', '7.5', '0.5', '0.0', '1,515.2']);
  });

  it('spreads salaries over the days of a month (B7)', () => {
    expect(partOfSalaries('2026-11-01', '2026-11-16', '2026-12-10', '2026-12-10')).toEqual({ month: 0.5, soFar: 0.5 });
    // 5 of 31 days, and 5 of the 10 days so far
    expect(partOfSalaries('2026-12-01', '2026-12-06', '2026-12-10', '2026-12-10')).toEqual({ month: 5 / 31, soFar: 0.5 });
    expect(partOfSalaries('2026-12-01', '2026-12-01', '2026-12-31', '2027-01-05')).toEqual({ month: 1, soFar: 1 });
  });

  it('adds a usual day for each day that is left, at the price of that day (B10)', () => {
    expect(forecast({ litres: 1000, rupees: 400000 }, 100, [400, 400, 410])).toEqual({ litres: 1300, rupees: 521000 });
    expect(forecast({ litres: 1000, rupees: 400000 }, 100, [])).toEqual({ litres: 1000, rupees: 400000 });
  });
});

describe('the cost of the fuel that was sold (B6)', () => {
  it('counts the oldest fuel as sold first', () => {
    expect(fuelCosts([tank('1', 5000, 3000), tank('2', 2000, 3000, [{ litres: 6600, cost: 400 }]), tank('3', 5600, 1000)], 390)).toEqual([
      { day: '1', sold: 1_170_000, adjusted: 0 }, { day: '2', sold: 2000 * 390 + 1000 * 400, adjusted: 0 }, { day: '3', sold: 400_000, adjusted: 0 },
    ]);
  });

  it('counts the starting fuel like the first delivery when its cost is not known', () => {
    expect(fuelCosts([tank('1', 5000, 1000), tank('2', 4000, 0, [{ litres: 100, cost: 401.5 }])], null)![0].sold).toBe(401_500);
    expect(fuelCosts([tank('1', 5000, 1000)], null)).toBeNull();
  });

  it('counts fuel that should not have been there at the last cost, and takes it off the next delivery', () => {
    // 150 L sold out of 100 L. The 50 L come off the 200 L of the next day.
    const days = fuelCosts([tank('1', 100, 150), tank('2', -50, 150, [{ litres: 200, cost: 20 }]), tank('3', 0, 10)], 10)!;
    expect(days.map((d) => d.sold)).toEqual([1500, 3000, 200]);
  });

  it('counts stock adjustments apart from the sales', () => {
    const days = fuelCosts([tank('1', 100, 10, [], -20), tank('2', 70, 0, [{ litres: 100, cost: 12 }], 5)], 10)!;
    expect(days).toEqual([{ day: '1', sold: 100, adjusted: 200 }, { day: '2', sold: 0, adjusted: -60 }]);
  });
});

let w: World, bank = 0;
const D1 = '2026-12-01', D2 = '2026-12-02', meters = { petrol: 0, diesel: 0 };
const as = <T>(who: 'owner' | 'manager' | 'operator', run: Parameters<typeof w.as<T>>[1]) => w.as(w[who], run);
const report = (from?: unknown, to?: unknown) => as('owner', (c) => periodReport(c, from, to));
const typeId = async (name: string) => (await listTypes(w.db)).find((t) => t.name === name)!.id;
const spend = async (name: string, rupees: number, day = D1) => { const id = await typeId(name); return as('manager', (c) => enterExpense(c, { typeId: id, rupees, day, method: 'cash' })); };
/** Readings of all pumps for one day. All petrol comes from Pump 2 and all diesel from Pump 3. */
const read = async (day: string, petrol: number, diesel: number) => { w.clock(day, '21:00'); meters.petrol += petrol; meters.diesel += diesel; await readAll(w, 1000, 2000, 3000 + meters.petrol, 4000 + meters.diesel); };
/** One operator hands over everything, and the day is closed. off: below zero is short. */
const finish = async (off = 0, card = 0) => {
  const day = (await openDay(w.db))!, money = await openMoney(w.db, day, w.now), due = money.checks.reduce((a, c) => a + c.due! - c.credit, 0), handover = { dayId: day.id, operatorId: w.operator.id, cash: due - card + off, card, note: 'Counted twice', ...Object.fromEntries(money.ready.map((r) => [`shift-${r.key}`, 'on'])) };
  await as('manager', (c) => enterMoney(c, handover));
  await as('manager', (c) => closeDay(c, day.id));
};

beforeEach(async () => {
  w = await newStation();
  meters.petrol = meters.diesel = 0;
  await start(w);
  await withoutShifts(w);
  await as('manager', (c) => addBank(c, { name: 'Sample Bank' }));
  bank = (await listBanks(w.db))[0].id;
});

/** 1 December: 3,000 L of petrol and 500 L of diesel, Rs 150 short. 2 December: a delivery of petrol at Rs 400, and the same sales. */
async function twoDays() {
  await as('owner', (c) => setStartCost(c, 1, '390'));
  await as('owner', (c) => setStartCost(c, 2, '280'));
  await read(D1, 3000, 500);
  await finish(-150, 200000);
  w.clock(D2, '06:00');
  await as('manager', (c) => enterDelivery(c, { ...delivery({ arrivedAt: `${D2}T06:00` }), 'nozzle-1': 1000, 'nozzle-3': 3000 + meters.petrol }));
  await read(D2, 3000, 500);
  await finish();
}

describe('the report of a period', () => {
  it('works out the sales, the cost of the fuel and the profit (B3, B6 to B8)', async () => {
    expect(await report()).toBeNull();
    // Someone with Rs 31,000 a month, whose account is the one that was short
    const { id } = await as('manager', (c) => addPerson(c, { name: 'Pumper', job: 'Pumper', works: 'pumps', userId: w.operator.id, startedOn: '2026-01-01', epfNo: '' }));
    await as('owner', (c) => setPay(c, id, { from: '2026-12-01', kind: 'month', rupees: 31000, epf: 'no', leaveDays: 0 }));
    await as('manager', (c) => addTypes(c, { names: 'Income tax' }));
    const tax = await typeId('Income tax');
    await as('owner', (c) => changeType(c, tax, { name: 'Income tax', active: 'on', inProfit: 'no' }));
    await twoDays();
    await as('manager', (c) => enterCount(c, { day: '2026-11-30', rupees: 0 }));
    await spend('Electricity', 1200);
    await spend('Income tax', 500);
    await as('manager', (c) => enterCardReceipt(c, { day: D2, rupees: 100000, charge: 100, bankId: bank }));
    await as('manager', async (c) => enterCount(c, { day: D2, rupees: (await cashNow(c))!.inHand - 50 }));

    const r = (await report())!;
    expect(r).toMatchObject({ from: D1, to: D2, first: D1, last: D2, months: ['2026-12-01'], days: 2, without: 0, byMonth: false });
    expect(r.total).toEqual({ key: 'total', litres: { 1: 6000, 2: 1000 }, sales: 2_700_000, cash: 2_499_850, card: 200_000, credit: 0, later: 0, difference: -150 });
    expect(r.lines.map((l) => [l.key, l.sales, l.card, l.difference])).toEqual([[D1, 1_350_000, 200_000, -150], [D2, 1_350_000, 0, 0]]);
    expect(r.fuels).toEqual([
      { id: 1, name: 'Petrol 92', orderLitres: 6600, litres: 6000, rupees: 2_400_000, creditLitres: 0, creditRupees: 0, cost: 5000 * 390 + 1000 * 400 },
      { id: 2, name: 'Auto Diesel', orderLitres: 6600, litres: 1000, rupees: 300_000, creditLitres: 0, creditRupees: 0, cost: 280_000 },
    ]);
    // 2 of the 31 days of a salary. What the operator was short comes off that salary, so it costs the station nothing.
    expect(r.profit).toEqual({
      fuel: 2_630_000, adjusted: 0, earned: 70_000, salaries: 2000, notSent: ['2026-12-01'], costs: [{ name: 'Electricity', rupees: 1200 }], expenses: 1200, cardCharges: 100, short: -150, takenOff: 150, cashOut: -50,
      profit: 70_000 - 2000 - 1200 - 100 - 150 + 150 - 50, apart: [{ name: 'Income tax', rupees: 500 }], left: 66_150, guessed: [],
    });

    // One day alone: 2,000 L of the starting fuel were left, and the rest came with the delivery
    const second = (await report(D2, D2))!;
    expect(second.fuels[0].cost).toBe(2000 * 390 + 1000 * 400);
    expect(second.profit).toMatchObject({ salaries: 1000, expenses: 0, apart: [], cardCharges: 100, short: 0, takenOff: 0, cashOut: -50 });
  });

  it('shows no profit while the cost of a fuel is not known, and says what it guessed (B6)', async () => {
    await read(D1, 100, 100);
    await finish();
    expect((await report())!.profit).toMatchObject({ fuel: null, earned: null, profit: null, left: null });
    await as('owner', (c) => setStartCost(c, 2, 280));
    expect((await report())!.profit.profit).toBeNull();
    w.clock(D2, '10:00');
    await as('manager', (c) => enterDelivery(c, { ...delivery({ arrivedAt: `${D2}T09:00`, litres: 3000, cost: 401 }), 'nozzle-1': 1000, 'nozzle-3': 3100 }));
    expect((await report())!.profit).toMatchObject({ fuel: 100 * 401 + 100 * 280, guessed: ['Petrol 92, Tank 1'] });
    expect((await refused(as('owner', (c) => setStartCost(c, 1, '0')))).fields).toHaveProperty('cost');
    await as('owner', (c) => setStartCost(c, 1, 395.5));
    expect((await report())!.profit).toMatchObject({ fuel: 100 * 395.5 + 100 * 280, guessed: [] });
  });

  it('takes the cost of fuel that an adjustment took out off the profit (B6)', async () => {
    for (const [id, cost] of [[1, 390], [2, 280]]) await as('owner', (c) => setStartCost(c, id, cost));
    w.clock(D1, '20:00');
    await as('manager', (c) => adjustStock(c, { tankId: 1, litres: 5, direction: 'out', kind: 'Spill', reason: 'Spilled' }));
    await read(D1, 100, 0);
    await finish();
    expect((await report())!.profit).toMatchObject({ fuel: 39_000, adjusted: 1950, earned: 1000, profit: 1000 - 1950 });
  });

  it('splits the sales by the way of paying (B5), and lists what customers owe (B9)', async () => {
    const { id: customerId } = await as('owner', (c) => addCustomer(c, { name: 'Customer', payDays: 7, oldBalance: 5000, limit: 100000 }));
    await as('owner', (c) => addCustomer(c, { name: 'Nobody', payDays: 7, oldBalance: '', limit: 1 }));
    w.clock(D1, '10:00');
    await as('manager', (c) => addSlip(c, { place: `${D1}_3-0_2`, customerId, vehicle: 'WP 1', receiver: 'Driver', slipNo: '1', litres: 40 }));
    const { id } = await as('manager', (c) => addSlip(c, { place: `${D1}_2-0_1`, person: 'Person', vehicle: 'ABC 1', litres: 5 }, true));
    await as('manager', (c) => paySameDay(c, id, { method: 'cash', into: TO_MANAGER }));
    await read(D1, 100, 100);
    await finish(0, 1000);
    const r = (await report())!;
    expect(r.total).toMatchObject({ sales: 70_000, cash: 70_000 - 12_000 - 2000 - 1000, card: 1000, credit: 12_000, later: 2000, difference: 0 });
    expect(r.fuels.map((f) => [f.creditLitres, f.creditRupees])).toEqual([[0, 0], [40, 12_000]]);
    expect(r.owed).toEqual([{ id: customerId, name: 'Customer', owed: 17_000 }]);
  });

  it('expects the rest of the month to go on like the last days (B10)', async () => {
    await as('manager', (c) => setPrice(c, { fuelId: 1, rupees: 410, from: '2026-12-20' }));
    await twoDays();
    const f = (await report())!.forecast!;
    // 17 days at Rs 400 and 12 at Rs 410
    expect(f).toMatchObject({ month: '2026-12-01', to: '2026-12-31', daysLeft: 29, days: 2, before: null });
    expect(f.fuels).toEqual([
      { id: 1, name: 'Petrol 92', orderLitres: 6600, soFar: 6000, perDay: 3000, litres: 93_000, rupees: 2_400_000 + 3000 * (17 * 400 + 12 * 410), before: 0 },
      { id: 2, name: 'Auto Diesel', orderLitres: 6600, soFar: 1000, perDay: 500, litres: 15_500, rupees: 300_000 + 500 * 29 * 300, before: 0 },
    ]);
    expect(f.rupees).toBe(f.fuels[0].rupees + f.fuels[1].rupees);
    // Only for a report that runs up to the last closed day
    expect((await report(D1, D1))!.forecast).toBeNull();
  });

  it('keeps to the days on record (B2)', async () => {
    await twoDays();
    const range = async (from?: unknown, to?: unknown) => { const r = (await report(from, to))!; return [r.from, r.to]; };
    expect(await range('2020-01-01', '2030-01-01')).toEqual([D1, D2]);
    expect(await range('x', ['y'])).toEqual([D1, D2]);
    expect(await range(D2, D1)).toEqual([D1, D1]);
    expect(await range(D2, D2)).toEqual([D2, D2]);
  });

  it('counts the station’s share of EPF and ETF as a cost (B7)', async () => {
    const DEC = '2026-12-01', { id } = await as('manager', (c) => addPerson(c, { name: 'Kamal', job: 'Accountant', works: 'day', userId: '', startedOn: '2026-01-01', epfNo: '1' }));
    await as('owner', (c) => setPay(c, id, { from: DEC, kind: 'month', rupees: 30000, epf: 'yes', leaveDays: 0 }));
    await as('manager', (c) => addExtra(c, { month: DEC, staffId: id, direction: 'plus', rupees: 1000, reason: 'Bonus' }));
    // 12% EPF and 3% ETF on top of the salary, and not on the bonus
    expect(await as('owner', (c) => salaryCost(c, DEC))).toEqual({ sent: false, byMonth: 30000 * 1.15 + 1000, byWork: 0 });
    await expect(as('operator', (c) => salaryCost(c, DEC))).rejects.toThrow();
  });
});

describe('long periods', () => {
  it('are shown month by month, and the forecast is compared with the month before (B2, B10)', async () => {
    w = await newStation('2026-09-30', '09:00');
    await as('manager', (c) => startStation(c, { asOf: '2026-09-29', values: { 'tank-1': '5000', 'tank-2': '5000', ...START } }));
    await withoutShifts(w);
    for (const fuelId of [1, 2]) await as('manager', (c) => setPrice(c, { fuelId, rupees: 100, from: '2026-09-30' }));
    meters.petrol = meters.diesel = 0;
    for (let day = '2026-09-30'; day <= '2026-12-02'; day = addDays(day, 1)) { await read(day, 10, 0); await finish(); }
    const r = (await report('2026-09-30'))!;
    expect(daysBetween(r.from, r.to)).toBe(63);
    expect(r).toMatchObject({ byMonth: true, days: 64, months: ['2026-12-01', '2026-11-01', '2026-10-01', '2026-09-01'], forecast: null });
    expect(r.lines.map((l) => [l.key, l.litres[1], l.sales])).toEqual([['2026-09-01', 10, 1000], ['2026-10-01', 310, 31000], ['2026-11-01', 300, 30000], ['2026-12-01', 20, 2000]]);
    const now = (await report())!;
    expect(now).toMatchObject({ from: '2026-12-01', byMonth: false, forecast: { days: 7, daysLeft: 29, before: '2026-11-01' } });
    expect(now.forecast!.fuels[0]).toMatchObject({ soFar: 20, perDay: 10, litres: 310, rupees: 31000, before: 300 });
  });
});

describe('the report of one day (B1)', () => {
  it('shows the sales, the money, the expenses and the tanks', async () => {
    expect(await as('manager', (c) => dailyReport(c, undefined))).toBeNull();
    await twoDays();
    await spend('Electricity', 1200);
    const r = (await as('manager', (c) => dailyReport(c, D1)))!;
    expect(r).toMatchObject({ day: D1, closedBy: 'Test Manager', before: null, after: D2, first: D1, last: D2, deliveries: [] });
    expect(r.money).toMatchObject({ sales: 1_350_000, cash: 1_149_850, card: 200_000, credit: 0, difference: -150 });
    expect(r.spent).toMatchObject({ rupees: 1200, list: [{ type: 'Electricity', rupees: 1200 }] });
    expect(r.tanks.map((t) => [t.fuel, t.opening, t.delivered, t.sold, t.book, t.capacity])).toEqual([['Petrol 92', 5000, 0, 3000, 2000, 9092], ['Auto Diesel', 5000, 0, 500, 4500, 9092]]);
    // Any other day gives the last closed one
    const last = (await as('manager', (c) => dailyReport(c, '2026-12-24')))!;
    expect(last).toMatchObject({ day: D2, before: D1, after: null, deliveries: [{ fuel: 'Petrol 92', litres: 6600, invoiceNo: 'A-1' }] });
    expect(last.tanks[0]).toMatchObject({ delivered: 6600, book: 5600 });
    // The manager sees it too, so what the fuel had cost and the profit are not in it
    expect(JSON.stringify(last)).not.toMatch(/"cost|"profit|"earned/);
  });
});

describe('who sees what', () => {
  it('keeps the profit from the manager, and every report from an operator (B1, B2)', async () => {
    await twoDays();
    const id = await typeId('Electricity');
    expect((await refused(as('manager', (c) => periodReport(c, D1, D2)))).message).toBeTruthy();
    expect((await refused(as('manager', (c) => setStartCost(c, 1, 1)))).message).toBeTruthy();
    for (const run of [() => as('operator', (c) => periodReport(c, D1, D2)), () => as('operator', (c) => dailyReport(c, D1)), () => as('operator', (c) => setStartCost(c, 1, 1))]) expect((await refused(run())).message).toBeTruthy();
    // Only the owner decides what counts as a cost (B8)
    await as('manager', (c) => changeType(c, id, { name: 'Electricity', active: 'on', inProfit: 'no' }));
    expect((await listTypes(w.db)).find((t) => t.id === id)!.inProfit).toBe(true);
    await as('owner', (c) => changeType(c, id, { name: 'Electricity', active: 'on', inProfit: 'no' }));
    expect((await listTypes(w.db)).find((t) => t.id === id)!.inProfit).toBe(false);
    // A form without the choice leaves it as it is
    await as('owner', (c) => changeType(c, id, { name: 'Electricity', active: 'on' }));
    expect((await listTypes(w.db)).find((t) => t.id === id)!.inProfit).toBe(false);
    await spend('Electricity', 700);
    expect((await as('manager', (c) => expenseMonth(c, D1))).rupees).toBe(700);
    expect((await report())!.profit).toMatchObject({ expenses: 0, apart: [{ name: 'Electricity', rupees: 700 }] });
  });
});
