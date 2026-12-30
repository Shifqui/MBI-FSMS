import { beforeEach, describe, expect, it } from 'vitest';
import { billUpTo, inWords, payOff, slipAmount, taxNumber, withoutVat } from '@/domain/credit';
import { settle, type Unit } from '@/domain/money';
import { account, accounts, addCustomer, cancelBill, cancelPayment, changeCustomer, customerChoices, enterPayment, findBill, makeBill, makeDueBills, payable, payments, setCreditLimit, setCustomerActive, setLetterhead, setOldBalance, statement } from '@/server/accounts';
import type { User } from '@/server/context';
import { askCorrection, correctionsToSee, enterLateSlip, markCorrectionsSeen, waitingCorrections } from '@/server/corrections';
import { countMoney, enterMoney } from '@/server/handovers';
import { closedMoney, openMoney, setPrice } from '@/server/money';
import { moneyReport } from '@/server/reports';
import { markShift, saveShift } from '@/server/shift-readings';
import { setShifts } from '@/server/shifts';
import { addSlip, correctSlip, latePlaces, moveToAccount, ownSlips, paySameDay, removeSlip, slipPlaces, takingPlaces, unbilledSlips, unpaidSameDay, unpaySameDay } from '@/server/slips';
import { closedDays, openDay } from '@/server/station';
import { cancelTaxInvoice, makeTaxInvoice, taxInvoiceOf } from '@/server/tax-invoices';
import { addUser } from '@/server/users';
import { close, newStation, refused, start, type World } from './helpers';

let w: World, second: User, abc: number, xyz: number;
// Petrol costs Rs 400 and diesel Rs 300. Shift 1 is Pump 1 in the morning, 3 is Pump 2 (petrol) and 5 is Pump 3 (diesel), both 7 to 11 AM.
const D1 = '2026-12-01', D2 = '2026-12-02', D3 = '2026-12-03';
beforeEach(async () => {
  w = await newStation();
  await start(w);
  second = await w.as(w.owner, (c) => addUser(c, { name: 'Second Operator', username: 'second', password: 'second-password', role: 'operator' }));
  abc = (await w.as(w.owner, (c) => addCustomer(c, { name: 'ABC Transport', limit: '50,000', payDays: 7 }))).id;
  xyz = (await w.as(w.manager, (c) => addCustomer(c, { name: 'XYZ Office', payDays: 30 }))).id;
});

const manager = (user = w.manager) => ({ sql: w.db, user, now: w.now });
let number = 100;
const PETROL = (day = D1) => `${day}_2-3_1`, DIESEL = (day = D1) => `${day}_3-5_2`;
const slip = (over: Record<string, unknown> = {}, who = w.operator) => w.as(who, (c) => addSlip(c, { place: PETROL(), customerId: abc, vehicle: 'wp  1234', receiver: 'Nimal', slipNo: String(number++), litres: 50, ...over }));
const today = (over: Record<string, unknown> = {}, who = w.operator) => w.as(who, (c) => addSlip(c, { place: PETROL(), person: 'Kamal', vehicle: 'ABC 1', litres: 5, ...over }, true));
const read = (shift: number, nozzle: number, value: number, who = w.operator, day = D1) => w.as(who, (c) => saveShift(c, shift, day, { [`nozzle-${nozzle}`]: value }));
const pay = async (cash: number, card = 0, who = w.operator, key = '2-3', over = {}) => { const { id } = (await openDay(w.db))!; return w.as(who, (c) => enterMoney(c, { dayId: id, cash, card, [`shift-${key}`]: 'on', ...over })); };
const restNotWorked = async (day: string, ...shifts: number[]) => { w.clock(day, '21:35'); for (const s of shifts) await w.as(w.manager, (c) => markShift(c, s, { why: 'not_worked' })); };
const owed = async (id = abc) => (await account(manager(), id))!.owed;
/** 1 December: Pump 2 sold 400 L of petrol, Rs 160,000, and 50 L of it, Rs 20,000, on credit */
const firstDay = async () => {
  w.clock(D1, '10:00'); const s = await slip();
  w.clock(D1, '11:05'); await read(3, 3, 3400); await pay(140000);
  const [{ id }] = await w.db.query<{ id: number }>('select max(id)::int as id from handover');
  await w.as(w.manager, (c) => countMoney(c, id, { cash: 140000, card: 0 }));
  await restNotWorked(D1, 1, 2, 4, 5, 6);
  await close(w);
  w.clock(D2, '09:00');
  return s;
};

describe('paying off (K8)', () => {
  const debts = (...list: number[]) => list.map((rupees, i) => ({ key: `b${i}`, rupees }));
  it('starts with the oldest amount, and keeps what is paid ahead', () => {
    expect(payOff(debts(100, 50.5, 20), [{ rupees: 120.25, key: null }])).toEqual({ left: [0, 30.25, 20], ahead: 0 });
    expect(payOff(debts(100, 50), [{ rupees: 100, key: null }, { rupees: 75, key: null }])).toEqual({ left: [0, 0], ahead: 25 });
    expect(payOff([], [{ rupees: 10, key: null }])).toEqual({ left: [], ahead: 10 });
  });
  it('pays the bill or the slip it was for first, and the rest goes to the oldest', () => {
    expect(payOff(debts(100, 50), [{ rupees: 60, key: 'b1' }])).toEqual({ left: [90, 0], ahead: 0 });
    expect(payOff(debts(100, 50), [{ rupees: 60, key: 'gone' }])).toEqual({ left: [40, 50], ahead: 0 });
    // Fuel that is not on a bill yet is only paid off by a payment for it
    const open = [...debts(100), { key: 's', rupees: 30, alone: true }];
    expect(payOff(open, [{ rupees: 120, key: null }])).toEqual({ left: [0, 30], ahead: 20 });
    expect(payOff(open, [{ rupees: 30, key: 's' }])).toEqual({ left: [100, 0], ahead: 0 });
  });
});

