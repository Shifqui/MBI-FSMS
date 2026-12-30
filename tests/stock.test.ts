import { beforeEach, describe, expect, it } from 'vitest';
import { adjustStock, closingBlockers, dailyResults, decideAdjustment } from '@/server/closing';
import { askCorrection, decideCorrection, waitingCorrections } from '@/server/corrections';
import { cancelDelivery, checkArrival, confirmDelivery, correctDelivery, enterDelivery, listDeliveries } from '@/server/deliveries';
import { cancelMeterEvent, checkClosing, correctReading, nozzleStates, recordMeterEvent, saveClosing, saveDip } from '@/server/readings';
import { addHoliday, changeSetting } from '@/server/settings';
import { addNozzle, openDay, saveTank, switchOff } from '@/server/station';
import { currentStock, openAlerts, tankLevels } from '@/server/stock';
import { auditTrail, sales } from '@/server/reports';
import { close, delivery, newStation, readAll, refused, start, withoutShifts, type World } from './helpers';

let w: World;
// Shifts have their own tests in shifts.test.ts
beforeEach(async () => { w = await newStation(); await withoutShifts(w); await start(w); });

const stock = async () => (await currentStock(w.db)).map((s) => s.now);
const results = async () => (await w.as(w.manager, (c) => dailyResults(c, 60))).map((r) => [r.day.slice(8), r.tankId, r.opening, r.delivered, r.sold, r.adjusted, r.book]);
const closingId = async (nozzleId: number) => (await nozzleStates(w.db, (await openDay(w.db))!)).find((s) => s.nozzle.id === nozzleId)!.closing!.id;

