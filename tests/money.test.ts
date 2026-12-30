import { beforeEach, describe, expect, it } from 'vitest';
import { settle, type Unit } from '@/domain/money';
import { difference, money } from '@/domain/numbers';
import { closeDay, closingBlockers } from '@/server/closing';
import { askCorrection, correctionsToSee, waitingCorrections } from '@/server/corrections';
import { cancelMoney, correctMoney, countMoney, countWaitingMoney, enterMoney, ownHandovers, shiftsToHandOver } from '@/server/handovers';
import { cancelPrice, closedMoney, openMoney, pricesOn, setPrice } from '@/server/money';
import { correctReading, recordMeterEvent, saveClosing } from '@/server/readings';
import { markShortagesSeen, moneyReport, operatorMonths, shortagesToSee } from '@/server/reports';
import { changeSetting } from '@/server/settings';
import { cancelShift, markShift, saveShift } from '@/server/shift-readings';
import { closedDays, openDay, startStation } from '@/server/station';
import { addUser } from '@/server/users';
import type { User } from '@/server/context';
import { close, newStation, refused, start, START, withoutShifts, type World } from './helpers';

let w: World, second: User;
beforeEach(async () => {
  w = await newStation();
  await start(w);
  second = await w.as(w.owner, (c) => addUser(c, { name: 'Second Operator', username: 'second', password: 'second-password', role: 'operator' }));
});

// Pump 1 has shifts 1 and 2 (nozzles 1 petrol and 2 diesel), Pump 2 has 3 and 4 (nozzle 3, petrol), Pump 3 has 5 and 6 (nozzle 4, diesel).
// Petrol costs Rs 400 and diesel Rs 300. The meters start at 1,000, 2,000, 3,000 and 4,000.
const D1 = '2026-12-01', D2 = '2026-12-02';
const NOZZLES: Record<number, number[]> = { 1: [1, 2], 2: [1, 2], 3: [3], 4: [3], 5: [4], 6: [4] };
const read = (shift: number, values: number[], who = w.operator, day = D1) => w.as(who, (c) => saveShift(c, shift, day, Object.fromEntries(NOZZLES[shift].map((n, i) => [`nozzle-${n}`, values[i]]))));
const manager = () => ({ sql: w.db, user: w.manager, now: w.now });
const today = async () => (await openDay(w.db))!;
const PUMP: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3 };
const from = (...shifts: number[]) => Object.fromEntries(shifts.map((s) => [`shift-${PUMP[s]}-${s}`, 'on']));
const pay = async (who: User, shifts: number[], cash: number | string, card: number | string = 0, over = {}) => { const { id } = await today(); return w.as(who, (c) => enterMoney(c, { dayId: id, cash, card, ...from(...shifts), ...over })); };
const live = async () => openMoney(w.db, await today(), w.now);
const checks = async () => (await live()).checks.filter((c) => c.handovers.length).map((c) => [c.name, c.due, c.received, c.difference]);
const lastId = async () => (await w.db.query<{ id: number }>('select max(id)::int as id from handover'))[0].id;

describe('money next to sales (M5, M6)', () => {
  const unit = (key: string, due: number | null, ends = '11:00', sold = due !== 0): Unit => ({ key, pumpId: Number(key[0]), ends, due, sold });
  const short = (units: Unit[], paid: [string[], number][]) => settle(units, paid.map(([keys, cash], id) => ({ id, keys, cash, card: 0 }))).map((s) => [s.keys.join(), s.due, s.received, s.difference, s.missing.join()]);

  it('checks one shift against one handover', () => {
    expect(short([unit('1-1', 500), unit('2-3', 300.5)], [[['1-1'], 480]])).toEqual([['1-1', 500, 480, -20, ''], ['2-3', 300.5, 0, null, '2-3']]);
  });
  it('checks two pumps together when one person hands over for both', () => {
    expect(short([unit('2-3', 500), unit('3-5', 300)], [[['2-3', '3-5'], 810]])).toEqual([['2-3,3-5', 800, 810, 10, '']]);
  });
  it('checks a shift that nobody read together with the next readings of its pump', () => {
    const units = [unit('2-3', null), unit('2-4', 900, '20:30'), unit('3-5', 100)];
    expect(short(units, [[['2-4'], 500]])).toEqual([['2-3,2-4', 900, 500, null, '2-3'], ['3-5', 100, 0, null, '3-5']]);
    expect(short(units, [[['2-4'], 500], [['2-3'], 390]])[0]).toEqual(['2-3,2-4', 900, 890, -10, '']);
  });
  it('can’t check the last shift of a day when nobody read it, and expects nothing from a shift without sales', () => {
    expect(short([unit('2-4', null), unit('3-5', 0)], [[['2-4'], 500]])).toEqual([['2-4', null, 500, null, ''], ['3-5', 0, 0, 0, '']]);
  });
  it('is written in full', () => {
    expect([money(1234567), money(1234.5), money(0), difference(-200), difference(0.5), difference(0)]).toEqual(['Rs 1,234,567', 'Rs 1,234.50', 'Rs 0', 'Rs 200 short', 'Rs 0.50 over', 'No difference']);
  });
});