describe('litres or rupees (K2)', () => {
  it('work each other out with the price of the day', () => {
    expect(slipAmount(50, null, 400)).toEqual({ litres: 50, rupees: null });
    expect(slipAmount(null, 5000, 414)).toEqual({ litres: 12.08, rupees: 5000 });
    expect(slipAmount(12.08, 5000, 414)).toEqual({ litres: 12.08, rupees: 5000 });
    expect([slipAmount(13, 5000, 414), slipAmount(0, null, 414), slipAmount(null, 5000, null), slipAmount(null, 1, 414)]).toEqual(['different', 'empty', 'no price', 'empty']);
    expect(slipAmount(12, 5000, null)).toEqual({ litres: 12, rupees: 5000 });
  });
});

describe('the time for a bill (K6)', () => {
  it('comes when the days of the customer are over, or the month for a customer with a month', () => {
    expect([billUpTo(7, '2026-12-01', '2026-12-06'), billUpTo(7, '2026-12-01', '2026-12-07'), billUpTo(15, '2026-12-01', '2026-12-20')]).toEqual([null, '2026-12-07', '2026-12-20']);
    expect([billUpTo(30, '2026-12-01', '2026-12-30'), billUpTo(30, '2026-12-01', '2026-12-31'), billUpTo(30, '2026-11-20', '2026-12-10'), billUpTo(30, '2026-12-02', '2026-12-10')]).toEqual([null, '2026-12-31', '2026-11-30', null]);
    expect([billUpTo(7, undefined, '2026-12-01'), billUpTo(1, '2026-12-02', '2026-12-01'), billUpTo(1, '2026-12-01', '2026-12-01')]).toEqual([null, null, '2026-12-01']);
  });
});

describe('customers (K1, K10, K11)', () => {
  it('are added by the manager, and only the owner sets the limit', async () => {
    await refused(w.as(w.operator, (c) => addCustomer(c, { name: 'Friend', payDays: 7 })));
    expect((await refused(w.as(w.manager, (c) => addCustomer(c, { name: 'abc transport', payDays: 7 })))).fields.name).toContain('already in the list');
    // A limit typed by a manager is not taken over
    const { id, limit } = await w.as(w.manager, (c) => addCustomer(c, { name: 'Third', limit: 90000, oldBalance: '1,000', payDays: 15 }));
    expect([limit, await owed(id)]).toEqual([null, 1000]);
    await refused(w.as(w.manager, (c) => setCreditLimit(c, id, 5000)));
    await refused(w.as(w.manager, (c) => setOldBalance(c, id, 0, 'x')));
    await w.as(w.owner, (c) => setCreditLimit(c, id, 5000));
    await w.as(w.owner, (c) => setOldBalance(c, id, 1500, 'Forgot one bill'));
    const a = (await account(manager(), id))!;
    expect([a.limit, a.oldBalance, a.askFirst]).toEqual([5000, 1500, false]);
    await w.as(w.manager, (c) => changeCustomer(c, id, { name: 'Third Ltd', phone: '011', payDays: 7, vatNo: '123456789' }));
    const next = (await account(manager(), id))!;
    expect([next.name, next.payDays, next.vatNo]).toEqual(['Third Ltd', 7, '123456789']);
    expect((await refused(w.as(w.manager, (c) => changeCustomer(c, id, { name: 'Third Ltd', payDays: '' })))).fields.payDays).toBeTruthy();
    expect((await refused(w.as(w.manager, (c) => changeCustomer(c, id, { name: 'Third Ltd', payDays: 7, vatNo: '12' })))).fields.vatNo).toContain('9 digits');
  });

  it('show an operator only a name and whether to ask first', async () => {
    expect(await customerChoices(manager(w.operator))).toEqual([{ id: abc, name: 'ABC Transport', askFirst: false }, { id: xyz, name: 'XYZ Office', askFirst: true }]);
    await refused(accounts(manager(w.operator)));
    await refused(account(manager(w.operator), abc));
    await refused(payments(manager(w.operator), abc));
    await refused(findBill(manager(w.operator), 1));
    w.clock(D1, '10:00');
    await slip({ litres: 125 }); // Rs 50,000, so nothing is left of the limit
    expect((await customerChoices(manager(w.operator)))[0].askFirst).toBe(true);
    expect((await account(manager(), abc))!.over).toBe(false);
    await slip({ litres: '0.01' });
    expect((await account(manager(), abc))!.over).toBe(true);
  });

  it('are left out when their credit is stopped, and still owe', async () => {
    w.clock(D1, '10:00'); await slip();
    await w.as(w.manager, (c) => setCustomerActive(c, abc, false));
    expect((await customerChoices(manager(w.operator))).map((c) => c.id)).toEqual([xyz]);
    expect((await refused(slip())).fields.customerId).toBeTruthy();
    expect(await owed()).toBe(20000);
  });
});