describe('a stock day', () => {
  it('works out book stock from the starting figure, meters and deliveries, and opens the next day from it (V1, S2, S3)', async () => {
    w.clock('2026-12-01', '14:00');
    await w.as(w.manager, (c) => enterDelivery(c, delivery({ tankId: 2, fuelId: 2, litres: '3000', 'nozzle-2': '2100', 'nozzle-4': '4200' })));
    w.clock('2026-12-01', '22:00');
    await readAll(w, 1600.5, 2350, 4200, 4650);
    await close(w);
    // Petrol: 5,000 − 600.5 − 1,200. Diesel: 5,000 + 3,000 − 350 − 650
    expect(await results()).toEqual([['01', 1, 5000, 0, 1800.5, 0, 3199.5], ['01', 2, 5000, 3000, 1000, 0, 7000]]);
    expect((await openDay(w.db))?.day).toBe('2026-12-02');
    w.clock('2026-12-02', '22:00');
    await readAll(w, 1700, 2400, 4300, 4700);
    await close(w);
    expect((await results()).slice(0, 2)).toEqual([['02', 1, 3199.5, 0, 199.5, 0, 3000], ['02', 2, 7000, 0, 100, 0, 6900]]);
  });

  it('refuses a reading below the last one and asks about an unusual one (R6, R8)', async () => {
    w.clock('2026-12-01', '22:00');
    const e = await refused(w.as(w.operator, (c) => saveClosing(c, 1, { 'nozzle-1': '999', 'nozzle-2': 'x' })));
    expect(e.fields).toEqual({ 'nozzle-1': 'Lower than the last reading. Check the meter.', 'nozzle-2': 'Use numbers only.' });
    // Pump 2 is one of 2 petrol nozzles, so its usual day is 900 L until there are 7 closed days
    expect((await w.as(w.operator, (c) => checkClosing(c, 2, { 'nozzle-3': '5700' })))[0].warn).toBe('');
    expect((await w.as(w.operator, (c) => checkClosing(c, 2, { 'nozzle-3': '5701' })))[0].warn).toContain('More than 3 times');
  });

  it('fixes a reading once it is saved; the manager corrects a typing mistake until the day is closed (C1, C2, C4)', async () => {
    w.clock('2026-12-01', '22:00');
    await readAll(w, 1600, 2300, 4300, 4700);
    await refused(w.as(w.operator, (c) => saveClosing(c, 1, { 'nozzle-1': '1500', 'nozzle-2': '2300' })));
    const id = await closingId(1);
    await refused(w.as(w.operator, (c) => correctReading(c, id, '1500', 'typo')));
    expect((await refused(w.as(w.manager, (c) => correctReading(c, id, '1500', '')))).fields.reason).toBeTruthy();
    expect((await refused(w.as(w.manager, (c) => correctReading(c, id, '900', 'typo')))).message).toContain('does not fit');
    await w.as(w.manager, (c) => correctReading(c, id, '1500', 'Typed 6 for 5'));
    expect(await w.db.query('select reading::float8 as r, replaced_by_id is not null as old from meter_entry where nozzle_id = 1 and kind = $1 order by id', ['closing'])).toEqual([{ r: 1600, old: true }, { r: 1500, old: false }]);
    await close(w);
    expect((await results())[0]).toEqual(['01', 1, 5000, 0, 1800, 0, 3200]);
    const kept = (await w.db.query<{ id: number }>('select id from meter_entry where reading = 1500'))[0].id;
    expect((await refused(w.as(w.manager, (c) => correctReading(c, kept, '1400', 'typo')))).message).toContain('closed');
  });

  it('cannot close without every reading, before its date, or twice (R1)', async () => {
    w.clock('2026-12-01', '22:00');
    await w.as(w.operator, (c) => saveClosing(c, 2, { 'nozzle-3': 3100 }));
    expect((await refused(close(w))).message).toContain('Pump 1, nozzle 1; Pump 1, nozzle 2; Pump 3');
    await w.as(w.operator, (c) => saveClosing(c, 1, { 'nozzle-1': 1100, 'nozzle-2': 2100 }));
    await w.as(w.operator, (c) => saveClosing(c, 3, { 'nozzle-4': 4100 }));
    await refused(close(w, w.operator));
    const day = await close(w);
    const { closeDay } = await import('@/server/closing');
    await refused(w.as(w.manager, (c) => closeDay(c, day.id)));
    expect((await refused(w.as(w.operator, (c) => saveClosing(c, 2, { 'nozzle-3': 3200 })))).message).toContain('on that day');
  });

  it('takes off test litres and follows a replaced meter (R6, R7)', async () => {
    w.clock('2026-12-01', '16:00');
    await refused(w.as(w.operator, (c) => recordMeterEvent(c, { kind: 'test', nozzleId: 1, testLitres: 20 })));
    await w.as(w.manager, (c) => recordMeterEvent(c, { kind: 'test', nozzleId: 1, testLitres: 20 }));
    await w.as(w.manager, (c) => recordMeterEvent(c, { kind: 'replaced', nozzleId: 3, oldReading: 3400, newReading: 10 }));
    w.clock('2026-12-01', '22:00');
    await readAll(w, 1520, 2100, 210, 4100);
    await close(w);
    // Nozzle 1: 520 − 20. Nozzle 3: 400 + 200
    expect((await results())[0]).toEqual(['01', 1, 5000, 0, 1100, 0, 3900]);
  });

  it('blocks closing when a test is larger than what the meter moved, until it is taken out', async () => {
    w.clock('2026-12-01', '22:00');
    await w.as(w.manager, (c) => recordMeterEvent(c, { kind: 'test', nozzleId: 1, testLitres: 200 }));
    await readAll(w, 1100, 2100, 3100, 4100);
    expect((await refused(close(w))).message).toContain('more test litres');
    const [{ id }] = await w.db.query<{ id: number }>(`select id from meter_entry where kind = 'test'`);
    await w.as(w.manager, (c) => cancelMeterEvent(c, id, 'Typed 200 for 20'));
    await close(w);
  });

  it('keeps a dip as it was read and never turns it into stock (S1)', async () => {
    await w.as(w.operator, (c) => saveDip(c, 1, '103.5'));
    expect(await stock()).toEqual([5000, 5000]);
  });
});

