import { beforeEach, describe, expect, it } from 'vitest';
import { closingBlockers, dailyResults } from '@/server/closing';
import { askCorrection, decideCorrection, waitingCorrections } from '@/server/corrections';
import { checkArrival, enterDelivery } from '@/server/deliveries';
import { correctReading, nozzleStates, recordMeterEvent, saveClosing } from '@/server/readings';
import { dayShifts, setShifts } from '@/server/shifts';
import { cancelShift, checkShift, entryDay, markShift, saveShift, shiftSales, turnsOf, unmarkShift } from '@/server/shift-readings';
import { openDay, type Day } from '@/server/station';
import { currentStock, openAlerts } from '@/server/stock';
import { close, delivery, newStation, refused, start, withoutShifts, type World } from './helpers';

let w: World;
beforeEach(async () => { w = await newStation(); await start(w); });

// The seeded shifts (R12): Pump 1 has 1 and 2, Pump 2 has 3 and 4, Pump 3 has 5 and 6
const PUMP_OF: Record<number, number[]> = { 1: [1, 2], 2: [1, 2], 3: [3], 4: [3], 5: [4], 6: [4] };
const typed = (shift: number, values: (number | string)[]) => Object.fromEntries(PUMP_OF[shift].map((n, i) => [`nozzle-${n}`, values[i]]));
const D1 = '2026-12-01', D2 = '2026-12-02';
const read = (shift: number, values: number[], day = D1) => w.as(w.operator, (c) => saveShift(c, shift, day, typed(shift, values)));
const manager = () => ({ sql: w.db, user: w.manager, now: w.now });
const today = async () => (await openDay(w.db))!;
const turns = async (day?: Day) => { const d = day ?? (await today()); return turnsOf(d, await nozzleStates(w.db, d), w.now, '22:00'); };
const status = async () => (await turns()).map((t) => [t.name, t.status]);
const sold = async (day: Day) => (await shiftSales(manager(), await turns(day))).map((s) => [s.pump, s.name, s.fuels && Object.values(s.fuels), s.joined]);
const results = async () => (await dailyResults(manager(), 60)).map((r) => [r.day.slice(8), r.tankId, r.opening, r.sold, r.book]);
const stock = async () => (await currentStock(w.db)).map((s) => s.now);
const entryId = async (shift: number, nozzle: number) => (await w.db.query<{ id: number }>('select id from meter_entry where pump_shift_id = $1 and nozzle_id = $2 and replaced_by_id is null and cancelled_at is null', [shift, nozzle]))[0].id;

/** Every shift of a day: petrol 200 + 400 + 300 + 500, diesel 100 + 200 + 150 + 250 */
async function wholeDay(day = D1, from = [1000, 2000, 3000, 4000]) {
  const [a, b, c, d] = from;
  w.clock(day, '11:05'); await read(3, [c + 400], day); await read(5, [d + 200], day);
  w.clock(day, '13:35'); await read(1, [a + 200, b + 100], day);
  w.clock(day, '20:35'); await read(4, [c + 900], day); await read(6, [d + 450], day);
  w.clock(day, '21:35'); await read(2, [a + 500, b + 250], day);
}