describe('fuel prices (M1)', () => {
  it('count from the start of a day, and an older day keeps its own', async () => {
    await w.as(w.manager, (c) => setPrice(c, { fuelId: 1, rupees: '414.50', from: D2 }));
    expect([(await pricesOn(w.db, D1)).get(1), (await pricesOn(w.db, D2)).get(1), (await pricesOn(w.db, '2027-01-05')).get(1), (await pricesOn(w.db, '2026-11-30')).get(1)]).toEqual([400, 414.5, 414.5, undefined]);
  });

  it('are entered by the manager or the owner, with a fuel, a price and a date', async () => {
    await refused(w.as(w.operator, (c) => setPrice(c, { fuelId: 1, rupees: 410, from: D2 })));
    expect(Object.keys((await refused(w.as(w.manager, (c) => setPrice(c, { rupees: '0', from: 'x' })))).fields).sort()).toEqual(['from', 'fuelId', 'rupees']);
    expect((await refused(w.as(w.manager, (c) => setPrice(c, { fuelId: 1, rupees: 400, from: D2 })))).message).toContain('already costs Rs 400');
  });

  it('can be put right: a coming price is taken out, one that has started is replaced and stays on record', async () => {
    await w.as(w.manager, (c) => setPrice(c, { fuelId: 1, rupees: 4100, from: D2 }));
    const [{ id }] = await w.db.query<{ id: number }>('select max(id)::int as id from fuel_price');
    await w.as(w.manager, (c) => cancelPrice(c, id));
    expect((await pricesOn(w.db, D2)).get(1)).toBe(400);
    expect((await refused(w.as(w.manager, (c) => cancelPrice(c, 1)))).message).toContain('already started');
    await w.as(w.manager, (c) => setPrice(c, { fuelId: 1, rupees: 410, from: D1 }));
    expect((await pricesOn(w.db, D1)).get(1)).toBe(410);
    expect((await w.db.query('select 1 from fuel_price where fuel_id = 1')).length).toBe(3);
  });

  it('hold up the close when one is missing', async () => {
    const other = await newStation();
    await other.as(other.manager, (c) => startStation(c, { asOf: '2026-11-30', values: { 'tank-1': 5000, 'tank-2': 5000, ...START } }));
    other.clock(D1, '11:05');
    await other.as(other.operator, (c) => saveShift(c, 3, D1, { 'nozzle-3': 3400 }));
    const day = (await openDay(other.db))!, m = await openMoney(other.db, day, other.now);
    expect([m.sales, m.checks[0].due, m.checks[0].missing]).toEqual([null, null, ['2-3']]);
    expect(await closingBlockers({ sql: other.db, user: other.manager, now: other.now }, day)).toContain('There is no price for Petrol 92 on 1 Dec.');
  });

  it('of a closed day are changed by the owner only, and its sales are worked out again', async () => {
    w.clock(D1, '11:05'); await read(3, [3400]);
    for (const s of [1, 2, 4, 5, 6]) { w.clock(D1, '21:35'); await w.as(w.manager, (c) => markShift(c, s, { why: 'not_worked' })); }
    await close(w);
    w.clock(D2, '08:00');
    const closed = async () => (await closedMoney(manager(), await closedDays(w.db, 5))).map((d) => [d.sales, d.cash, d.difference]);
    expect(await closed()).toEqual([[160000, 160000, 0]]);
    expect((await refused(w.as(w.manager, (c) => setPrice(c, { fuelId: 1, rupees: 390, from: D1 })))).fields.from).toContain('Only the owner');
    await w.as(w.owner, (c) => setPrice(c, { fuelId: 1, rupees: 390, from: D1 }));
    expect(await closed()).toEqual([[156000, 160000, 4000]]);
    await expect(w.db.query('delete from shift_result')).rejects.toThrow('records are kept');
  });
});

