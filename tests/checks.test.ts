import { beforeEach, describe, expect, it } from 'vitest';
import { checkStart, countDifferences, latestWater, openDifferences, saveStart, saveWater, settleDifference, startTurns } from '@/server/checks';
import { askCorrection, decideCorrection, waitingCorrections } from '@/server/corrections';
import { correctReading, nozzleStates } from '@/server/readings';
import { changeSetting } from '@/server/settings';
import { entryDay, markShift, saveShift, turnsOf } from '@/server/shift-readings';
import { openDay } from '@/server/station';
import { currentStock } from '@/server/stock';
import { close, newStation, refused, start, type World } from './helpers';

let w: World;
beforeEach(async () => { w = await newStation(); await start(w); });

// Shifts 3 and 4 are Pump 2, which has nozzle 3. It starts at 3,000.
const D1 = '2026-12-01', D2 = '2026-12-02', n3 = (v: number | string) => ({ 'nozzle-3': v });
const check = (shift: number, values: Record<string, number | string>, day = D1) => w.as(w.operator, (c) => saveStart(c, shift, day, values));
const end = (shift: number, values: Record<string, number | string>, day = D1) => w.as(w.operator, (c) => saveShift(c, shift, day, values));
const open = async () => { const e = (await entryDay(w.db, w.now))!; return (await startTurns(w.db, e.day, turnsOf(e.day, e.states, w.now, '22:00'), w.now)).filter((s) => s.open).map((s) => s.turn.shift!.id); };
const differences = async () => (await openDifferences(w.db)).map((d) => [d.label, d.day, d.shift, d.reading, d.last]);

describe('the check before a shift (R10)', () => {
  it('opens an hour before the shift, once the shift before it is done, and closes when the shift ends', async () => {
    w.clock(D1, '05:30');
    expect(await open()).toEqual([1]);
    w.clock(D1, '06:00');
    expect(await open()).toEqual([1, 3, 5]);
    w.clock(D1, '15:30');
    expect(await open()).toEqual([]); // the morning shifts are over, and their readings come first
    expect((await refused(check(4, n3(3000)))).message).toContain('can’t be entered now');
    await end(3, n3(3400));
    expect(await open()).toEqual([4]);
    await check(4, n3(3400));
    expect((await refused(check(4, n3(3400)))).message).toContain('already saved');
    await w.as(w.manager, (c) => markShift(c, 5, { why: 'not_worked' }));
    expect(await open()).toEqual([6]);
  });

  it('says nothing when the meters match, and never changes the opening reading or the stock (R5)', async () => {
    w.clock(D1, '06:55');
    expect((await refused(check(3, n3('abc')))).fields).toEqual({ 'nozzle-3': 'Use numbers only.' });
    expect(await check(3, n3(3000))).toEqual({ different: false });
    expect(await differences()).toEqual([]);
    w.clock(D1, '06:58');
    const [c] = await w.as(w.operator, (x) => checkStart(x, 5, D1, { 'nozzle-4': 4060 }));
    expect(c.warn).toContain('different from the last reading');
    expect(c.warn).not.toMatch(/\d/); // the operator is not told the number on record
    expect(await check(5, { 'nozzle-4': 4060 })).toEqual({ different: true });
    expect(await differences()).toEqual([['Pump 3', D1, '7:00 AM to 11:00 AM', 4060, 4000]]);
    expect((await currentStock(w.db)).map((s) => s.now)).toEqual([5000, 5000]);
    expect((await nozzleStates(w.db, (await openDay(w.db))!))[3]).toMatchObject({ opening: 4000, last: 4000 });
  });

  it('is settled by a written cause', async () => {
    w.clock(D1, '06:55');
    await check(3, n3(3010));
    const [{ id }] = await openDifferences(w.db);
    await refused(w.as(w.operator, (c) => settleDifference(c, id, 'Pumped at night')));
    expect((await refused(w.as(w.manager, (c) => settleDifference(c, id, ' ')))).fields.cause).toBeTruthy();
    await w.as(w.manager, (c) => settleDifference(c, id, 'Pumped at night'));
    expect(await countDifferences(w.db)).toBe(0);
    await refused(w.as(w.manager, (c) => settleDifference(c, id, 'Again')));
    w.clock(D1, '11:05');
    await end(3, n3(3400)); // the 10 L are part of this shift
    expect((await currentStock(w.db))[0].now).toBe(4600);
  });

  it('is settled when the manager corrects the typing mistake on the same day (C2)', async () => {
    w.clock(D1, '11:05');
    await end(3, n3(3500));
    w.clock(D1, '15:55');
    await check(4, n3(3400));
    const [d] = await openDifferences(w.db);
    expect(d.entry).toMatchObject({ kind: 'shift', day: D1, closed: false, by: 'Test Operator' });
    await w.as(w.manager, (c) => correctReading(c, d.entry!.id, '3400', 'Typed 5 for 4'));
    expect(await differences()).toEqual([]);
  });

  it('is settled the next morning when the owner approves the correction (C11)', async () => {
    w.clock(D1, '11:05'); await end(3, n3(3400)); await end(5, { 'nozzle-4': 4200 });
    w.clock(D1, '13:35'); await end(1, { 'nozzle-1': 1200, 'nozzle-2': 2100 });
    w.clock(D1, '20:35'); await end(4, n3(3800)); await end(6, { 'nozzle-4': 4450 });
    w.clock(D1, '21:35'); await end(2, { 'nozzle-1': 1500, 'nozzle-2': 2250 });
    await close(w);
    w.clock(D2, '06:55');
    await check(3, n3(3900), D2);
    const [d] = await openDifferences(w.db);
    expect(d.entry).toMatchObject({ kind: 'shift', day: D1, closed: true });
    expect(await countDifferences(w.db)).toBe(1);
    await w.as(w.manager, (c) => askCorrection(c, { kind: 'closing_reading', subjectId: d.entry!.id, value: '3900', reason: 'Typed 8 for 9' }));
    expect(await differences()).toHaveLength(1);
    await w.as(w.owner, async (c) => decideCorrection(c, (await waitingCorrections(c))[0].id, true));
    expect(await differences()).toEqual([]);
    expect((await currentStock(w.db))[0].now).toBe(3600);
    await expect(w.db.query('delete from start_check')).rejects.toThrow('records are kept');
  });
});