describe('shift readings', () => {
  it('follow the shift times of each pump (R12)', async () => {
    w.clock(D1, '08:00');
    expect(await status()).toEqual([
      ['Pump 2, 7:00 AM to 11:00 AM', 'open'], ['Pump 3, 7:00 AM to 11:00 AM', 'open'], ['Pump 1, 5:00 AM to 1:30 PM', 'open'],
      ['Pump 2, 4:00 PM to 8:30 PM', 'later'], ['Pump 3, 4:00 PM to 8:30 PM', 'later'], ['Pump 1, 1:30 PM to 9:30 PM', 'later'],
    ]);
    expect((await refused(read(4, [3100]))).message).toBe('This shift starts at 4:00 PM on 1 Dec.');
  });

  it('close the day with the last reading of each nozzle, without another one at 10:00 PM (R1, R5, R13, R14)', async () => {
    await wholeDay();
    const day = await today();
    expect(await sold(day)).toEqual([
      ['Pump 2', '7:00 AM to 11:00 AM', [400], false], ['Pump 3', '7:00 AM to 11:00 AM', [200], false], ['Pump 1', '5:00 AM to 1:30 PM', [200, 100], false],
      ['Pump 2', '4:00 PM to 8:30 PM', [500], false], ['Pump 3', '4:00 PM to 8:30 PM', [250], false], ['Pump 1', '1:30 PM to 9:30 PM', [300, 150], false],
    ]);
    w.clock(D1, '22:00');
    expect((await refused(w.as(w.operator, (c) => saveClosing(c, 1, { 'nozzle-1': 1500, 'nozzle-2': 2250 })))).message).toContain('at the end of each shift');
    await close(w);
    expect(await results()).toEqual([['01', 1, 5000, 1400, 3600], ['01', 2, 5000, 700, 4300]]);
    expect(await w.db.query('select closing_reading::float8 as r from daily_nozzle_result order by nozzle_id')).toEqual([{ r: 1500 }, { r: 2250 }, { r: 3900 }, { r: 4450 }]);
    expect((await nozzleStates(w.db, await today())).map((s) => s.opening)).toEqual([1500, 2250, 3900, 4450]);
    await wholeDay(D2, [1500, 2250, 3900, 4450]);
    await close(w);
    expect((await results()).slice(0, 2)).toEqual([['02', 1, 3600, 1400, 2200], ['02', 2, 4300, 700, 3600]]);
  });

  it('hold up the close until all of them are in or marked (R14, R15)', async () => {
    w.clock(D1, '13:35');
    await read(1, [1200, 2100]);
    w.clock(D1, '20:35');
    await read(4, [3900]); // the morning shift of Pump 2 was forgotten
    expect((await refused(read(3, [3400]))).message).toContain('A later shift');
    w.clock(D1, '21:35');
    await read(2, [1500, 2250]);
    expect((await refused(close(w))).message).toBe('Shift readings are not in yet for Pump 2, 7:00 AM to 11:00 AM; Pump 3, 7:00 AM to 11:00 AM; Pump 3, 4:00 PM to 8:30 PM.');
    await refused(w.as(w.operator, (c) => markShift(c, 3, { why: 'not_read' })));
    expect((await refused(w.as(w.manager, (c) => markShift(c, 3, {})))).fields.why).toBeTruthy();
    await w.as(w.manager, (c) => markShift(c, 3, { why: 'not_read', note: 'Forgotten' }));
    await w.as(w.manager, (c) => markShift(c, 5, { why: 'not_worked' }));
    await w.as(w.manager, (c) => markShift(c, 6, { why: 'not_worked' }));
    expect((await refused(read(5, [4100]))).message).toContain('having no readings');
    await w.as(w.manager, (c) => unmarkShift(c, 6));
    expect(await closingBlockers(manager(), await today())).toEqual(['Shift readings are not in yet for Pump 3, 4:00 PM to 8:30 PM.', 'The money is not in yet for Pump 2, 7:00 AM to 11:00 AM.']);
    await w.as(w.manager, (c) => markShift(c, 6, { why: 'not_worked' }));
    const day = await today();
    await close(w);
    // Pump 2's evening reading covers both of its shifts. Pump 3 did not run, so its closing reading is the one from the day before.
    expect(await sold(day)).toEqual([
      ['Pump 2', '7:00 AM to 11:00 AM', null, false], ['Pump 3', '7:00 AM to 11:00 AM', null, false], ['Pump 1', '5:00 AM to 1:30 PM', [200, 100], false],
      ['Pump 2', '4:00 PM to 8:30 PM', [900], true], ['Pump 3', '4:00 PM to 8:30 PM', null, false], ['Pump 1', '1:30 PM to 9:30 PM', [300, 150], false],
    ]);
    expect(await results()).toEqual([['01', 1, 5000, 1400, 3600], ['01', 2, 5000, 250, 4750]]);
    expect((await nozzleStates(w.db, await today())).map((s) => s.opening)).toEqual([1500, 2250, 3900, 4000]);
  });

  it('close with the last worked shift when the evening shift did not run', async () => {
    await wholeDay();
    await w.as(w.manager, (c) => cancelShift(c, 4, 'Entered for the wrong pump'));
    await w.as(w.manager, (c) => markShift(c, 4, { why: 'not_worked' }));
    await close(w);
    expect((await results())[0]).toEqual(['01', 1, 5000, 900, 4100]);
    expect((await nozzleStates(w.db, await today()))[2].opening).toBe(3400);
  });

  it('move the stock during the day, but raise a low stock warning only at the close (L1, L12)', async () => {
    w.clock(D1, '11:05');
    await read(3, [7300]); // petrol: 700 L left, 245 usable
    expect(await stock()).toEqual([700, 5000]);
    expect(await openAlerts(w.db)).toEqual([]);
    await read(5, [4000]);
    w.clock(D1, '13:35'); await read(1, [1000, 2000]);
    w.clock(D1, '20:35'); await read(4, [7300]); await read(6, [4000]);
    w.clock(D1, '21:35'); await read(2, [1000, 2000]);
    expect(await openAlerts(w.db)).toEqual([]);
    await close(w);
    expect((await openAlerts(w.db)).map((a) => [a.tankId, a.level])).toEqual([[1, 'very_low']]);
  });

  it('show the operator only what the pump sold since its last shift, and check each number (R6, R8)', async () => {
    w.clock(D1, '13:35');
    await read(1, [1200, 2100]);
    expect((await refused(read(1, [1300, 2200]))).message).toContain('already saved');
    w.clock(D1, '21:35');
    expect((await w.as(w.operator, (c) => checkShift(c, 2, D1, typed(2, [1500, 2100])))).map((c) => c.sold)).toEqual([300, 0]);
    expect((await refused(w.as(w.operator, (c) => saveShift(c, 2, D1, typed(2, [1199, '']))))).fields).toEqual({
      'nozzle-1': 'Lower than the reading at the end of the last shift, 1,200.0. Check the meter. If that reading was wrong, ask the manager to correct it.', 'nozzle-2': 'Enter this reading.',
    });
    await refused(shiftSales({ ...manager(), user: w.operator }, await turns()));
  });

  it('can be entered the next morning, and the next day starts while the manager has not closed yet', async () => {
    w.clock(D1, '11:05'); await read(3, [3400]); await read(5, [4200]);
    w.clock(D1, '13:35'); await read(1, [1200, 2100]);
    w.clock(D1, '20:35'); await read(4, [3900]); await read(6, [4450]);
    w.clock(D2, '08:00');
    expect((await entryDay(w.db, w.now))?.day.day).toBe(D1);
    expect((await refused(read(2, [1500, 2250], D2))).message).toContain('no longer asked for');
    await read(2, [1500, 2250]);
    expect((await entryDay(w.db, w.now))?.day.day).toBe(D2);
    w.clock(D2, '11:05');
    expect((await refused(read(3, [4000], D1))).message).toContain('no longer asked for'); // a page left open since yesterday
    await read(3, [4000], D2);
    await close(w);
    expect(await results()).toEqual([['01', 1, 5000, 1400, 3600], ['01', 2, 5000, 700, 4300]]);
    expect(await stock()).toEqual([3500, 4300]);
  });
});

