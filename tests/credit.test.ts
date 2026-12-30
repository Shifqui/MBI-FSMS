import { beforeEach, describe, expect, it } from 'vitest';
import { payOff } from '@/domain/credit';
import { settle, type Unit } from '@/domain/money';
import { account, accounts, addCustomer, cancelBill, cancelPayment, changeCustomer, customerChoices, enterPayment, findBill, makeBills, payments, setCreditLimit, setCustomerActive, setLetterhead, setOldBalance } from '@/server/accounts';
import type { User } from '@/server/context';
import { askCorrection, askLateSlip, correctionText, decideCorrection, waitingCorrections } from '@/server/corrections';
import { countMoney, enterMoney } from '@/server/handovers';
import { closedMoney, openMoney, setPrice } from '@/server/money';
import { moneyReport } from '@/server/reports';
import { markShift, saveShift } from '@/server/shift-readings';
import { setShifts } from '@/server/shifts';
import { addSlip, correctSlip, latePlaces, ownSlips, removeSlip, slipPlaces, unbilledSlips } from '@/server/slips';
import { closedDays, openDay } from '@/server/station';
import { addUser } from '@/server/users';
import { close, newStation, refused, start, type World } from './helpers';

let w: World, second: User, abc: number, xyz: number;
// Petrol costs Rs 400 and diesel Rs 300. Shift 1 is Pump 1 in the morning, 3 is Pump 2 (petrol) and 5 is Pump 3 (diesel), both 7 to 11 AM.
const D1 = '2026-12-01', D2 = '2026-12-02', D3 = '2026-12-03';
beforeEach(async () => {
  w = await newStation();
  await start(w);
  second = await w.as(w.owner, (c) => addUser(c, { name: 'Second Operator', username: 'second', password: 'second-password', role: 'operator' }));
  abc = (await w.as(w.owner, (c) => addCustomer(c, { name: 'ABC Transport', limit: '50,000' }))).id;
  xyz = (await w.as(w.manager, (c) => addCustomer(c, { name: 'XYZ Office' }))).id;
});

const manager = (user = w.manager) => ({ sql: w.db, user, now: w.now });
let number = 100;
const PETROL = (day = D1) => `${day}_2-3_1`, DIESEL = (day = D1) => `${day}_3-5_2`;
const slip = (over: Record<string, unknown> = {}, who = w.operator) => w.as(who, (c) => addSlip(c, { place: PETROL(), customerId: abc, vehicle: 'wp  1234', slipNo: String(number++), litres: 50, ...over }));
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
  it('starts with the oldest amount, and keeps what is paid ahead', () => {
    expect(payOff([100, 50.5, 20], 120.25)).toEqual({ left: [0, 30.25, 20], ahead: 0 });
    expect(payOff([100, 50], 175)).toEqual({ left: [0, 0], ahead: 25 });
    expect(payOff([], 10)).toEqual({ left: [], ahead: 10 });
  });
});