describe('credit slips (K2, K4)', () => {
  it('can be entered for a shift that runs, with the price of the day', async () => {
    w.clock(D1, '04:30');
    expect(await slipPlaces(manager(w.operator))).toEqual([]);
    w.clock(D1, '10:00');
    expect((await slipPlaces(manager(w.operator))).map((p) => p.text)).toEqual(['Pump 2, 7:00 AM to 11:00 AM, Petrol 92', 'Pump 3, 7:00 AM to 11:00 AM, Auto Diesel', 'Pump 1, 5:00 AM to 1:30 PM, Petrol 92', 'Pump 1, 5:00 AM to 1:30 PM, Auto Diesel']);
    const s = await slip({ place: DIESEL(), litres: '33.33', slipNo: ' a 7 ' });
    expect([s.vehicle, s.slipNo, s.fuel, s.shift, s.rupees]).toEqual(['WP 1234', 'A 7', 'Auto Diesel', 'Pump 3, 7:00 AM to 11:00 AM', 9999]);
  });

  it('can be entered for the next day while the day before still waits to be closed', async () => {
    w.clock(D1, '11:05'); await read(3, 3, 3400);
    await restNotWorked(D1, 1, 2, 4, 5, 6);
    w.clock(D2, '08:00');
    expect((await slipPlaces(manager(w.operator))).map((p) => p.value)).toEqual([PETROL(), PETROL(D2), DIESEL(D2), `${D2}_1-1_1`, `${D2}_1-1_2`]);
    expect([(await slip({ place: PETROL(D2) })).day, (await slip({ place: PETROL() })).day]).toEqual([D2, D1]);
  });

  it('need every detail, and a number of the slip book counts once', async () => {
    w.clock(D1, '10:00');
    expect(Object.keys((await refused(slip({ place: '', customerId: '', vehicle: ' ', receiver: '', slipNo: '', litres: 0 }))).fields).sort()).toEqual(['customerId', 'litres', 'place', 'receiver', 'slipNo', 'vehicle']);
    expect((await refused(slip({ litres: 9500 }))).fields.litres).toContain('9,092');
    expect((await refused(slip({ litres: '', rupees: 3800000 }))).fields.rupees).toContain('9,092');
    expect((await refused(slip({ place: `${D1}_2-3_2` }))).fields.place).toBeTruthy(); // Pump 2 has no diesel
    await slip({ slipNo: 'B1' });
    expect((await refused(slip({ slipNo: 'b1', customerId: xyz }))).fields.slipNo).toBe('Slip B1 is already in, for ABC Transport on 1 Dec: 50.0 L of Petrol 92.');
  });

  it('are entered once for each fuel when the paper slip has petrol and diesel', async () => {
    w.clock(D1, '10:00');
    const petrol = await slip({ slipNo: 'T1' }), both = { slipNo: 'T1', place: DIESEL() };
    expect((await refused(slip({ ...both, customerId: xyz }))).fields.slipNo).toContain('already in, for ABC Transport');
    const diesel = await slip({ ...both, litres: 20 });
    expect((await unbilledSlips(w.db, abc)).map((x) => [x.slipNo, x.fuel])).toEqual([['T1', 'Petrol 92'], ['T1', 'Auto Diesel']]);
    expect((await refused(slip({ ...both, litres: 5 }))).fields.slipNo).toContain('20.0 L of Auto Diesel');
    // One of the two can be corrected, but not given to another customer
    const fix = (over: object) => w.as(w.manager, (c) => correctSlip(c, diesel.id, { slipNo: 'T1', customerId: abc, vehicle: petrol.vehicle, receiver: 'Nimal', litres: 25, reason: 'Typed wrong', ...over }));
    expect((await refused(fix({ customerId: xyz }))).fields.slipNo).toContain('already in');
    await fix({});
    expect((await unbilledSlips(w.db, abc)).map((x) => x.litres)).toEqual([50, 25]);
  });

  it('can be for a vehicle that has no number yet', async () => {
    w.clock(D1, '10:00');
    expect((await slip({ vehicle: '', noPlate: 'on' })).vehicle).toBeNull();
    expect((await refused(slip({ noPlate: 'on' }))).fields.vehicle).toContain('Leave this empty');
  });

  it('can be written in rupees, and then exactly that amount is owed', async () => {
    w.clock(D1, '10:00');
    const s = await slip({ litres: '', rupees: '5,000', place: DIESEL() });
    expect([s.litres, s.rupees, s.receiver]).toEqual([16.67, 5000, 'Nimal']);
    expect(await owed()).toBe(5000);
    expect((await refused(slip({ litres: 10, rupees: 5000 }))).fields.rupees).toContain('comes to Rs 4,000');
    await w.as(w.manager, (c) => correctSlip(c, s.id, { customerId: abc, vehicle: s.vehicle, receiver: 'Nimal', slipNo: s.slipNo, litres: 20, rupees: '', reason: 'Typed wrong' }));
    expect(await owed()).toBe(6000);
  });

  it('are taken out by the operator who entered them, until the money is handed over', async () => {
    w.clock(D1, '10:00'); const a = await slip(), b = await slip();
    expect((await refused(w.as(second, (c) => removeSlip(c, a.id, 'x')))).message).toContain('Someone else');
    await w.as(w.operator, (c) => removeSlip(c, a.id, 'Wrong litres'));
    expect((await ownSlips(manager(w.operator))).map((s) => [s.id, s.fixable])).toEqual([[b.id, true]]);
    w.clock(D1, '11:05'); await read(3, 3, 3400); await pay(140000);
    expect((await ownSlips(manager(w.operator)))[0].fixable).toBe(false);
    await refused(w.as(w.operator, (c) => removeSlip(c, b.id, 'x')));
    expect((await refused(slip())).fields.place).toContain('already in');
    await slip({}, w.manager);
    await expect(w.db.query('delete from credit_slip')).rejects.toThrow('records are kept');
  });

  it('are corrected by the manager, and the first entry stays on record', async () => {
    w.clock(D1, '10:00'); const s = await slip({ slipNo: 'C1' }), fix = (over: object, who = w.manager) => w.as(who, (c) => correctSlip(c, s.id, { customerId: abc, vehicle: s.vehicle, receiver: 'Nimal', slipNo: 'C1', litres: 50, reason: 'Typed wrong', ...over }));
    await refused(fix({ litres: 40 }, w.operator));
    expect((await refused(fix({}))).message).toContain('already on record');
    expect((await refused(fix({ litres: 40, reason: '' }))).fields.reason).toBeTruthy();
    await fix({ litres: 40, customerId: xyz });
    expect([await owed(), await owed(xyz)]).toEqual([0, 16000]);
    expect((await refused(fix({ litres: 30 }))).message).toContain('already been changed');
    expect((await w.db.query('select 1 from credit_slip')).length).toBe(2);
  });

  it('keep their shift from being marked as not worked, or from being taken off the day', async () => {
    w.clock(D1, '10:00'); await slip();
    w.clock(D1, '11:05');
    expect((await refused(w.as(w.manager, (c) => markShift(c, 3, { why: 'not_worked' })))).message).toContain('on credit');
    expect((await refused(w.as(w.manager, (c) => setShifts(c, 2, { from: D1, 'starts-1': '08:00', 'ends-1': '12:00' })))).message).toContain('already has an entry');
  });
});