describe('deliveries', () => {
  const petrol = (over = {}) => delivery({ litres: '3000', 'nozzle-1': '1500', 'nozzle-3': '3500', ...over });
  beforeEach(() => w.clock('2026-12-01', '14:00'));

  it('waits for the manager when an operator enters it, and then counts (D5, D7)', async () => {
    const { id, waiting } = await w.as(w.operator, (c) => enterDelivery(c, petrol({ cost: '1' })));
    expect(waiting).toBe(true);
    // The readings already count: 1,000 L were sold before unloading
    expect(await stock()).toEqual([4000, 5000]);
    expect(await closingBlockers({ sql: w.db, user: w.manager, now: w.now }, (await openDay(w.db))!)).toContain('A delivery is waiting to be confirmed.');
    await refused(w.as(w.operator, (c) => confirmDelivery(c, id, '400')));
    await refused(w.as(w.manager, (c) => confirmDelivery(c, id, '')));
    await w.as(w.manager, (c) => confirmDelivery(c, id, '400'));
    expect(await stock()).toEqual([7000, 5000]);
    await refused(w.as(w.manager, (c) => confirmDelivery(c, id, '400')));
  });

  it('shows an operator neither the expected stock nor the cost (P2, P3)', async () => {
    const readings = { 'nozzle-1': '1500', 'nozzle-3': '3500' };
    // 5,000 − 1,000 sold leaves room for 4,637
    expect((await w.as(w.operator, (c) => checkArrival(c, { tankId: 1, litres: '4637', ...readings }))).message).toBe('4,637 L should fit.');
    expect((await w.as(w.operator, (c) => checkArrival(c, { tankId: 1, ...readings }))).message).toBe('6,600 L does not fit yet. Tell the manager before unloading.');
    expect((await w.as(w.manager, (c) => checkArrival(c, { tankId: 1, ...readings }))).message).toBe('1,000 L sold since the last reading, so the tank should hold about 4,000 L. Another 1,963 L must be sold before 6,600 L fits.');
    await w.as(w.manager, (c) => enterDelivery(c, petrol()));
    const [seen] = await w.as(w.operator, (c) => listDeliveries(c));
    expect([seen.cost, seen.soldBefore]).toEqual([null, null]);
    await refused(w.as(w.operator, (c) => dailyResults(c, 7)));
    await refused(w.as(w.operator, (c) => auditTrail(c, 0, '')));
  });

  it('refuses a fuel that does not match the tank, a second copy of an invoice, and missing details (D1, D4)', async () => {
    expect((await refused(w.as(w.manager, (c) => enterDelivery(c, petrol({ fuelId: 2 }))))).fields.tankId).toBe('Tank 1 holds Petrol 92. Auto Diesel can’t go into it.');
    expect(Object.keys((await refused(w.as(w.manager, (c) => enterDelivery(c, { tankId: 1 })))).fields).sort()).toEqual(['arrivedAt', 'cost', 'driver', 'fuelId', 'invoiceNo', 'litres', 'nozzle-1', 'nozzle-3', 'supplier', 'tankerNo']);
    await w.as(w.manager, (c) => enterDelivery(c, petrol()));
    expect((await refused(w.as(w.operator, (c) => enterDelivery(c, petrol({ invoiceNo: 'a-1' }))))).fields.invoiceNo).toBeTruthy();
  });

  it('puts a truck that comes after the closing readings into the next day', async () => {
    w.clock('2026-12-01', '22:00');
    await readAll(w, 1600, 2300, 4300, 4700);
    w.clock('2026-12-01', '22:30');
    const late = await w.as(w.operator, (c) => enterDelivery(c, petrol({ arrivedAt: '2026-12-01T22:20', 'nozzle-1': '1600', 'nozzle-3': '4300' })));
    await close(w); // the waiting delivery belongs to 2 December, so it does not hold up 1 December
    await w.as(w.manager, (c) => confirmDelivery(c, late.id, '400'));
    expect((await results())[0]).toEqual(['01', 1, 5000, 0, 1900, 0, 3100]);
    expect(await stock()).toEqual([6100, 4000]);
  });

  it('keeps a truck that came before the close on the same day when it is typed in late', async () => {
    w.clock('2026-12-01', '22:05');
    await readAll(w, 1600, 2300, 4300, 4700);
    expect((await refused(w.as(w.operator, (c) => enterDelivery(c, petrol({ 'nozzle-3': '4400' }))))).fields['nozzle-3']).toContain('Higher than tonight');
    await w.as(w.manager, (c) => enterDelivery(c, petrol()));
    await close(w);
    expect((await results())[0]).toEqual(['01', 1, 5000, 3000, 1900, 0, 6100]);
  });

  it('counts a forgotten delivery from the open day, without meter readings', async () => {
    w.clock('2026-12-01', '22:00');
    await readAll(w, 1600, 2300, 4300, 4700);
    await close(w);
    w.clock('2026-12-02', '09:00');
    await w.as(w.manager, (c) => enterDelivery(c, delivery({ litres: '3000' }))); // came at 2:00 PM the day before
    expect((await results())[0]).toEqual(['01', 1, 5000, 0, 1900, 0, 3100]);
    expect(await stock()).toEqual([6100, 4000]);
    expect((await refused(w.as(w.manager, (c) => enterDelivery(c, delivery({ invoiceNo: 'A-2', arrivedAt: '2026-12-02T08:00' }))))).fields['nozzle-1']).toBeTruthy();
  });

  it('can be corrected or taken out until the day is closed (C10)', async () => {
    const { id } = await w.as(w.manager, (c) => enterDelivery(c, petrol()));
    const fix = { supplier: 'Supplier', invoiceNo: 'A-1', tankerNo: 'LX-1', driver: 'Driver', litres: '3300', cost: '400' };
    expect((await refused(w.as(w.manager, (c) => correctDelivery(c, id, fix)))).fields.reason).toBeTruthy();
    await w.as(w.manager, (c) => correctDelivery(c, id, { ...fix, reason: 'Read the invoice wrong' }));
    expect(await stock()).toEqual([7300, 5000]);
    const [now] = await w.as(w.manager, (c) => listDeliveries(c));
    await w.as(w.manager, (c) => cancelDelivery(c, now.id, 'Entered twice'));
    expect(await stock()).toEqual([5000, 5000]); // its meter readings go with it
    expect(await w.db.query('select count(*)::int as n from delivery')).toEqual([{ n: 2 }]);
  });

  it('corrects a reading taken at a delivery, but not past the readings around it (C10)', async () => {
    await w.as(w.operator, (c) => enterDelivery(c, petrol()));
    w.clock('2026-12-01', '22:00');
    await readAll(w, 1600, 2300, 4300, 4700);
    const [{ id }] = await w.db.query<{ id: number }>(`select id from meter_entry where kind = 'delivery' and nozzle_id = 1`);
    await refused(w.as(w.manager, (c) => correctReading(c, id, '1601', 'typo')));
    await w.as(w.manager, (c) => correctReading(c, id, '1050', 'typo'));
    expect(await stock()).toEqual([3100, 4000]);
  });
});