describe('the water check (R4, R11)', () => {
  it('is saved by the manager for every tank, and the newest one counts', async () => {
    w.clock(D1, '22:00');
    await refused(w.as(w.operator, (c) => saveWater(c, { 'water-1': 0, 'water-2': 0 })));
    expect((await refused(w.as(w.manager, (c) => saveWater(c, { 'water-1': '1.5', 'water-2': '' })))).fields).toEqual({ 'water-2': 'Enter the depth, or 0 when there is no water.' });
    expect((await refused(w.as(w.manager, (c) => saveWater(c, { 'water-1': '150', 'water-2': '0' })))).fields['water-1']).toContain('too deep');
    expect(await latestWater(w.db)).toEqual([]);
    expect(await w.as(w.manager, (c) => saveWater(c, { 'water-1': '2.5', 'water-2': '2.6' }))).toEqual({ over: ['Tank 2'] });
    await w.as(w.manager, (c) => saveWater(c, { 'water-1': '2.5', 'water-2': '0' }));
    expect((await latestWater(w.db)).map((x) => [x.tankId, x.depth, x.day])).toEqual([[1, 2.5, D1], [2, 0, D1]]);
    await w.as(w.owner, (c) => changeSetting(c, 'water_limit_cm', null, '2'));
    expect(await w.as(w.manager, (c) => saveWater(c, { 'water-1': '2.5', 'water-2': '0' }))).toEqual({ over: ['Tank 1'] });
    // It is not turned into litres while the tanks have no correct dip chart
    expect((await currentStock(w.db)).map((s) => s.now)).toEqual([5000, 5000]);
    await expect(w.db.query('update water_check set depth_cm = 0')).rejects.toThrow('records are kept');
  });
});