describe('credit in the shift count (K3)', () => {
  it('is added to the money', () => {
    const unit = (key: string, due: number | null): Unit => ({ key, pumpId: Number(key[0]), ends: '11:00', due, sold: true });
    const [s] = settle([unit('2-3', 500), unit('3-5', 300)], [{ id: 1, keys: ['2-3', '3-5'], cash: 400, card: 100 }], new Map([['2-3', 250.5], ['3-5', 49.5]]));
    expect([s.received, s.credit, s.difference]).toEqual([500, 300, 0]);
  });

  it('so fuel on credit no longer shows as money short', async () => {
    w.clock(D1, '10:00'); await slip();
    w.clock(D1, '11:05'); await read(3, 3, 3400); await pay(100000, 39950);
    const m = await openMoney(w.db, (await openDay(w.db))!, w.now), [c] = m.checks.filter((x) => x.handovers.length);
    expect([c.due, c.received, c.credit, c.difference, c.slips.length, m.credit]).toEqual([160000, 139950, 20000, -50, 1, 20000]);
  });

  it('needs the money of a shift that sold everything on credit, also when its meters say nothing was sold', async () => {
    w.clock(D1, '10:00'); await slip({ litres: 400 });
    w.clock(D1, '11:05'); await read(3, 3, 3000);
    const m = await openMoney(w.db, (await openDay(w.db))!, w.now);
    expect(m.ready.map((r) => r.key)).toEqual(['2-3']);
    expect((await refused(pay(0, 0, w.manager, '2-3', { operatorId: w.operator.id }))).message).toContain('Rs 160,000 over');
  });

  it('stays in the figures of a closed day', async () => {
    await firstDay();
    const [d] = await closedMoney(manager(), await closedDays(w.db, 1)), r = (await moneyReport(manager(), 'week'))!;
    expect([d.sales, d.cash, d.credit, d.difference, r.credit, r.difference]).toEqual([160000, 140000, 20000, 0, 20000, 0]);
  });
});