describe('correcting shift readings', () => {
  it('is up to the manager until the day is closed (C2)', async () => {
    w.clock(D1, '13:35');
    await read(1, [1900, 2100]);
    const id = await entryId(1, 1);
    await refused(w.as(w.operator, (c) => correctReading(c, id, '1200', 'typo')));
    await w.as(w.manager, (c) => correctReading(c, id, '1200', 'Typed 9 for 2'));
    expect(await stock()).toEqual([4800, 4900]);
    await refused(w.as(w.operator, (c) => cancelShift(c, 1, 'Wrong shift')));
    await w.as(w.manager, (c) => cancelShift(c, 1, 'Wrong shift'));
    await refused(w.as(w.manager, (c) => cancelShift(c, 1, 'Again')));
    expect(await stock()).toEqual([5000, 5000]);
    expect(await w.db.query(`select count(*)::int as n from meter_entry where kind = 'shift'`)).toEqual([{ n: 3 }]); // all kept (C1)
    await read(1, [1200, 2100]);
  });

  it('needs the owner after the close, and moves the days after it (C11, C6)', async () => {
    await wholeDay();
    await close(w);
    await wholeDay(D2, [1500, 2250, 3900, 4450]);
    const day = await today();
    await close(w);
    const id = await entryId(4, 3), first = (await w.db.query<Day>(`select id, day::text as day, closed_at as "closedAt" from stock_day where day = '${D1}'`))[0];
    await refused(w.as(w.manager, (c) => correctReading(c, id, '3800', 'typo')));
    await w.as(w.manager, (c) => askCorrection(c, { kind: 'closing_reading', subjectId: id, value: '3800', reason: 'Typed 9 for 8' }));
    const [asked] = await waitingCorrections({ ...manager(), user: w.owner });
    expect(asked.what).toBe('Shift reading of Pump 2, Petrol 92, on 1 Dec, 4:00 PM to 8:30 PM');
    await w.as(w.owner, (c) => decideCorrection(c, asked.id, true));
    // 100 L less on the first day and 100 L more on the second, whose morning reading was right
    expect((await results()).filter((r) => r[1] === 1)).toEqual([['02', 1, 3700, 1500, 2200], ['01', 1, 5000, 1300, 3700]]);
    expect((await sold(first))[3]).toEqual(['Pump 2', '4:00 PM to 8:30 PM', [400], false]);
    expect((await sold(day))[0]).toEqual(['Pump 2', '7:00 AM to 11:00 AM', [500], false]);
  });

  it('follows meter tests and a replaced meter, also after the last shift (R6, R7)', async () => {
    w.clock(D1, '10:00');
    await w.as(w.manager, (c) => recordMeterEvent(c, { kind: 'test', nozzleId: 3, testLitres: 20 }));
    w.clock(D1, '11:05'); await read(3, [3420]); await read(5, [4200]);
    w.clock(D1, '13:35'); await read(1, [1200, 2100]);
    w.clock(D1, '20:35'); await read(4, [3920]); await read(6, [4450]);
    w.clock(D1, '21:35'); await read(2, [1500, 2250]);
    w.clock(D1, '21:50');
    await w.as(w.manager, (c) => recordMeterEvent(c, { kind: 'replaced', nozzleId: 3, oldReading: 3920, newReading: 10 }));
    await close(w);
    expect((await results())[0]).toEqual(['01', 1, 5000, 1400, 3600]);
    expect((await nozzleStates(w.db, await today()))[2].opening).toBe(10);
  });
});