describe('stock adjustments', () => {
  it('lets the manager adjust up to 10 L alone and asks the owner above that (C5, P8)', async () => {
    const adjust = (user: World['owner'], litres: string, direction = 'out') => w.as(user, (c) => adjustStock(c, { tankId: 1, direction, litres, kind: 'Spill', reason: 'Hose leaked' }));
    await refused(adjust(w.operator, '5'));
    expect((await adjust(w.manager, '10')).waiting).toBe(false);
    expect((await adjust(w.manager, '10.5')).waiting).toBe(true);
    expect(await stock()).toEqual([4990, 5000]);
    const [{ id }] = await w.db.query<{ id: number }>(`select id from stock_adjustment where status = 'waiting'`);
    await refused(w.as(w.manager, (c) => decideAdjustment(c, id, true)));
    await w.as(w.owner, (c) => decideAdjustment(c, id, true));
    expect(await stock()).toEqual([4979.5, 5000]);
    expect((await adjust(w.owner, '100', 'in')).waiting).toBe(false);
    expect(await stock()).toEqual([5079.5, 5000]);
  });
});

describe('corrections after the day is closed', () => {
  beforeEach(async () => {
    w.clock('2026-12-01', '14:00');
    await w.as(w.manager, (c) => enterDelivery(c, delivery({ litres: '3000', 'nozzle-1': '1000', 'nozzle-3': '3000' })));
    w.clock('2026-12-01', '22:00');
    await readAll(w, 1500, 2300, 3500, 4300);
    await close(w);
    w.clock('2026-12-02', '22:00');
    await readAll(w, 2000, 2600, 4000, 4600);
    await close(w);
  });
  const books = async () => (await results()).filter((r) => r[1] === 1).map((r) => r[6]);

  it('counts only when the owner approves, and then moves every later day (C3, C6)', async () => {
    expect(await books()).toEqual([6000, 7000]);
    const [d] = await w.as(w.manager, (c) => listDeliveries(c));
    await refused(w.as(w.manager, (c) => correctDelivery(c, d.id, { ...delivery(), reason: 'x' })));
    expect(await w.as(w.manager, (c) => askCorrection(c, { kind: 'delivery_litres', subjectId: d.id, value: '3300', reason: 'Invoice says 3,300' }))).toEqual({ waiting: true });
    expect(await books()).toEqual([6000, 7000]);
    const [asked] = await w.as(w.owner, (c) => waitingCorrections(c));
    await refused(w.as(w.manager, (c) => decideCorrection(c, asked.id, true)));
    await w.as(w.owner, (c) => decideCorrection(c, asked.id, true));
    expect(await books()).toEqual([6300, 7300]);
    // The old results stay on record
    expect(await w.db.query('select count(*)::int as n from daily_tank_result where tank_id = 1')).toEqual([{ n: 4 }]);
  });

  it('changes nothing when the owner refuses', async () => {
    const [d] = await w.as(w.manager, (c) => listDeliveries(c));
    await w.as(w.manager, (c) => askCorrection(c, { kind: 'delivery_cancel', subjectId: d.id, reason: 'Entered twice' }));
    const [asked] = await w.as(w.owner, (c) => waitingCorrections(c));
    await w.as(w.owner, (c) => decideCorrection(c, asked.id, false));
    expect(await books()).toEqual([6000, 7000]);
  });

  it('corrects a starting figure', async () => {
    const [{ id }] = await w.db.query<{ id: number }>('select id from tank_start where tank_id = 1');
    expect(await w.as(w.owner, (c) => askCorrection(c, { kind: 'starting_figure', subjectId: id, value: '4500', reason: 'Estimate was high' }))).toEqual({ waiting: false });
    expect(await books()).toEqual([5500, 6500]);
  });

  it('corrects a closed meter reading when the owner approves, and keeps the old one (C11, C1)', async () => {
    const [{ id }] = await w.db.query<{ id: number }>('select id from meter_entry where nozzle_id = 1 and reading = 1500');
    const ask = { kind: 'closing_reading' as const, subjectId: id, value: '1600', reason: 'Typed wrong' };
    await refused(w.as(w.operator, (c) => askCorrection(c, ask)));
    expect(await w.as(w.manager, (c) => askCorrection(c, ask))).toEqual({ waiting: true });
    expect(await books()).toEqual([6000, 7000]);
    const [asked] = await w.as(w.owner, (c) => waitingCorrections(c));
    await refused(w.as(w.manager, (c) => decideCorrection(c, asked.id, true)));
    await w.as(w.owner, (c) => decideCorrection(c, asked.id, true));
    // 100 L more sold on the 1st, and 100 L less on the 2nd
    expect(await books()).toEqual([6000, 6900]);
    expect(await w.db.query(`select reading::float8 as reading, replaced_by_id is null as live from meter_entry where nozzle_id = 1 and kind = 'closing' and stock_day_id = (select stock_day_id from meter_entry where id = $1) order by id`, [id]))
      .toEqual([{ reading: 1500, live: false }, { reading: 1600, live: true }]);
  });

  it('refuses a closed meter reading that does not fit the next day, and all of them when the owner turns this off (C11)', async () => {
    const [{ id }] = await w.db.query<{ id: number }>('select id from meter_entry where nozzle_id = 1 and reading = 1500');
    const ask = (value: string) => w.as(w.owner, (c) => askCorrection(c, { kind: 'closing_reading', subjectId: id, value, reason: 'Typed wrong' }));
    await refused(ask('999999'));
    expect(await books()).toEqual([6000, 7000]);
    await w.as(w.owner, (c) => changeSetting(c, 'closed_meter_corrections', null, 'off'));
    expect((await refused(ask('1600'))).message).toContain('final');
  });
});