describe('after the close (K4)', () => {
  it('the manager corrects the litres or takes a slip out alone, and the owner sees it', async () => {
    const s = await firstDay(), ask = (kind: 'credit_litres' | 'credit_cancel', subjectId: number, value?: number, who = w.manager) => w.as(who, (c) => askCorrection(c, { kind, subjectId, value, reason: 'The paper slip says so' }));
    expect((await refused(w.as(w.manager, (c) => correctSlip(c, s.id, { reason: 'x' })))).message).toContain('closed');
    await refused(ask('credit_litres', s.id, 0));
    await refused(ask('credit_litres', s.id, 40, w.operator));
    expect(await ask('credit_litres', s.id, 45.5)).toEqual({ waiting: false });
    expect([await owed(), await waitingCorrections(manager())]).toEqual([18200, []]);
    expect((await closedMoney(manager(), await closedDays(w.db, 1)))[0].difference).toBe(-1800);
    await ask('credit_cancel', (await unbilledSlips(w.db, abc))[0].id);
    expect(await owed()).toBe(0);
    const seen = await correctionsToSee(manager(w.owner));
    expect(seen.map((c) => [c.summary, c.by])).toEqual([[`Take out Slip ${s.slipNo} of ABC Transport, 1 Dec, WP 1234, Petrol 92: 45.5 L no longer on credit`, 'Test Manager'], [`Litres on Slip ${s.slipNo} of ABC Transport, 1 Dec, WP 1234, Petrol 92: 50.0 L to 45.5 L`, 'Test Manager']]);
    await refused(correctionsToSee(manager()));
    await w.as(w.owner, (c) => markCorrectionsSeen(c, seen[1].id));
    expect((await correctionsToSee(manager(w.owner))).map((c) => c.id)).toEqual([seen[0].id]);
  });

  it('a forgotten slip counts at once', async () => {
    await firstDay();
    const late = (slipNo: string, who = w.manager, over = {}) => w.as(who, (c) => enterLateSlip(c, { place: PETROL(), customerId: abc, vehicle: 'WP 9', receiver: 'Sunil', slipNo, litres: 10, reason: 'Found under the counter', ...over }));
    expect((await latePlaces(manager())).map((p) => p.text)).toEqual(['1 Dec, Pump 2, 7:00 AM to 11:00 AM, Petrol 92']);
    await refused(late('L1', w.operator));
    expect((await refused(late('L1', w.manager, { reason: '' }))).fields.reason).toBeTruthy();
    expect((await late('L1')).rupees).toBe(4000);
    expect(await owed()).toBe(24000);
    expect((await refused(late('L1'))).fields.slipNo).toContain('already in');
    expect((await closedMoney(manager(), await closedDays(w.db, 1)))[0].difference).toBe(4000);
    expect((await correctionsToSee(manager(w.owner))).map((c) => c.summary)).toEqual(['Forgotten: Slip L1 of ABC Transport, 1 Dec, WP 9, Petrol 92: 10.0 L on credit']);
    // What the owner enters needs no tick
    await late('L2', w.owner);
    expect((await correctionsToSee(manager(w.owner))).length).toBe(1);
  });
});

describe('people who pay the same day (K13)', () => {
  const paid = (id: number, over: Record<string, unknown> = {}, who = w.operator) => w.as(who, (c) => paySameDay(c, id, { method: 'cash', into: `${D1}_2-3`, ...over }));
  const checks = async () => (await openMoney(w.db, (await openDay(w.db))!, w.now));

  it('are no customers, and need a name but no slip from the book', async () => {
    w.clock(D1, '10:00');
    expect(Object.keys((await refused(today({ person: '', vehicle: '', litres: '' }))).fields).sort()).toEqual(['litres', 'person', 'vehicle']);
    const s = await today();
    expect([s.customerId, s.customer, s.slipNo, s.rupees, s.paid]).toEqual([null, 'Kamal', null, 2000, null]);
    expect((await unpaidSameDay(w.db)).map((x) => x.id)).toEqual([s.id]);
    expect((await accounts(manager())).map((a) => a.owed)).toEqual([0, 0]);
    expect((await unbilledSlips(w.db)).length).toBe(0);
  });

  it('pay the operator of the same shift, and it is part of that money', async () => {
    w.clock(D1, '10:00'); const s = await today();
    expect((await takingPlaces(manager(w.operator))).map((p) => p.text)).toEqual(['Pump 2, 7:00 AM to 11:00 AM', 'Pump 3, 7:00 AM to 11:00 AM', 'Pump 1, 5:00 AM to 1:30 PM']);
    expect(Object.keys((await refused(paid(s.id, { into: 'manager' }))).fields)).toEqual(['into']);
    expect(Object.keys((await refused(paid(s.id, { method: 'bank' }))).fields)).toEqual(['method']);
    expect(await paid(s.id)).toEqual({ name: 'Kamal', rupees: 2000 });
    expect((await refused(paid(s.id))).message).toContain('already paid');
    w.clock(D1, '11:05'); await read(3, 3, 3400); await pay(160000);
    const m = await checks(), [c] = m.checks.filter((x) => x.handovers.length);
    expect([c.difference, c.taken.map((t) => t.rupees), m.credit]).toEqual([0, [2000], 0]);
  });

  it('pay a later operator, whose money is then more than what that shift sold', async () => {
    w.clock(D1, '10:00'); const s = await today();
    w.clock(D1, '11:05'); await read(3, 3, 3400); await pay(158000);
    w.clock(D1, '17:00');
    await paid(s.id, { into: `${D1}_2-4` });
    w.clock(D1, '20:35'); await read(4, 3, 3500); await pay(42000, 0, w.operator, '2-4');
    const m = await checks();
    expect(m.checks.filter((x) => x.handovers.length).map((c) => [c.received, c.credit, c.difference])).toEqual([[158000, 2000, 0], [42000, -2000, 0]]);
    expect(m.credit).toBe(0);
    // Handed over, so only the manager can take the payment back
    await refused(w.as(w.operator, (c) => unpaySameDay(c, s.id, 'x')));
    await w.as(w.manager, (c) => unpaySameDay(c, s.id, 'Wrong person'));
    expect((await checks()).checks.find((c) => c.keys[0] === '2-4')!.difference).toBe(2000);
  });

  it('pay the manager, and then it stays out of the money of a shift', async () => {
    w.clock(D1, '10:00'); const s = await today();
    await paid(s.id, { method: 'bank', into: 'manager' }, w.manager);
    w.clock(D1, '11:05'); await read(3, 3, 3400); await pay(158000);
    expect((await checks()).checks.find((x) => x.handovers.length)!.difference).toBe(0);
    expect((await refused(w.as(w.manager, (c) => removeSlip(c, s.id, 'x')))).message).toContain('already paid');
  });

  it('keep the day open until they pay or are put on an account', async () => {
    w.clock(D1, '10:00'); const a = await today(), b = await today({ person: 'Saman', litres: '', rupees: 1000 });
    w.clock(D1, '11:05'); await read(3, 3, 3400); await pay(157000);
    const [{ id }] = await w.db.query<{ id: number }>('select max(id)::int as id from handover');
    await w.as(w.manager, (c) => countMoney(c, id, { cash: 157000, card: 0 }));
    await restNotWorked(D1, 1, 2, 4, 5, 6);
    expect((await refused(close(w))).message).toContain('Not paid yet by Kamal, Saman');
    await paid(a.id, { into: 'manager' }, w.manager);
    await refused(w.as(w.operator, (c) => moveToAccount(c, b.id, { customerId: abc, slipNo: 'M1', receiver: 'Saman' })));
    expect(Object.keys((await refused(w.as(w.manager, (c) => moveToAccount(c, b.id, {})))).fields).sort()).toEqual(['customerId', 'receiver', 'slipNo']);
    const moved = await w.as(w.manager, (c) => moveToAccount(c, b.id, { customerId: abc, slipNo: 'M1', receiver: 'Saman' }));
    expect([moved.customer, moved.rupees, await owed()]).toEqual(['ABC Transport', 1000, 1000]);
    await close(w);
    expect((await closedMoney(manager(), await closedDays(w.db, 1)))[0].difference).toBe(0);
    expect((await refused(w.as(w.manager, (c) => unpaySameDay(c, a.id, 'x')))).message).toContain('closed');
  });

  it('keep the shift that took their money from being marked as not worked', async () => {
    w.clock(D1, '10:00'); const s = await today(); await paid(s.id, { into: `${D1}_3-5` });
    w.clock(D1, '11:05');
    expect((await refused(w.as(w.manager, (c) => markShift(c, 5, { why: 'not_worked' })))).message).toContain('paid for earlier fuel');
  });
});