describe('deliveries between shifts', () => {
  const truck = (over = {}) => delivery({ litres: '3000', arrivedAt: `${D1}T10:00`, 'nozzle-1': '1100', 'nozzle-3': '3200', ...over });

  it('go before the shift readings when the truck came first and is typed in later', async () => {
    w.clock(D1, '11:05'); await read(3, [3400]);
    w.clock(D1, '13:35'); await read(1, [1200, 2100]);
    w.clock(D1, '15:00');
    expect((await refused(w.as(w.manager, (c) => enterDelivery(c, truck({ 'nozzle-3': '3401' }))))).fields['nozzle-3']).toContain('Higher than the next reading, 3,400.0 at 11:05 AM');
    const seen = await w.as(w.operator, (c) => checkArrival(c, truck()));
    expect(seen.readings.map((r) => [r.last, r.error])).toEqual([[1000, ''], [3000, '']]);
    await w.as(w.manager, (c) => enterDelivery(c, truck()));
    expect((await sold(await today())).map((s) => s[2])).toEqual([[400], null, [200, 100], null, null, null]);
    expect(await stock()).toEqual([7400, 4900]);
  });

  it('go after them when the truck came later, also in the same minute', async () => {
    w.clock(D1, '11:05'); await read(3, [3400]);
    const e = await refused(w.as(w.manager, (c) => enterDelivery(c, truck({ arrivedAt: `${D1}T11:05` }))));
    expect(e.fields['nozzle-3']).toContain('Lower than the reading at the end of the last shift, 3,400.0');
    await w.as(w.manager, (c) => enterDelivery(c, truck({ arrivedAt: `${D1}T11:05`, 'nozzle-3': '3400' })));
    w.clock(D1, '13:35');
    expect((await refused(read(1, [1099, 2100]))).fields['nozzle-1']).toContain('Lower than the reading at the delivery');
  });

  it('count for the day until 10:00 PM, and for the next day after that (R1)', async () => {
    await wholeDay();
    w.clock(D1, '22:20');
    const last = { 'nozzle-1': '1500', 'nozzle-3': '3900' };
    await w.as(w.manager, (c) => enterDelivery(c, truck({ arrivedAt: `${D1}T21:45`, ...last })));
    await w.as(w.manager, (c) => enterDelivery(c, truck({ arrivedAt: `${D1}T22:15`, invoiceNo: 'A-2', litres: '1000', ...last })));
    await close(w);
    expect((await results())[0]).toEqual(['01', 1, 5000, 1400, 6600]);
    expect(await stock()).toEqual([7600, 4300]);
  });
});