describe('low stock alerts', () => {
  const alerts = async () => (await openAlerts(w.db)).map((a) => [a.tankId, a.level]);

  it('stay until a delivery clears them (L4)', async () => {
    w.clock('2026-12-01', '22:00');
    await readAll(w, 1450, 2100, 3450, 4100);
    await close(w);
    // Petrol: 4,100 left, 3,645 usable, 2.03 days of 1,800. Diesel: 4,800 left, 4,345 usable, 4.3 days of 1,000
    expect(await alerts()).toEqual([[1, 'low']]);
    await w.as(w.owner, (c) => adjustStock(c, { tankId: 1, direction: 'in', litres: '3000', kind: 'Other', reason: 'Test' }));
    expect(await alerts()).toEqual([[1, 'low']]);
    w.clock('2026-12-02', '10:00');
    await w.as(w.manager, (c) => enterDelivery(c, delivery({ arrivedAt: '2026-12-02T10:00', litres: '1500', 'nozzle-1': '1450', 'nozzle-3': '3450' })));
    expect(await alerts()).toEqual([]);
  });

  it('come a day earlier before a holiday, and follow the owner’s limits (L11, P11)', async () => {
    w.clock('2026-12-01', '22:00');
    await readAll(w, 1100, 2600, 3100, 4600); // diesel: 3,800 left, 3,345 usable, 3.3 days
    await close(w);
    expect(await alerts()).toEqual([[1, 'low']]); // petrol: 4,800 left, 4,345 usable, 2.4 days
    await w.as(w.manager, (c) => addHoliday(c, { day: '2026-12-03', name: 'Test holiday' }));
    const diesel = async () => (await tankLevels({ sql: w.db, now: w.now }))[1].check;
    expect((await diesel()).level).toBe('low');
    await refused(w.as(w.manager, (c) => changeSetting(c, 'off_day_extra_days', null, '0')));
    await w.as(w.owner, (c) => changeSetting(c, 'off_day_extra_days', null, '0'));
    expect((await diesel()).level).toBe('ok');
  });

  it('use the average once 7 days are closed, and normal sales until then (L3, L8)', async () => {
    let n = [1000, 2000, 3000, 4000];
    for (let d = 1; d <= 7; d++) {
      expect((await tankLevels({ sql: w.db, now: w.now }))[0].use).toEqual({ litres: 1800, from: 'normal' });
      w.clock(`2026-12-0${d}`, '22:00');
      n = [n[0] + 100, n[1] + 50, n[2] + 200, n[3] + 50];
      await readAll(w, n[0], n[1], n[2], n[3]);
      await close(w);
    }
    expect((await tankLevels({ sql: w.db, now: w.now })).map((t) => t.use)).toEqual([{ litres: 300, from: 'average' }, { litres: 100, from: 'average' }]);
    expect(await w.as(w.owner, (c) => sales(c, 'week', null))).toMatchObject({ from: '2026-12-01', to: '2026-12-07', sold: 2800, delivered: 0 });
  });
});