describe('bills (K6, K7)', () => {
  const bill = (slips: number[], id = abc) => w.as(w.manager, (c) => makeBill(c, id, Object.fromEntries(slips.map((s) => [`slip-${s}`, 'on']))));

  it('are made for the customers whose days are over, with every slip of the closed days', async () => {
    await firstDay();
    expect((await refused(w.as(w.manager, (c) => makeDueBills(c)))).message).toContain('not time for a bill');
    await w.as(w.manager, (c) => changeCustomer(c, abc, { name: 'ABC Transport', payDays: 1 }));
    w.clock(D2, '10:00'); await slip({ place: PETROL(D2) }); await slip({ place: PETROL(D2), customerId: xyz });
    await refused(w.as(w.operator, (c) => makeDueBills(c)));
    const { ids } = await w.as(w.manager, (c) => makeDueBills(c)), found = (await findBill(manager(), ids[0]))!;
    expect(ids.length).toBe(1);
    expect([found.bill.rupees, found.bill.left, found.bill.from, found.bill.upTo, found.bill.dueOn, found.slips.length, found.customer.notBilled]).toEqual([20000, 20000, D1, D1, D3, 1, 20000]);
    expect(await owed()).toBe(40000);
  });

  it('can be made for chosen slips at any time, also of today', async () => {
    const a = await firstDay();
    w.clock(D2, '10:00'); const b = await slip({ place: PETROL(D2), litres: 10 }), other = await slip({ place: PETROL(D2), customerId: xyz });
    expect((await refused(bill([]))).fields.slips).toBeTruthy();
    await refused(bill([other.id]));
    const found = (await findBill(manager(), await bill([b.id])))!;
    expect([found.bill.rupees, found.bill.from, found.bill.dueOn, found.customer.open.map((s) => s.id)]).toEqual([4000, D2, '2026-12-09', [a.id]]);
    await refused(bill([b.id]));
    expect((await refused(w.as(w.manager, (c) => removeSlip(c, b.id, 'x')))).message).toContain('Take that bill out first');
  });

  it('keep their slips and prices as they are until they are taken out', async () => {
    const s = await firstDay(), id = await bill([s.id]);
    expect((await refused(w.as(w.owner, (c) => askCorrection(c, { kind: 'credit_litres', subjectId: s.id, value: 45, reason: 'x' })))).message).toContain(`on bill ${id}`);
    expect((await refused(w.as(w.owner, (c) => setPrice(c, { fuelId: 1, rupees: 390, from: D1 })))).message).toContain(`Bill ${id} was made with the old price`);
    await w.as(w.owner, (c) => setPrice(c, { fuelId: 1, rupees: 410, from: D2 }));
    await w.as(w.owner, (c) => setPrice(c, { fuelId: 2, rupees: 290, from: D1 }));
    expect(await w.as(w.manager, (c) => cancelBill(c, id, 'Wrong price'))).toBe(abc);
    expect(await findBill(manager(), id)).toBeNull();
    await w.as(w.owner, (c) => setPrice(c, { fuelId: 1, rupees: 390, from: D1 }));
    const next = await bill([s.id]);
    expect([next > id, (await findBill(manager(), next))!.bill.rupees]).toEqual([true, 19500]);
  });
});