describe('customers (K1, K10, K11)', () => {
  it('are added by the manager, and only the owner sets the limit', async () => {
    await refused(w.as(w.operator, (c) => addCustomer(c, { name: 'Friend' })));
    expect((await refused(w.as(w.manager, (c) => addCustomer(c, { name: 'abc transport' })))).fields.name).toContain('already in the list');
    // A limit typed by a manager is not taken over
    const { id, limit } = await w.as(w.manager, (c) => addCustomer(c, { name: 'Third', limit: 90000, oldBalance: '1,000' }));
    expect([limit, await owed(id)]).toEqual([null, 1000]);
    await refused(w.as(w.manager, (c) => setCreditLimit(c, id, 5000)));
    await refused(w.as(w.manager, (c) => setOldBalance(c, id, 0, 'x')));
    await w.as(w.owner, (c) => setCreditLimit(c, id, 5000));
    await w.as(w.owner, (c) => setOldBalance(c, id, 1500, 'Forgot one bill'));
    const a = (await account(manager(), id))!;
    expect([a.limit, a.oldBalance, a.askFirst]).toEqual([5000, 1500, false]);
    await w.as(w.manager, (c) => changeCustomer(c, id, { name: 'Third Ltd', phone: '011' }));
    expect((await account(manager(), id))!.name).toBe('Third Ltd');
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

  it('need every detail, and a slip counts once for a customer', async () => {
    w.clock(D1, '10:00');
    expect(Object.keys((await refused(slip({ place: '', customerId: '', vehicle: ' ', slipNo: '', litres: 0 }))).fields).sort()).toEqual(['customerId', 'litres', 'place', 'slipNo', 'vehicle']);
    expect((await refused(slip({ litres: 9500 }))).fields.litres).toContain('9,092');
    expect((await refused(slip({ place: `${D1}_2-3_2` }))).fields.place).toBeTruthy(); // Pump 2 has no diesel
    await slip({ slipNo: 'B1' });
    expect((await refused(slip({ slipNo: 'b1' }))).fields.slipNo).toContain('already in, on 1 Dec');
    await slip({ slipNo: 'B1', customerId: xyz });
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
    w.clock(D1, '10:00'); const s = await slip({ slipNo: 'C1' }), fix = (over: object, who = w.manager) => w.as(who, (c) => correctSlip(c, s.id, { customerId: abc, vehicle: s.vehicle, slipNo: 'C1', litres: 50, reason: 'Typed wrong', ...over }));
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
  it('the owner approves another number of litres, and taking a slip out', async () => {
    const s = await firstDay(), ask = (kind: 'credit_litres' | 'credit_cancel', subjectId: number, value?: number) => w.as(w.manager, (c) => askCorrection(c, { kind, subjectId, value, reason: 'The paper slip says so' }));
    await refused(w.as(w.manager, (c) => correctSlip(c, s.id, { customerId: abc, vehicle: 'X', slipNo: 'X', litres: 1, reason: 'x' })));
    await refused(ask('credit_litres', s.id, 0));
    expect(await ask('credit_litres', s.id, 45.5)).toEqual({ waiting: true });
    let [c1] = await waitingCorrections(manager());
    expect([c1.what, correctionText(c1)]).toEqual([`Litres on Slip ${s.slipNo} of ABC Transport, 1 Dec, WP 1234, Petrol 92`, '50.0 L to 45.5 L']);
    expect(await owed()).toBe(20000);
    await w.as(w.owner, (c) => decideCorrection(c, c1.id, true));
    expect(await owed()).toBe(18200);
    expect((await closedMoney(manager(), await closedDays(w.db, 1)))[0].difference).toBe(-1800);
    await ask('credit_cancel', (await unbilledSlips(w.db, abc))[0].id);
    [c1] = await waitingCorrections(manager());
    await w.as(w.owner, (c) => decideCorrection(c, c1.id, true));
    expect(await owed()).toBe(0);
  });

  it('a forgotten slip counts once the owner approves it', async () => {
    await firstDay();
    const late = (slipNo: string, who = w.manager) => w.as(who, (c) => askLateSlip(c, { place: PETROL(), customerId: abc, vehicle: 'WP 9', slipNo, litres: 10, reason: 'Found under the counter' }));
    expect((await latePlaces(manager())).map((p) => p.text)).toEqual(['1 Dec, Pump 2, 7:00 AM to 11:00 AM, Petrol 92']);
    await refused(late('L1', w.operator));
    expect((await late('L1')).waiting).toBe(true);
    expect(await owed()).toBe(20000);
    expect((await refused(late('L1'))).fields.slipNo).toContain('already in');
    const [c1] = await waitingCorrections(manager());
    expect(correctionText(c1)).toBe('10.0 L on credit');
    await w.as(w.owner, (c) => decideCorrection(c, c1.id, false));
    expect(await owed()).toBe(20000);
    await late('L1'); // Refused, so it may be entered again
    await w.as(w.owner, async (c) => decideCorrection(c, (await waitingCorrections(c))[0].id, true));
    expect(await owed()).toBe(24000);
    expect((await late('L2', w.owner)).waiting).toBe(false);
    expect((await closedMoney(manager(), await closedDays(w.db, 1)))[0].difference).toBe(8000);
  });
});

describe('bills (K6, K7)', () => {
  const bill = (upTo = D1, over = {}) => w.as(w.manager, (c) => makeBills(c, { upTo, ...over }));

  it('hold every slip of the closed days that is not on a bill yet, once', async () => {
    await firstDay();
    w.clock(D2, '10:00'); await slip({ place: PETROL(D2) });
    expect((await refused(bill(D2))).message).toBe('2 December 2026 is not closed yet.');
    await refused(w.as(w.operator, (c) => makeBills(c, { upTo: D1 })));
    const { ids: [id] } = await bill(), found = (await findBill(manager(), id))!;
    expect([found.bill.rupees, found.bill.left, found.bill.from, found.bill.dueOn, found.slips.length, found.customer.notBilled]).toEqual([20000, 20000, D1, '2026-12-16', 1, 20000]);
    expect((await refused(bill())).message).toContain('nothing to put on a bill');
    expect(await owed()).toBe(40000);
  });

  it('keep their slips and prices as they are until they are taken out', async () => {
    const s = await firstDay(), { ids: [id] } = await bill();
    expect((await refused(w.as(w.owner, (c) => askCorrection(c, { kind: 'credit_litres', subjectId: s.id, value: 45, reason: 'x' })))).message).toContain(`on bill ${id}`);
    expect((await refused(w.as(w.owner, (c) => setPrice(c, { fuelId: 1, rupees: 390, from: D1 })))).message).toContain(`Bill ${id} was made with the old price`);
    await w.as(w.owner, (c) => setPrice(c, { fuelId: 1, rupees: 410, from: D2 }));
    await w.as(w.owner, (c) => setPrice(c, { fuelId: 2, rupees: 290, from: D1 }));
    expect(await w.as(w.manager, (c) => cancelBill(c, id, 'Wrong price'))).toBe(abc);
    expect(await findBill(manager(), id)).toBeNull();
    await w.as(w.owner, (c) => setPrice(c, { fuelId: 1, rupees: 390, from: D1 }));
    const { ids: [next] } = await bill();
    expect([next > id, (await findBill(manager(), next))!.bill.rupees]).toEqual([true, 19500]);
  });

  it('a correction that was asked for before the bill can’t be approved after it', async () => {
    const s = await firstDay();
    await w.as(w.manager, (c) => askCorrection(c, { kind: 'credit_litres', subjectId: s.id, value: 45, reason: 'x' }));
    await bill();
    const [c1] = await waitingCorrections(manager());
    expect((await refused(w.as(w.owner, (c) => decideCorrection(c, c1.id, true)))).message).toContain('Take that bill out first');
    await w.as(w.owner, (c) => decideCorrection(c, c1.id, false));
  });

  it('carry the address of the station', async () => {
    await refused(w.as(w.operator, (c) => setLetterhead(c, { address: 'x' })));
    await w.as(w.manager, (c) => setLetterhead(c, { address: '1 Main Street', phone: '' }));
    expect(await w.db.query('select address, phone from station')).toEqual([{ address: '1 Main Street', phone: null }]);
  });
});

describe('payments (K8, K9)', () => {
  const payIn = (over: Record<string, unknown> = {}, id = abc, who = w.manager) => w.as(who, (c) => enterPayment(c, id, { rupees: 5000, method: 'cash', paidOn: D2, ...over }));

  it('pay off the old balance, then the oldest bill, and can be paid ahead', async () => {
    await w.as(w.owner, (c) => setOldBalance(c, abc, 3000, 'From the book'));
    await firstDay();
    await w.as(w.manager, (c) => makeBills(c, { upTo: D1 }));
    expect(await payIn()).toEqual({ name: 'ABC Transport', rupees: 5000, owed: 18000 });
    let a = (await account(manager(), abc))!;
    expect([a.oldLeft, a.bills[0].left, a.late]).toEqual([0, 18000, 0]);
    w.clock('2026-12-17', '09:00');
    a = (await account(manager(), abc))!;
    expect([a.bills[0].late, a.late]).toEqual([true, 18000]);
    expect((await payIn({ rupees: 20000, method: 'bank' })).owed).toBe(-2000);
    expect((await account(manager(), abc))!.late).toBe(0);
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