describe('handing over the money (M3)', () => {
  it('is asked for once the meters are read, from the person who read them, and tells them nothing about the sales (M10)', async () => {
    expect(await w.as(w.operator, (c) => shiftsToHandOver(c))).toEqual([]);
    w.clock(D1, '11:05'); await read(3, [3400], second); await read(5, [4000]);
    // Pump 3 sold nothing, so no money is expected for it
    const seen = await w.as(second, (c) => shiftsToHandOver(c));
    expect(seen.map((d) => d.shifts)).toEqual([[{ key: '2-3', name: 'Pump 2, 7:00 AM to 11:00 AM', mine: true, by: second.id }]]);
    expect((await w.as(w.operator, (c) => shiftsToHandOver(c)))[0].shifts[0].mine).toBe(false);
    expect(await pay(second, [3], 120000, '39,500')).toEqual({ counted: false, difference: null });
    expect(await w.as(second, (c) => ownHandovers(c))).toEqual([{ id: 1, name: 'Pump 2, 7:00 AM to 11:00 AM', cash: 120000, card: 39500, day: D1, counted: false }]);
    expect(await w.as(w.operator, (c) => ownHandovers(c))).toEqual([]);
    expect(await countWaitingMoney(w.db)).toBe(1);
    await refused(closedMoney({ ...manager(), user: second }, []));
    await refused(moneyReport({ ...manager(), user: second }, 'week'));
  });

  it('covers two pumps at once, and each shift only once', async () => {
    w.clock(D1, '11:05'); await read(3, [3400]);
    expect((await refused(pay(w.operator, [3, 5], 1000))).message).toContain('Load the page again'); // Pump 3 is not read yet
    await read(5, [4200]);
    await pay(w.operator, [3, 5], 200000, 20050);
    expect(await checks()).toEqual([['Pump 2 and Pump 3, 7:00 AM to 11:00 AM', 220000, 220050, 50]]);
    expect((await refused(pay(second, [5], 1000))).message).toContain('already in');
  });

  it('needs a shift, the cash and the card total', async () => {
    w.clock(D1, '11:05'); await read(3, [3400]);
    expect(Object.keys((await refused(pay(w.operator, [], '', 'x'))).fields).sort()).toEqual(['card', 'cash', 'shifts']);
    expect(Object.keys((await refused(pay(w.manager, [3], 5, 5))).fields)).toEqual(['operatorId']);
  });
});