describe('payments (K8, K9)', () => {
  const payIn = (over: Record<string, unknown> = {}, id = abc, who = w.manager) => w.as(who, (c) => enterPayment(c, id, { rupees: 5000, method: 'cash', paidOn: D2, ...over }));
  const bill = (...slips: number[]) => w.as(w.manager, (c) => makeBill(c, abc, Object.fromEntries(slips.map((s) => [`slip-${s}`, 'on']))));

  it('pay off the old balance, then the oldest bill, and can be paid ahead', async () => {
    await w.as(w.owner, (c) => setOldBalance(c, abc, 3000, 'From the book'));
    await bill((await firstDay()).id);
    expect(await payIn()).toEqual({ name: 'ABC Transport', rupees: 5000, owed: 18000 });
    let a = (await account(manager(), abc))!;
    expect([a.oldLeft, a.bills[0].left, a.late]).toEqual([0, 18000, 0]);
    w.clock('2026-12-10', '09:00');
    a = (await account(manager(), abc))!;
    expect([a.bills[0].late, a.late]).toEqual([true, 18000]);
    expect((await payIn({ rupees: 20000, method: 'bank' })).owed).toBe(-2000);
    a = (await account(manager(), abc))!;
    expect([a.late, a.ahead]).toEqual([0, 2000]);
  });

  it('can be for one bill or one slip, which stays paid when it gets on a bill', async () => {
    const s = await firstDay();
    w.clock(D2, '10:00'); const b = await slip({ place: PETROL(D2), litres: 10 }), first = await bill(s.id);
    expect(payable((await account(manager(), abc))!).map((x) => x.value)).toEqual([`bill-${first}`, `slip-${b.id}`]);
    await payIn({ what: `slip-${b.id}`, rupees: 4000 });
    let a = (await account(manager(), abc))!;
    expect([a.bills[0].left, a.open[0].left, a.notBilled, a.owed, a.billUpTo]).toEqual([20000, 0, 0, 20000, null]);
    expect((await payments(manager(), abc))[0].what).toBe(`Slip ${b.slipNo}`);
    expect((await refused(payIn({ what: `slip-${b.id}` }))).fields.what).toContain('already paid');
    // A correction of the slip takes its payment along
    await w.as(w.manager, (c) => correctSlip(c, b.id, { customerId: abc, vehicle: b.vehicle, receiver: 'Nimal', slipNo: b.slipNo, litres: 12, reason: 'Typed wrong' }));
    a = (await account(manager(), abc))!;
    expect([a.open[0].left, a.bills[0].left]).toEqual([800, 20000]);
    const second = await bill(a.open[0].id);
    await payIn({ what: `bill-${second}`, rupees: 1000 });
    a = (await account(manager(), abc))!;
    expect(a.bills.map((x) => x.left)).toEqual([19800, 0]);
  });

  it('need an amount, a way of paying and a day that has come', async () => {
    w.clock(D2, '09:00');
    await refused(payIn({}, abc, w.operator));
    expect(Object.keys((await refused(payIn({ rupees: '', method: 'gold', paidOn: D3 }))).fields).sort()).toEqual(['method', 'paidOn', 'rupees']);
    expect((await refused(payIn({ method: 'cheque' }))).fields.reference).toBeTruthy();
    expect((await refused(payIn({ method: 'toString' }))).fields.method).toBeTruthy();
  });

  it('are taken out by the manager on the same day, and later only by the owner', async () => {
    w.clock(D2, '09:00'); await payIn({ method: 'cheque', reference: '000123' }); await payIn();
    const [b, a] = await payments(manager(), abc);
    await w.as(w.manager, (c) => cancelPayment(c, b.id, 'Entered twice'));
    w.clock(D3, '09:00');
    expect((await refused(w.as(w.manager, (c) => cancelPayment(c, a.id, 'The cheque came back')))).message).toContain('Only the owner');
    await w.as(w.owner, (c) => cancelPayment(c, a.id, 'The cheque came back'));
    expect([await payments(manager(), abc), await owed()]).toEqual([[], 0]);
  });
});