describe('shift times', () => {
  const change = (input: Record<string, string>, pump = 2) => w.as(w.manager, (c) => setShifts(c, pump, input));
  const of = async (day: string, pump = 2) => (await dayShifts(w.db, { id: 0, day })).filter((s) => s.pumpId === pump).map((s) => [s.starts, s.ends]);

  it('change from a chosen day, and older days keep theirs (R15)', async () => {
    await refused(w.as(w.operator, (c) => setShifts(c, 2, { from: D2 })));
    await change({ from: D2, 'starts-1': '06:30', 'ends-1': '11:00', 'starts-2': '16:00', 'ends-2': '20:30' });
    expect([await of(D1), await of(D2)]).toEqual([[['07:00', '11:00'], ['16:00', '20:30']], [['06:30', '11:00'], ['16:00', '20:30']]]);
    // A second change takes the place of the first one
    await change({ from: '2026-12-05', 'starts-1': '08:00', 'ends-1': '20:00' });
    await change({ from: D2, 'starts-1': '07:00', 'ends-1': '11:00', 'starts-2': '16:00', 'ends-2': '20:30' });
    expect([await of(D1), await of(D2), await of('2026-12-09')]).toEqual(Array(3).fill([['07:00', '11:00'], ['16:00', '20:30']]));
    await expect(w.db.query('delete from pump_shift')).rejects.toThrow('records are kept');
  });

  it('refuse times that make no sense, closed days, and shifts that already have readings', async () => {
    const e = await refused(change({ from: '2026-11-30', 'starts-1': '07:00', 'ends-1': '06:00', 'starts-2': '16:00', 'ends-2': '22:30', 'starts-3': '17:00', 'ends-3': '18:00', 'starts-4': '19:00' }));
    expect(Object.keys(e.fields).sort()).toEqual(['ends-1', 'ends-2', 'ends-4', 'from', 'starts-3']);
    w.clock(D1, '11:05'); await read(3, [3400]);
    expect((await refused(change({ from: D1, 'starts-1': '07:00', 'ends-1': '12:00' }))).message).toBe('The shift from 7:00 AM to 11:00 AM already has an entry for 1 Dec. Choose 2 Dec or later.');
    await change({ from: D2 });
    expect(await of(D2)).toEqual([]);
  });

  it('are not needed: a pump without shifts is read once at the close, next to pumps that have them', async () => {
    await withoutShifts(w);
    await change({ from: D1, 'starts-1': '07:00', 'ends-1': '20:30' });
    w.clock(D1, '20:35');
    const [{ id }] = await w.db.query<{ id: number }>('select max(id)::int as id from pump_shift');
    await w.as(w.operator, (c) => saveShift(c, id, D1, { 'nozzle-3': '3900' }));
    w.clock(D1, '22:00');
    expect((await refused(close(w))).message).toBe('Closing readings are missing for Pump 1, nozzle 1; Pump 1, nozzle 2; Pump 3.');
    await w.as(w.operator, (c) => saveClosing(c, 1, { 'nozzle-1': 1500, 'nozzle-2': 2250 }));
    await w.as(w.operator, (c) => saveClosing(c, 3, { 'nozzle-4': 4450 }));
    await close(w);
    expect(await results()).toEqual([['01', 1, 5000, 1400, 3600], ['01', 2, 5000, 700, 4300]]);
  });
});