describe('counting the money (M4, M7)', () => {
  beforeEach(async () => { w.clock(D1, '11:05'); await read(3, [3400]); }); // Rs 160,000

  it('is done by the manager, whose count takes the place of what was typed', async () => {
    await pay(w.operator, [3], 150000, 10000);
    const id = await lastId();
    await refused(w.as(w.operator, (c) => countMoney(c, id, { cash: 150000, card: 10000 })));
    expect(await w.as(w.manager, (c) => countMoney(c, id, { cash: 149950, card: 10000 }))).toEqual({ operator: 'Test Operator', difference: -50 });
    const [h] = (await live()).checks.flatMap((c) => c.handovers);
    expect([h.cash, h.firstCash, h.confirmedBy]).toEqual([149950, 150000, 'Test Manager']);
    expect((await refused(w.as(w.manager, (c) => countMoney(c, id, { cash: 1, card: 1 })))).message).toContain('already been counted');
  });

  it('needs a reason above the limit, short or over, and the owner can change the limit', async () => {
    await pay(w.operator, [3], 159899);
    const id = await lastId();
    const e = await refused(w.as(w.manager, (c) => countMoney(c, id, { cash: 159899, card: 0 })));
    expect([e.message, e.fields.note]).toEqual(['This is Rs 101 short. Count it again. If the count is right, write down why.', 'Write down why.']);
    expect((await live()).checks.find((c) => c.handovers.length)!.handovers[0].confirmedAt).toBeNull();
    await refused(w.as(w.manager, (c) => countMoney(c, id, { cash: 160101, card: 0 })));
    await w.as(w.owner, (c) => changeSetting(c, 'money_difference_rupees', null, '101'));
    await w.as(w.manager, (c) => countMoney(c, id, { cash: 159899, card: 0 }));
    expect((await live()).checks.find((c) => c.handovers.length)!.flagged).toBe(false);
  });

  it('is already done when the manager enters the money for an operator', async () => {
    await refused(pay(w.manager, [3], 159000, 0, { operatorId: second.id }));
    expect(await pay(w.manager, [3], 159000, 0, { operatorId: second.id, note: 'A customer drove off' })).toEqual({ counted: true, difference: -1000 });
    const [h] = (await live()).checks.flatMap((c) => c.handovers);
    expect([h.operator, h.enteredBy, h.confirmedBy, h.note]).toEqual(['Second Operator', 'Test Manager', 'Test Manager', 'A customer drove off']);
  });

  it('holds up the close until it is done, and a counting mistake is corrected before the close (M9)', async () => {
    for (const s of [1, 2, 4, 5, 6]) { w.clock(D1, '21:35'); await w.as(w.manager, (c) => markShift(c, s, { why: 'not_worked' })); }
    const day = await today(), shut = () => w.as(w.manager, (c) => closeDay(c, day.id));
    expect((await refused(shut())).message).toBe('The money is not in yet for Pump 2, 7:00 AM to 11:00 AM.');
    await pay(w.operator, [3], 106000, 54000);
    expect((await refused(shut())).message).toBe('The money from Test Operator (Pump 2, 7:00 AM to 11:00 AM) is waiting to be counted.');
    const id = await lastId();
    expect((await refused(w.as(w.manager, (c) => correctMoney(c, id, { cash: 1, card: 1, reason: 'x' })))).message).toContain('not been counted');
    await w.as(w.manager, (c) => countMoney(c, id, { cash: 106000, card: 54000 }));
    expect((await refused(w.as(w.manager, (c) => correctMoney(c, id, { cash: 105990, card: 54000 })))).fields.reason).toBeTruthy();
    await w.as(w.manager, (c) => correctMoney(c, id, { cash: 105990, card: 54000, reason: 'Miscounted' }));
    await shut();
    const [d] = await closedMoney(manager(), await closedDays(w.db, 1));
    expect([d.sales, d.cash, d.card, d.difference, d.checks[0].difference]).toEqual([160000, 105990, 54000, -10, -10]);
    await refused(w.as(w.manager, (c) => correctMoney(c, id, { cash: 1, card: 1, reason: 'x' })));
    await refused(w.as(w.manager, (c) => cancelMoney(c, id, 'x')));
  });

  it('money for the wrong shift or person is taken out and entered again', async () => {
    await pay(w.operator, [3], 160000);
    const id = await lastId();
    expect((await refused(w.as(w.operator, (c) => cancelMoney(c, id, 'x')))).message).toContain('can’t do this');
    await w.as(w.manager, (c) => cancelMoney(c, id, 'It was the second operator'));
    expect(await checks()).toEqual([]);
    await pay(second, [3], 160000);
    expect(await checks()).toEqual([['Pump 2, 7:00 AM to 11:00 AM', 160000, 160000, 0]]);
    await expect(w.db.query('update handover_money set cash = 1')).rejects.toThrow('records are kept');
  });
});