describe('tax invoices (K15)', () => {
  it('take the VAT out of the price, and add up to the bill', () => {
    const { lines, net, vat, total } = withoutVat([{ fuel: 'Petrol 92', litres: 50, price: 414, rupees: 20700 }, { fuel: 'Petrol 92', litres: 12.08, price: 414, rupees: 5000 }, { fuel: 'Auto Diesel', litres: 10, price: 390, rupees: 3900 }], 18);
    expect(lines).toEqual([{ fuel: 'Petrol 92', litres: 62.08, price: 350.85, rupees: 21779.66 }, { fuel: 'Auto Diesel', litres: 10, price: 330.51, rupees: 3305.08 }]);
    expect([net, vat, total]).toEqual([25084.74, 4515.26, 29600]);
    expect(taxNumber('2026-07-01', 'BR03', 1)).toBe('26JUL_BR03_0001');
    // The total stays exact, also when the rounded unit price times the litres is a little less
    expect(withoutVat([{ fuel: 'Auto Diesel', litres: 3000.5, price: 382, rupees: 1146191 }], 18)).toEqual({ lines: [{ fuel: 'Auto Diesel', litres: 3000.5, price: 323.73, rupees: 971348.31 }], net: 971348.31, vat: 174842.69, total: 1146191 });
    // A bill has the same lines at the pump price
    expect(withoutVat([{ fuel: 'Petrol 92', litres: 10, price: 414, rupees: 4140 }, { fuel: 'Petrol 92', litres: 12.08, price: 414, rupees: 5000 }], 0)).toEqual({ lines: [{ fuel: 'Petrol 92', litres: 22.08, price: 414, rupees: 9140 }], net: 9140, vat: 0, total: 9140 });
    expect([inWords(1146191), inWords(20015.5), inWords(0.05)]).toEqual(['Rupees One Million One Hundred Forty Six Thousand One Hundred Ninety One Only', 'Rupees Twenty Thousand Fifteen and Cents Fifty Only', 'Rupees Zero and Cents Five Only']);
  });

  it('are made from a bill once both VAT numbers and addresses are known, and keep their number', async () => {
    const s = await firstDay(), id = await w.as(w.manager, (c) => makeBill(c, abc, { [`slip-${s.id}`]: 'on' })), make = (day: unknown = D1) => w.as(w.manager, (c) => makeTaxInvoice(c, id, day));
    expect((await refused(make())).message).toBe('Enter the VAT number and address of the station and the VAT number and address of ABC Transport first.');
    await refused(w.as(w.operator, (c) => setLetterhead(c, { address: 'x' })));
    expect((await refused(w.as(w.manager, (c) => setLetterhead(c, { invoiceCode: 'A-1' })))).fields.invoiceCode).toBeTruthy();
    await w.as(w.manager, (c) => setLetterhead(c, { name: 'Main Street Filling Station', address: '1 Main Street', phone: '', vatNo: '111111111-7000', lastInvoice: '14', supplyPlace: 'Sample Town' }));
    expect((await refused(w.as(w.manager, (c) => setLetterhead(c, { lastInvoice: '26SEP_MBI_0014' })))).fields.lastInvoice).toBeTruthy();
    await w.as(w.manager, (c) => changeCustomer(c, abc, { name: 'ABC Transport', payDays: 7, address: '2 Side Road', phone: '000 1', vatNo: '222222222' }));
    for (const day of ['', '2026-11-30', '2099-01-01']) expect((await refused(make(day))).fields.day).toContain('from 1 Dec');
    expect(await make()).toBe('26DEC_MBI_0015');
    expect((await refused(make())).message).toContain('already has');
    // Later changes don't reach it
    await w.as(w.manager, (c) => changeCustomer(c, abc, { name: 'ABC', payDays: 7 }));
    const t = (await taxInvoiceOf(manager(), id))!;
    expect([t.day, t.from, t.to, t.place, t.seller.name]).toEqual([D1, D1, D1, 'Sample Town', 'Main Street Filling Station']);
    expect([t.buyer, t.seller.vatNo, t.sums.net, t.sums.vat, t.sums.total]).toEqual([{ name: 'ABC Transport', address: '2 Side Road', phone: '000 1', vatNo: '222222222' }, '111111111-7000', 16949.15, 3050.85, 20000]);
    expect((await refused(w.as(w.manager, (c) => cancelBill(c, id, 'x')))).message).toContain('26DEC_MBI_0015');
    await refused(w.as(w.manager, (c) => cancelTaxInvoice(c, t.id, 'x')));
    await w.as(w.owner, (c) => cancelTaxInvoice(c, t.id, 'Wrong name'));
    expect((await taxInvoiceOf(manager(), id))!.cancelled).toEqual({ by: 'Test Owner', reason: 'Wrong name' });
    await w.as(w.manager, (c) => changeCustomer(c, abc, { name: 'ABC Transport', payDays: 7, address: '2 Side Road', vatNo: '222222222' }));
    expect(await make()).toBe('26DEC_MBI_0016');
    await expect(w.db.query('delete from tax_invoice')).rejects.toThrow('records are kept');
  });
});

describe('the account statement (K16)', () => {
  it('starts with what was owed before the period, and ends with what is owed', async () => {
    await w.as(w.owner, (c) => setOldBalance(c, abc, 3000, 'From the book'));
    const s = await firstDay();
    w.clock(D2, '10:00'); await slip({ place: PETROL(D2), litres: 10, slipNo: 'S2' });
    await w.as(w.manager, (c) => enterPayment(c, abc, { rupees: 5000, method: 'cheque', reference: '77', paidOn: D2 }));
    const all = (await statement(manager(), abc, D1, D2))!, second = (await statement(manager(), abc, D2, D2))!;
    expect([all.opening, all.entries.map((e) => [e.day, e.what, e.balance]), all.closing]).toEqual([3000, [
      [D1, `Slip ${s.slipNo}: 50.0 L of Petrol 92, WP 1234, Nimal`, 23000], [D2, 'Slip S2: 10.0 L of Petrol 92, WP 1234, Nimal', 27000], [D2, 'Paid by cheque 77', 22000]], 22000]);
    expect([second.opening, second.charged, second.paid, second.closing, await owed()]).toEqual([23000, 4000, 5000, 22000, 22000]);
    await refused(statement(manager(w.operator), abc, D1, D2));
    expect((await statement(manager(), abc, 'x', undefined))!.from).toBe(D1);
  });
});
