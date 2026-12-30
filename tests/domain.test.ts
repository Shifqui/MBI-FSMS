import { describe, expect, it } from 'vitest';
import { runMeter, firstBreak, type MeterEntry } from '@/domain/meters';
import { checkLow, deadStock, orderCalendar, orderPlan, safeFill } from '@/domain/lowstock';
import { parseNumber } from '@/domain/numbers';
import { addDays, at, dayOf, fromLocalInput, isDay, timeOf } from '@/domain/time';

const entry = (kind: MeterEntry['kind'], reading: number | null, more: Partial<MeterEntry> = {}): MeterEntry => ({ kind, reading, newReading: null, testLitres: null, ...more });
const tank = { capacity: 9092, safeFillPct: 95, deadStockPct: 5 };
const petrol = { lowDays: 2.5, veryLowDays: 1, offDayExtraDays: 1, leadDays: 1 }, none = new Set<string>();

describe('meters', () => {
  it('counts the rise in the meter as litres sold (V1)', () => {
    expect(runMeter(1000.4, [entry('closing', 1618.9)])).toMatchObject({ sold: 618.5, floor: 1618.9 });
  });
  it('does not count a delivery reading twice', () => {
    expect(runMeter(1000, [entry('delivery', 1200), entry('closing', 1500)]).sold).toBe(500);
  });
  it('takes test litres off (R7)', () => {
    expect(runMeter(1000, [entry('test', null, { testLitres: 20 }), entry('closing', 1500)])).toMatchObject({ metered: 500, test: 20, sold: 480 });
  });
  it('carries on after a replaced meter or one that passed its highest number (R6)', () => {
    expect(runMeter(1000, [entry('replaced', 1300, { newReading: 0 }), entry('closing', 250)]).sold).toBe(550);
    expect(runMeter(999900, [entry('rolled_over', 999999.9, { newReading: 0 }), entry('closing', 100)]).sold).toBe(199.9);
  });
  it('finds a reading that runs backwards', () => {
    expect(firstBreak(1000, [entry('delivery', 1200), entry('closing', 1100)])?.reading).toBe(1100);
    expect(firstBreak(1000, [entry('delivery', 1200), entry('closing', 1200)])).toBeNull();
  });
});

describe('low stock', () => {
  it('uses the tank limits in T8 and L6', () => {
    expect(Math.round(safeFill(tank))).toBe(8637);
    expect(Math.round(deadStock(tank))).toBe(455);
    expect(Math.round(safeFill(tank) - 6600)).toBe(2037);
  });
  it('skips Sundays and holidays, and asks for one more day of fuel before them (L5, L11)', () => {
    // 1 December 2026 is a Tuesday
    expect(orderCalendar('2026-12-01', '2026-12-01', 1, none)).toEqual({ orderDay: '2026-12-02', arrives: '2026-12-03', extraDays: 0 });
    expect(orderCalendar('2026-12-03', '2026-12-03', 1, none)).toEqual({ orderDay: '2026-12-04', arrives: '2026-12-05', extraDays: 1 });
    expect(orderCalendar('2026-12-04', '2026-12-04', 1, none)).toEqual({ orderDay: '2026-12-05', arrives: '2026-12-07', extraDays: 1 });
    expect(orderCalendar('2026-12-05', '2026-12-05', 1, none)).toEqual({ orderDay: '2026-12-07', arrives: '2026-12-08', extraDays: 0 });
    expect(orderCalendar('2026-12-01', '2026-12-01', 1, new Set(['2026-12-03']))).toEqual({ orderDay: '2026-12-02', arrives: '2026-12-04', extraDays: 1 });
  });
  it('never tells anyone to order on a day that has passed', () => {
    expect(orderCalendar('2026-12-01', '2026-12-04', 1, none).orderDay).toBe('2026-12-04');
  });
  it('is low below 4,500 usable litres of petrol, or 6,300 before a Sunday (the table under L11)', () => {
    const level = (usable: number, night: string) => { const s = usable + deadStock(tank); return checkLow(tank, s, s, 1800, night, night, petrol, none).level; };
    expect(level(4500, '2026-12-01')).toBe('ok');
    expect(level(4499, '2026-12-01')).toBe('low');
    expect(level(6300, '2026-12-03')).toBe('ok');
    expect(level(6299, '2026-12-03')).toBe('low');
    expect(level(1799, '2026-12-01')).toBe('very_low');
  });
  it('is checked against the stock at the close, not at a reading taken during the day (L12)', () => {
    const c = checkLow(tank, 7000, 1000, 1800, '2026-12-01', '2026-12-02', petrol, none);
    expect(c.level).toBe('ok');
    expect(c.usable).toBeCloseTo(545.4);
  });
  it('says how much must be sold before 6,600 L fits (L7)', () => {
    const c = checkLow(tank, 4800, 4800, 1800, '2026-12-01', '2026-12-01', petrol, none);
    // 4,800 on Tuesday night is 3,000 when Thursday opens and 1,200 when it closes; 6,600 fits at 2,037 or less
    expect(orderPlan(tank, 4800, 1800, 6600, '2026-12-01', c)).toBe('Order on Wed 2 Dec for Thu 3 Dec. Before the delivery, the tank should hold about 3,000 L when Thu 3 Dec opens and 1,200 L when it closes. Another 963 L must be sold that day before 6,600 L fits.');
  });
});

describe('numbers and time', () => {
  it('reads what people type', () => {
    expect(parseNumber(' 481,220.4 ')).toBe(481220.4);
    for (const bad of ['', '-5', '1.234', 'abc', '1e5', null]) expect(parseNumber(bad)).toBeNull();
  });
  it('keeps Sri Lankan time wherever the server is', () => {
    expect(dayOf(new Date('2026-12-29T18:29:00Z'))).toBe('2026-12-29');
    expect(dayOf(new Date('2026-12-29T18:30:00Z'))).toBe('2026-12-30');
    expect(timeOf(at('2026-12-29', '22:00'))).toBe('22:00');
    expect(fromLocalInput('2026-12-29T22:00')?.toISOString()).toBe('2026-12-29T16:30:00.000Z');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(isDay('2026-02-30')).toBe(false);
  });
});