describe('readings and money together', () => {
  it('a corrected reading moves the difference', async () => {
    w.clock(D1, '11:05'); await read(3, [3500]);
    await pay(w.operator, [3], 160000);
    expect((await checks())[0][3]).toBe(-40000);
    const [{ id }] = await w.db.query<{ id: number }>('select id from meter_entry where pump_shift_id = 3');
    await w.as(w.manager, (c) => correctReading(c, id, 3400, 'Typed 5 for 4'));
    expect((await checks())[0][3]).toBe(0);
  });

  it('a shift that nobody read still has its money, and is checked with the next shift of the pump (M6)', async () => {
    w.clock(D1, '20:35');
    await w.as(w.manager, (c) => markShift(c, 3, { why: 'not_read' }));
    await read(4, [3900], second);
    await pay(w.operator, [3], 150000);
    await pay(second, [4], 209000);
    const id = await lastId();
    // The first handover is not counted yet, so the difference can still change
    await w.as(w.manager, (c) => countMoney(c, id, { cash: 209000, card: 0 }));
    expect((await refused(w.as(w.manager, (c) => countMoney(c, id - 1, { cash: 150000, card: 0 })))).message).toContain('Rs 1,000 short');
    await w.as(w.manager, (c) => countMoney(c, id - 1, { cash: 150000, card: 0, note: 'Nobody knows which shift' }));
    expect(await checks()).toEqual([['Pump 2, 7:00 AM to 11:00 AM; Pump 2, 4:00 PM to 8:30 PM', 360000, 359000, -1000]]);
    for (const s of [1, 2, 5, 6]) { w.clock(D1, '21:35'); await w.as(w.manager, (c) => markShift(c, s, { why: 'not_worked' })); }
    await close(w);
    const r = (await moneyReport(manager(), 'week'))!;
    expect([r.sales, r.cash, r.difference, r.operators]).toEqual([360000, 359000, -1000, [{ id: 0, name: 'Two people together', shifts: 2, times: 1, short: 1000, over: 0 }]]);
  });

  it('a shift with money can’t be marked as not worked, and keeps its money while its readings are entered again', async () => {
    w.clock(D1, '11:05'); await read(3, [3400]);
    await pay(w.operator, [3], 160000);
    await w.as(w.manager, (c) => cancelShift(c, 3, 'Wrong pump'));
    expect((await refused(w.as(w.manager, (c) => markShift(c, 3, { why: 'not_worked' })))).message).toContain('Money was handed over');
    expect((await checks())[0].slice(1)).toEqual([null, 160000, null]);
    await read(3, [3410]);
    expect((await checks())[0].slice(1)).toEqual([164000, 160000, -4000]);
  });

  it('test litres are not sales, and litres after the last shift belong to no operator (M2, M8)', async () => {
    w.clock(D1, '10:00'); await w.as(w.manager, (c) => recordMeterEvent(c, { kind: 'test', nozzleId: 3, testLitres: 20 }));
    w.clock(D1, '11:05'); await read(3, [3420]);
    w.clock(D1, '20:35'); await read(4, [3920]);
    w.clock(D1, '21:00'); await w.as(w.manager, (c) => recordMeterEvent(c, { kind: 'replaced', nozzleId: 3, oldReading: 3925, newReading: 10 }));
    const m = await live();
    expect([m.sales, m.after, m.checks.map((c) => c.due)]).toEqual([362000, 2000, [160000, 200000]]);
  });

  it('works for a pump without shifts, which is read once a day', async () => {
    await withoutShifts(w);
    w.clock(D1, '22:00');
    await w.as(w.operator, (c) => saveClosing(c, 1, { 'nozzle-1': 1100, 'nozzle-2': 2100 }));
    expect((await w.as(w.operator, (c) => shiftsToHandOver(c)))[0].shifts).toEqual([{ key: '1-0', name: 'Pump 1', mine: true, by: w.operator.id }]);
    const { id } = await today();
    await w.as(w.operator, (c) => enterMoney(c, { dayId: id, cash: 69990, card: 0, 'shift-1-0': 'on' }));
    expect(await checks()).toEqual([['Pump 1', 70000, 69990, -10]]);
  });
});