describe('setup and records', () => {
  it('adds a tank and nozzle while running, and switches a nozzle off from the next day (T7)', async () => {
    await w.as(w.manager, (c) => saveTank(c, null, { name: 'Tank 3', fuelId: 1, capacity: '5000', safeFillPct: '95', deadStockPct: '5', start: '2000' }));
    await w.as(w.manager, (c) => addNozzle(c, { pumpId: 2, name: 'Nozzle 2', tankId: 3, start: '50' }));
    await w.as(w.manager, (c) => switchOff(c, 'nozzle', 4, true));
    w.clock('2026-12-01', '22:00');
    await w.as(w.operator, (c) => saveClosing(c, 1, { 'nozzle-1': 1100, 'nozzle-2': 2100 }));
    await w.as(w.operator, (c) => saveClosing(c, 2, { 'nozzle-3': 3100, 'nozzle-5': 150 }));
    expect((await refused(close(w))).message).toContain('Pump 3'); // still read on its last day
    await w.as(w.operator, (c) => saveClosing(c, 3, { 'nozzle-4': 4100 }));
    await close(w);
    expect(await stock()).toEqual([4800, 4800, 1900]);
    expect((await nozzleStates(w.db, (await openDay(w.db))!)).map((s) => s.nozzle.id)).toEqual([1, 2, 3, 5]);
  });

  it('keeps every record: nothing can be deleted and the audit trail cannot be changed (C1, C9)', async () => {
    await expect(w.db.query('delete from meter_entry')).rejects.toThrow('records are kept');
    await expect(w.db.query('truncate audit_entry')).rejects.toThrow('records are kept');
    await expect(w.db.query(`update audit_entry set summary = 'x'`)).rejects.toThrow('records are kept');
    const { rows } = await w.as(w.owner, (c) => auditTrail(c, 0, 'station started'));
    expect(rows).toMatchObject([{ who: 'Test Manager', summary: 'Starting figures at the close of 30 November 2026' }]);
  });
});