describe('after the close (M9)', () => {
  beforeEach(async () => {
    w.clock(D1, '11:05'); await read(3, [3400]); await read(5, [4200], second);
    await pay(w.operator, [3], 150000, 9900); await pay(second, [5], 60020);
    const id = await lastId();
    await w.as(w.manager, (c) => countMoney(c, id - 1, { cash: 150000, card: 9900 }));
    await w.as(w.manager, (c) => countMoney(c, id, { cash: 60020, card: 0 }));
    for (const s of [1, 2, 4, 6]) { w.clock(D1, '21:35'); await w.as(w.manager, (c) => markShift(c, s, { why: 'not_worked' })); }
    await close(w);
    w.clock(D2, '09:00');
  });

  it('the manager corrects a count alone, and the owner sees it', async () => {
    const ask = { kind: 'handover_card' as const, subjectId: 1, value: '10,000', reason: 'A slip was missed' };
    await refused(w.as(w.operator, (c) => askCorrection(c, ask)));
    const difference = async () => (await closedMoney(manager(), await closedDays(w.db, 1)))[0].difference;
    expect(await difference()).toBe(-80);
    expect(await w.as(w.manager, (c) => askCorrection(c, ask))).toEqual({ waiting: false });
    expect([await difference(), await waitingCorrections(manager())]).toEqual([20, []]);
    expect((await correctionsToSee({ ...manager(), user: w.owner })).map((c) => [c.summary, c.reason])).toEqual([['Card total from Test Operator on 1 Dec, Pump 2, 7:00 AM to 11:00 AM: Rs 9,900 to Rs 10,000', 'A slip was missed']]);
  });

  it('the owner sees sales, money and each operator’s differences for the same days', async () => {
    const r = (await moneyReport(manager(), 'week'))!;
    expect([r.sales, r.cash, r.card, r.difference, r.without]).toEqual([220000, 210020, 9900, -80, 0]);
    expect(r.fuels.map((f) => [f.fuel, f.litres, f.rupees])).toEqual([['Petrol 92', 400, 160000], ['Auto Diesel', 200, 60000]]);
    expect(r.operators.map((o) => [o.name, o.shifts, o.short, o.over])).toEqual([['Test Operator', 1, 100, 0], ['Second Operator', 1, 0, 20]]);
    expect(r.flagged).toEqual([]);
  });

  it('the owner sees every shift that was short, also below the limit, until it is ticked off (M7)', async () => {
    const owner = () => ({ ...manager(), user: w.owner }), seen = await shortagesToSee(owner());
    await refused(shortagesToSee(manager()));
    // Rs 100 short is not above the limit. The shift that was Rs 20 over is left out.
    expect([seen!.upTo, seen!.list.map((x) => [x.day, x.check.difference, x.check.flagged])]).toEqual([D1, [[D1, -100, false]]]);
    await w.as(w.owner, (c) => markShortagesSeen(c, seen!.upTo));
    expect(await shortagesToSee(owner())).toBeNull();
    w.clock(D2, '11:05'); await read(3, [3500], w.operator, D2); await pay(w.operator, [3], 39998);
    const id = await lastId();
    await w.as(w.manager, (c) => countMoney(c, id, { cash: 39998, card: 0 }));
    for (const s of [1, 2, 4, 5, 6]) { w.clock(D2, '21:35'); await w.as(w.manager, (c) => markShift(c, s, { why: 'not_worked' })); }
    await close(w);
    expect((await shortagesToSee(owner()))!.list.map((x) => [x.day, x.check.difference])).toEqual([[D2, -2]]);
  });

  it('shows what each operator was short in a month (M10)', async () => {
    await refused(operatorMonths({ ...manager(), user: w.operator }, D1.slice(0, 7)));
    const r = (await operatorMonths(manager(), 'x'))!;
    expect([r.month, r.months.length, r.months.at(-1)]).toEqual(['2026-12', 6, '2026-07']);
    expect(r.operators.map((o) => [o.name, o.times, o.short, o.over])).toEqual([['Test Operator', 1, 100, 0], ['Second Operator', 0, 0, 20]]);
    expect(r.table.map((o) => [o.name, o.short[0], o.short[1]])).toEqual([['Second Operator', 0, 0], ['Test Operator', 100, 0]]);
    expect(r.shortages.length).toBe(1);
    expect((await operatorMonths(manager(), '2026-11'))!.shortages).toEqual([]);
  });

  it('a corrected meter reading works the sales out again', async () => {
    const [{ id }] = await w.db.query<{ id: number }>('select id from meter_entry where pump_shift_id = 3');
    await w.as(w.owner, (c) => askCorrection(c, { kind: 'closing_reading', subjectId: id, value: '3390', reason: 'Typed wrong' }));
    const [d] = await closedMoney(manager(), await closedDays(w.db, 1));
    expect([d.sales, d.difference]).toEqual([216000, 3920]);
  });
});
