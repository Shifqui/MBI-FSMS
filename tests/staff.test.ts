import { beforeEach, describe, expect, it } from 'vitest';
import { coverValue, partOfMonth, salary, tally, type Mark, type Pay, type PayRules, type Work } from '@/domain/pay';
import { addMonths, mondayOf, monthEnd } from '@/domain/time';
import type { User } from '@/server/context';
import { closeDay } from '@/server/closing';
import { askCorrection } from '@/server/corrections';
import { enterMoney, shiftsToHandOver } from '@/server/handovers';
import { addAttendance, attendanceOn, copyWeek, leaveOf, ownWork, repeatWeek, saveAttendance, savePlan, timesOn, unmarkedDays, weekPlan } from '@/server/roster';
import { addExtra, advanceLeft, advanceRooms, advancesOf, approveSalaries, cancelAdvance, cancelExtra, cancelSalaryPayment, decideAdvance, dueMonth, enterAdvance, findSalarySlip, ownSalaries, paySalaries, salariesOf, salaryCost, salaryMonth, sendSalaries, shortOf, takeBackSalaries, waitingAdvances } from '@/server/salaries';
import { setPrice } from '@/server/money';
import { changeSetting } from '@/server/settings';
import { saveShift } from '@/server/shift-readings';
import { addPerson, changePerson, listStaff, payMonths, setLastDay, setPay, termsOf, withoutPay } from '@/server/staff';
import { openDay, startStation } from '@/server/station';
import { addUser } from '@/server/users';
import { newStation, PRICES, readAll, refused, START, start, withoutShifts, type World } from './helpers';

const RULES: PayRules = { monthDays: 30, dayAllowanceInSalary: true, epfStaff: 8, epfStation: 12, etf: 3 };
const pay = (over: Partial<Pay> = {}): Pay => ({ kind: 'month', rupees: 45000, allowance: 0, dayAllowance: 0, overtimeRate: 0, epf: true, ...over });
const mark = (day: string, starts: string | null, ends: string | null, status: Mark['status'] = 'present', overtime = 0): Mark => ({ day, starts, ends, status, overtime });
const work = (over: Partial<Work> = {}): Work => ({ days: 0, shifts: 0, leaveDays: 0, leaveShifts: 0, absentDays: 0, coverDays: 0, presentDays: 0, overtimeHours: 0, ...over });
const work1 = (x: Partial<Parameters<typeof salary>[0]>) => salary({ pay: pay(), work: work(), part: 1, plus: 0, minus: 0, short: 0, owed: 0, rules: RULES, ...x });

describe('counting the work (W5)', () => {
  it('counts shifts at the same time once, and parts of a day', () => {
    const peak = tally([mark('2026-12-01', '07:00', '11:00', 'present', 1.5), mark('2026-12-01', '16:00', '20:30', 'absent'), mark('2026-12-02', '05:00', '13:30'), mark('2026-12-02', '13:30', '21:30'), mark('2026-12-03', null, null, 'leave')]);
    expect(peak).toEqual({ days: 1.5, shifts: 3, leaveDays: 1, leaveShifts: 1, absentDays: 0.5, coverDays: 0, presentDays: 2, overtimeHours: 1.5 });
    // Pump 1 all morning and Pump 2 in between is one shift, also when one of the two was not worked
    expect(tally([mark('2026-12-01', '05:00', '13:30', 'absent'), mark('2026-12-01', '07:00', '11:00')])).toMatchObject({ days: 1, shifts: 1, absentDays: 0 });
  });

  it('counts a covered shift as a day or half a day more, and leaves swapped shifts out of the pay', () => {
    expect([coverValue({ starts: '05:00', ends: '13:30' }), coverValue({ starts: '07:00', ends: '11:00' }), coverValue({ starts: null, ends: null })]).toEqual([1, 0.5, 1]);
    // Works the morning of Pump 1, and covers the peak of Pumps 2 and 3 at the same time and the evening of Pump 1
    expect(tally([mark('2026-12-01', '05:00', '13:30'), mark('2026-12-01', '07:00', '11:00', 'cover'), mark('2026-12-01', '13:30', '21:30', 'cover')])).toMatchObject({ days: 1, shifts: 3, coverDays: 1.5, presentDays: 1, absentDays: 0 });
    expect(tally([mark('2026-12-01', '05:00', '13:30', 'swapped'), mark('2026-12-02', '13:30', '21:30', 'cover')])).toMatchObject({ days: 0, shifts: 1, coverDays: 1, presentDays: 1, absentDays: 0 });
  });

  it('knows the part of a month a person was employed for', () => {
    expect(partOfMonth('2026-12-01', '2020-01-15', null)).toBe(1);
    expect(partOfMonth('2026-12-01', '2026-12-17', null)).toBeCloseTo(15 / 31);
    expect(partOfMonth('2026-12-01', '2020-01-15', '2026-12-10')).toBeCloseTo(10 / 31);
    expect(partOfMonth('2026-12-01', '2027-01-01', null)).toBe(0);
    expect([monthEnd('2026-02-01'), addMonths('2026-12-31', 1), mondayOf('2026-12-06'), mondayOf('2026-12-07')]).toEqual(['2026-02-28', '2027-01-01', '2026-11-30', '2026-12-07']);
  });
});

describe('a salary (W6 to W9, W15)', () => {
  it('takes off days without pay, EPF and the advance, and leaves overtime and bonuses out of EPF', () => {
    const s = work1({ pay: pay({ allowance: 3000, overtimeRate: 300 }), work: work({ absentDays: 1.5, overtimeHours: 4 }), plus: 2000, minus: 500, owed: 10000 });
    expect(s).toEqual({ base: 42750, allowance: 2850, cover: 0, overtime: 1200, dayAllowance: 0, plus: 2000, minus: 500, epfBase: 45600, epfStaff: 3648, epfStation: 5472, etf: 1368, short: 0, advance: 10000, net: 34652 });
  });

  it('pays one thirtieth of the gross salary for a covered shift, as much as the one who was absent loses', () => {
    const p = pay({ allowance: 3000, epf: false }), covers = work1({ pay: p, work: work({ coverDays: 1 }) }), absent = work1({ pay: p, work: work({ absentDays: 1 }) });
    expect([covers.cover, covers.net, absent.net]).toEqual([1600, 49600, 46400]);
    expect(work1({ pay: pay({ kind: 'day', rupees: 1500 }), work: work({ days: 10, coverDays: 0.5 }) })).toMatchObject({ base: 15000, cover: 750 });
    expect(work1({ pay: pay({ kind: 'shift', rupees: 900 }), work: work({ shifts: 11, coverDays: 1 }) })).toMatchObject({ base: 9900, cover: 0 });
  });

  it('adds the refreshment money for each day the person came, or leaves it out when it is given in cash', () => {
    const x = { pay: pay({ dayAllowance: 300 }), work: work({ presentDays: 28 }) };
    expect(work1(x)).toMatchObject({ dayAllowance: 8400, epfBase: 53400, net: 49128 });
    expect(work1({ ...x, rules: { ...RULES, dayAllowanceInSalary: false } })).toMatchObject({ dayAllowance: 0, epfBase: 53400, net: 40728 });
  });

  it('takes off money short before an advance, never more than there is, and gives back what was too much', () => {
    expect(work1({ short: 400, owed: 5000 })).toMatchObject({ short: 400, advance: 5000, net: 36000 });
    expect(work1({ short: 50000, owed: 5000 })).toMatchObject({ short: 41400, advance: 0, net: 0 });
    expect(work1({ short: -250 })).toMatchObject({ short: -250, net: 41650 });
  });

  it('is worked out from the days or the shifts, with paid leave', () => {
    const w = work({ days: 20.5, shifts: 41, leaveDays: 1, leaveShifts: 2 });
    expect(work1({ pay: pay({ kind: 'day', rupees: 1500 }), work: w }).base).toBe(32250);
    expect(work1({ pay: pay({ kind: 'shift', rupees: 900 }), work: w }).base).toBe(38700);
    expect(work1({ part: 10 / 31 }).base).toBe(14516.13);
    expect(work1({ pay: pay({ epf: false }) })).toMatchObject({ epfStaff: 0, epfStation: 0, etf: 0, net: 45000 });
  });

  it('never takes off more of an advance than there is, and shows when more is taken off than was earned', () => {
    expect(work1({ owed: 60000 })).toMatchObject({ advance: 41400, net: 0 });
    expect(work1({ minus: 50000, owed: 100 })).toMatchObject({ advance: 0, net: -8600 });
    expect(work1({ work: work({ absentDays: 31 }) }).base).toBe(0);
  });
});

let w: World, second: User, kamal: number, nimal: number, sunil: number;
// 1 December 2026 is a Tuesday. Shift 1 and 2 are Pump 1 in the morning and in the evening, 3 is Pump 2 and 5 is Pump 3 from 7 to 11 AM.
const D1 = '2026-12-01', D2 = '2026-12-02', DEC = '2026-12-01', JAN = '2027-01-01', FEB = '2027-02-01';
beforeEach(async () => {
  w = await newStation();
  await start(w);
  second = await w.as(w.owner, (c) => addUser(c, { name: 'Second Operator', username: 'second', password: 'second-password', role: 'operator' }));
  kamal = await person({ name: 'Kamal', userId: w.operator.id });
  nimal = await person({ name: 'Nimal', userId: second.id });
  sunil = await person({ name: 'Sunil', job: 'Cleaner', works: 'day' });
});
const ctx = (user = w.manager) => ({ sql: w.db, user, now: w.now });
const person = async (over: Record<string, unknown> = {}) => (await w.as(w.manager, (c) => addPerson(c, { name: 'Kamal', job: 'Pump operator', works: 'pumps', startedOn: '2026-01-05', ...over }))).id;
const setsPay = (id: number, over: Record<string, unknown> = {}, who = w.owner) => w.as(who, (c) => setPay(c, id, { kind: 'month', rupees: '45,000', leaveDays: 14, epf: 'yes', from: DEC, ...over }));
const allPay = async () => { await setsPay(kamal); await setsPay(nimal, { kind: 'shift', rupees: 1000 }); await setsPay(sunil, { kind: 'day', rupees: 1500 }); };
const plan = (cells: Record<string, unknown>, day = D1, who = w.manager) => w.as(who, (c) => savePlan(c, { monday: mondayOf(day), ...cells }));
const marks = (day: string, input: Record<string, unknown>, who = w.manager) => w.as(who, (c) => saveAttendance(c, { day, ...input }));
const send = (who = w.manager, month = DEC) => w.as(who, (c) => sendSalaries(c, month));
/** W15: switched off, the days of the month don’t have to be closed before the salaries are sent */
const takeShort = (value: 'on' | 'off') => w.as(w.owner, (c) => changeSetting(c, 'short_from_salary', null, value));
/** Kamal works the mornings of Pump 1 on two days, Nimal one peak shift on Pumps 2 and 3, and Sunil one day. Everything is marked, and it is January. */
const december = async () => {
  await takeShort('off');
  await allPay();
  await plan({ [`shift_${D1}_1`]: kamal, [`shift_${D2}_1`]: kamal, [`shift_${D1}_3`]: nimal, [`shift_${D1}_5`]: nimal, [`day_${D1}_${sunil}`]: 'on' });
  w.clock(D2, '20:00');
  await marks(D1, { [`status-${kamal}_0500`]: 'present', [`overtime-${kamal}_0500`]: '2', [`status-${nimal}_0700`]: 'present', [`status-${sunil}_day`]: 'present' });
  await marks(D2, { [`status-${kamal}_0500`]: 'absent' });
  w.clock(JAN, '09:00');
};

describe('the staff list (W1, W2)', () => {
  it('is kept by the manager, with one account for each person', async () => {
    await refused(w.as(w.operator, (c) => addPerson(c, {})));
    expect(Object.keys((await refused(person({ name: 'kamal', job: '', works: '', startedOn: '', userId: second.id }))).fields).sort()).toEqual(['job', 'name', 'startedOn', 'userId', 'works']);
    await w.as(w.manager, (c) => changePerson(c, sunil, { name: 'Sunil', job: 'Guard', works: 'day', startedOn: '2026-02-01', epfNo: 'A/12' }));
    expect((await listStaff(w.db)).map((p) => [p.name, p.job, p.account])).toEqual([['Kamal', 'Pump operator', 'operator'], ['Nimal', 'Pump operator', 'second'], ['Sunil', 'Guard', null]]);
    await expect(w.db.query('delete from staff')).rejects.toThrow('records are kept');
  });

  it('gets its pay from the owner only, from the start of a month', async () => {
    await refused(setsPay(kamal, {}, w.manager));
    await refused(termsOf(ctx(w.operator), kamal));
    expect(Object.keys((await refused(setsPay(kamal, { kind: 'toString', rupees: 0, leaveDays: '', epf: '', from: '2026-12-02', overtimeRate: 'x' }))).fields).sort()).toEqual(['epf', 'from', 'kind', 'leaveDays', 'overtimeRate', 'rupees']);
    await setsPay(kamal);
    await refused(setsPay(kamal));
    await setsPay(kamal, { rupees: 46000 });
    await setsPay(kamal, { rupees: 50000, from: JAN });
    expect((await termsOf(ctx(), kamal)).map((t) => [t.from, t.rupees])).toEqual([[JAN, 50000], [DEC, 46000]]);
    expect((await withoutPay(w.db, w.now)).map((p) => p.name)).toEqual(['Nimal', 'Sunil']);
    expect(await payMonths(w.db, w.now, '2026-12-01')).toEqual([DEC, JAN, FEB]);
  });

  it('keeps people who left, and takes them out of the plan', async () => {
    await plan({ [`shift_${D1}_1`]: kamal, [`shift_${D2}_1`]: kamal });
    expect((await refused(w.as(w.manager, (c) => setLastDay(c, kamal, '2025-01-01')))).fields.leftOn).toContain('5 January 2026');
    await w.as(w.manager, (c) => setLastDay(c, kamal, D1));
    expect((await weekPlan(ctx(), D1)).shifts[0].cells.map((c) => c?.staffId ?? null)).toEqual([null, kamal, null, null, null, null, null]);
    expect((await refused(plan({ [`shift_${D2}_1`]: kamal }))).message).toContain('does not work here on 2 Dec');
    await w.as(w.manager, (c) => setLastDay(c, kamal, ''));
    await plan({ [`shift_${D2}_1`]: kamal });
  });
});

describe('the plan (W3)', () => {
  it('has a row for each shift and for each person who works by the day', async () => {
    await refused(plan({}, D1, w.operator));
    const p = await weekPlan(ctx(), D1);
    expect([p.monday, p.shifts.map((s) => `${s.pump} ${s.starts}`), p.others.map((o) => o.person.name)]).toEqual(['2026-11-30', ['Pump 1 05:00', 'Pump 1 13:30', 'Pump 2 07:00', 'Pump 2 16:00', 'Pump 3 07:00', 'Pump 3 16:00'], ['Sunil']]);
    expect(p.empty).toBe(36);
    expect((await plan({ [`shift_${D1}_1`]: kamal, [`shift_${D1}_3`]: nimal, [`shift_${D1}_5`]: nimal, [`day_${D1}_${sunil}`]: 'on' })).changed).toBe(4);
    // Fields that are not on the screen stay as they are, and a box that is not ticked counts as off
    expect((await plan({ [`shift_${D1}_1`]: '' })).changed).toBe(2);
    expect((await weekPlan(ctx(), D1)).shifts.map((s) => s.cells[1]?.staffId)).toEqual([null, null, nimal, null, nimal, null]);
  });

  it('can be filled from the week before, without touching what is there', async () => {
    await plan({ [`shift_${D1}_1`]: kamal, [`shift_${D1}_2`]: nimal, [`day_${D2}_${sunil}`]: 'on' });
    await plan({ [`shift_2026-12-08_1`]: nimal }, '2026-12-08');
    expect(await w.as(w.manager, (c) => copyWeek(c, '2026-12-08'))).toEqual({ filled: 2 });
    const next = await weekPlan(ctx(), '2026-12-08');
    expect([next.shifts[0].cells[1]?.staffId, next.shifts[1].cells[1]?.staffId, next.others[0].cells[2]?.on]).toEqual([nimal, nimal, true]);
    await refused(w.as(w.manager, (c) => copyWeek(c, '2026-12-08')));
  });

  it('can stay the same for weeks', async () => {
    await plan({ [`shift_${D1}_1`]: kamal, [`shift_${D2}_1`]: kamal, [`day_${D2}_${sunil}`]: 'on' });
    await plan({ [`shift_2026-12-15_1`]: nimal }, '2026-12-15');
    await w.as(w.manager, (c) => setLastDay(c, kamal, '2026-12-22'));
    const again = (weeks: unknown) => w.as(w.manager, (c) => repeatWeek(c, { monday: D1, weeks }));
    expect((await refused(again(99))).fields.weeks).toBeTruthy();
    // Three shifts a week, without the one that Nimal already has, and without Kamal after the last working day
    expect(await again(4)).toEqual({ filled: 8, upTo: '2027-01-03' });
    expect((await weekPlan(ctx(), '2026-12-15')).shifts[0].cells.slice(1, 3).map((c) => c?.staffId)).toEqual([nimal, kamal]);
    await refused(again(4));
  });

  it('tells who most likely worked a shift that no operator has read', async () => {
    await plan({ [`shift_${D1}_3`]: nimal });
    w.clock(D1, '11:05');
    await w.as(w.manager, (c) => saveShift(c, 3, D1, { 'nozzle-3': 3400 }));
    const list = async (who: User) => (await shiftsToHandOver(ctx(who)))[0].shifts.map((s) => [s.key, s.mine, s.by]);
    expect([await list(second), await list(w.operator)]).toEqual([[['2-3', true, second.id]], [['2-3', false, second.id]]]);
  });
});

describe('attendance (W4, W14)', () => {
  it('starts from the plan, once a shift has begun', async () => {
    await plan({ [`shift_${D1}_1`]: kamal, [`shift_${D1}_2`]: kamal, [`shift_${D1}_3`]: nimal, [`shift_${D1}_5`]: nimal });
    w.clock(D1, '08:00');
    expect((await attendanceOn(ctx(), D1)).map((t) => [t.name, t.what, t.begun, t.status, t.suggest])).toEqual([
      ['Kamal', 'Pump 1, 5:00 AM to 1:30 PM', true, null, 'present'], ['Nimal', 'Pump 2 and Pump 3, 7:00 AM to 11:00 AM', true, null, 'present'], ['Kamal', 'Pump 1, 1:30 PM to 9:30 PM', false, null, 'present']]);
    await refused(attendanceOn(ctx(w.operator), D1));
    await refused(marks(D2, {}));
    expect(Object.keys((await refused(marks(D1, { [`status-${kamal}_0500`]: '', [`status-${nimal}_0700`]: 'absent', [`overtime-${nimal}_0700`]: 2 }))).fields)).toEqual([`status-${kamal}_0500`, `overtime-${nimal}_0700`]);
    expect((await marks(D1, { [`status-${kamal}_0500`]: 'present', [`status-${nimal}_0700`]: 'present', [`status-${kamal}_1330`]: 'present' })).saved).toBe(2);
    expect((await marks(D1, { [`status-${kamal}_0500`]: 'present', [`status-${nimal}_0700`]: 'absent' })).saved).toBe(1);
    expect((await w.db.query('select 1 from attendance')).length).toBe(3);
    expect(await unmarkedDays(w.db, D1)).toEqual([]);
    expect(await unmarkedDays(w.db, D2)).toEqual([D1]);
  });

  it('points out when someone else handed over the money of a shift', async () => {
    await plan({ [`shift_${D1}_3`]: nimal });
    w.clock(D1, '11:05');
    await w.as(w.operator, (c) => saveShift(c, 3, D1, { 'nozzle-3': 3400 }));
    const { id } = (await openDay(w.db))!;
    await w.as(w.operator, (c) => enterMoney(c, { dayId: id, cash: 160000, card: 0, 'shift-2-3': 'on' }));
    expect((await attendanceOn(ctx(), D1)).map((t) => [t.name, t.planned, t.suggest, t.hint])).toEqual([
      ['Kamal', false, null, 'Not in the plan, but handed over the money of this shift.'], ['Nimal', true, null, 'Kamal handed over the money of this shift.']]);
    await marks(D1, { [`status-${kamal}_0700`]: 'present', [`status-${nimal}_0700`]: 'absent' });
    await marks(D1, { [`status-${kamal}_0700`]: 'none', [`status-${nimal}_0700`]: 'absent' });
    expect((await w.db.query('select staff_id from attendance where cancelled_at is null')).length).toBe(1);
  });

  it('takes someone who was not in the plan', async () => {
    expect((await timesOn(w.db, D1)).map((t) => t.text)).toEqual(['Pump 1, 5:00 AM to 1:30 PM', 'Pump 2 and Pump 3, 7:00 AM to 11:00 AM', 'Pump 1, 1:30 PM to 9:30 PM', 'Pump 2 and Pump 3, 4:00 PM to 8:30 PM', 'Whole day']);
    const add = (over: object) => w.as(w.manager, (c) => addAttendance(c, { day: D1, staffId: kamal, time: '07:00-11:00', status: 'present', ...over }));
    expect((await refused(add({ time: '16:00-20:30' }))).fields.time).toContain('4:00 PM');
    await add({ overtime: 1.5 });
    expect((await refused(add({}))).fields.staffId).toContain('already in the list');
    expect((await attendanceOn(ctx(), D1)).map((t) => [t.what, t.planned, t.status, t.overtime])).toEqual([['Pump 2 and Pump 3, 7:00 AM to 11:00 AM', false, 'present', 1.5]]);
  });

  it('knows a shift that was covered from one that was swapped', async () => {
    await setsPay(kamal, { leaveDays: 0 }); await setsPay(nimal, { leaveDays: 0 });
    await plan({ [`shift_${D1}_1`]: kamal, [`shift_${D1}_2`]: nimal, [`shift_${D2}_1`]: kamal, [`shift_${D2}_2`]: nimal });
    w.clock(D2, '22:00');
    expect((await refused(marks(D1, { [`status-${kamal}_0500`]: 'cover' }))).fields[`status-${kamal}_0500`]).toContain('their own shift');
    expect((await refused(marks(D1, { [`status-${kamal}_0500`]: 'leave' }))).message).toContain('no paid leave left');
    const adds = (day: string, status: string) => w.as(w.manager, (c) => addAttendance(c, { day, staffId: nimal, time: '05:00-13:30', status }));
    await marks(D1, { [`status-${kamal}_0500`]: 'absent', [`status-${nimal}_1330`]: 'present' }); await adds(D1, 'cover');
    await marks(D2, { [`status-${kamal}_0500`]: 'swapped', [`status-${nimal}_1330`]: 'present' }); await adds(D2, 'present');
    const { lines } = await salaryMonth(ctx(), DEC);
    expect(lines.map((l) => [l.name, l.absentDays, l.coverDays, l.shifts, l.presentDays, l.base, l.cover])).toEqual([['Kamal', 1, 0, 0, 0, 43500, 0], ['Nimal', 0, 1, 4, 2, 45000, 1500]]);
  });

  it('gives no more paid leave than the owner has set', async () => {
    await setsPay(sunil, { leaveDays: 1 });
    await plan({ [`day_${D1}_${sunil}`]: 'on', [`day_${D2}_${sunil}`]: 'on' });
    w.clock(D2, '09:00');
    await marks(D1, { [`status-${sunil}_day`]: 'leave' });
    expect(await leaveOf(w.db, sunil, D2)).toEqual({ used: 1, left: 0 });
    const no = await refused(marks(D2, { [`status-${sunil}_day`]: 'leave' }));
    expect([no.message, Object.keys(no.fields)]).toEqual([expect.stringContaining('Sunil has no paid leave left this year.'), [`status-${sunil}_day`]]);
    expect(await unmarkedDays(w.db, '2026-12-03')).toEqual([D2]);
  });
});

describe('salary advances (W9)', () => {
  const advance = (who = w.manager, over: Record<string, unknown> = {}) => w.as(who, (c) => enterAdvance(c, { staffId: kamal, rupees: '5,000', givenOn: D1, ...over }));

  it('are given by the manager within the limits, and the owner decides about the rest', async () => {
    await refused(advance(w.operator));
    expect(Object.keys((await refused(advance(w.manager, { rupees: '', givenOn: '2026-12-31' }))).fields)).toEqual(['rupees', 'givenOn']);
    expect((await advance()).why).toBe('The pay is not set yet.');
    await setsPay(kamal, { epf: 'no' });
    const [first] = await waitingAdvances(ctx());
    await w.as(w.owner, (c) => decideAdvance(c, first.id, true));
    // Rs 5,000 is taken. Up to the 20th, Rs 20,000 is the limit for one person.
    expect((await advance(w.manager, { rupees: 15000 })).why).toBeNull();
    expect((await advanceRooms(ctx(), D1))[0]).toMatchObject({ taken: 20000, salaryLeft: 25000, alone: 0 });
    expect((await advance(w.manager, { rupees: 1 })).why).toContain('more than Rs 20,000 in the first 20 days');
    w.clock('2026-12-21', '10:00');
    expect((await advanceRooms(ctx(), '2026-12-21'))[0]).toMatchObject({ taken: 20001, salaryLeft: 24999, alone: 24999 });
    expect((await advance(w.manager, { rupees: 24999, givenOn: '2026-12-21' })).why).toBeNull();
    expect((await advance(w.manager, { rupees: 100, givenOn: '2026-12-21' })).why).toBe('Nothing is left of the salary for December 2026, so this is paid out of a later one.');
    // A new month starts again, also while the salaries of December are not sent
    w.clock('2027-01-02', '10:00');
    expect((await advanceRooms(ctx(), JAN))[0]).toMatchObject({ taken: 0, salaryLeft: 45000, alone: 20000 });
    expect((await advance(w.owner, { rupees: 30000, givenOn: '2027-01-02' })).why).toBeNull();
  });

  it('can be taken out when they were entered wrong', async () => {
    await advance();
    const [a] = await waitingAdvances(ctx());
    expect(await advanceLeft(w.db, kamal, D1)).toBe(0);
    await refused(w.as(w.manager, (c) => decideAdvance(c, a.id, true)));
    await w.as(w.owner, (c) => decideAdvance(c, a.id, true));
    expect(await advanceLeft(w.db, kamal, D1)).toBe(5000);
    expect((await refused(w.as(w.manager, (c) => cancelAdvance(c, a.id, 'x')))).message).toContain('The owner has approved');
    await w.as(w.owner, (c) => cancelAdvance(c, a.id, 'Never given'));
    await setsPay(kamal);
    await advance(); await advance(w.manager, { rupees: 700 });
    const [last, before] = await advancesOf(ctx(), kamal);
    await w.as(w.manager, (c) => cancelAdvance(c, last.id, 'Typed twice'));
    w.clock(D2, '09:00');
    expect((await refused(w.as(w.manager, (c) => cancelAdvance(c, before.id, 'x')))).message).toContain('on an earlier day');
    expect(await advanceLeft(w.db, kamal, D2)).toBe(5000);
  });

  it('are taken off the next salary, and what does not fit off the one after it', async () => {
    await advance(w.owner, { rupees: 60000 });
    await december();
    await w.as(w.owner, (c) => sendSalaries(c, DEC));
    expect((await salaryMonth(ctx(), DEC)).lines.find((l) => l.staffId === kamal)).toMatchObject({ base: 43500, epfStaff: 3480, advance: 40020, net: 0 });
    expect(await advanceLeft(w.db, kamal, JAN)).toBe(19980);
    const [{ id }] = await w.db.query<{ id: number }>('select id from salary_advance');
    expect((await refused(w.as(w.owner, (c) => cancelAdvance(c, id, 'x')))).message).toContain('already taken off');
    w.clock(FEB, '09:00');
    expect((await salaryMonth(ctx(), JAN)).lines.find((l) => l.staffId === kamal)).toMatchObject({ advance: 19980, net: 21420 });
  });
});

describe('the salaries of a month (W10 to W12)', () => {
  it('can’t be sent before everything is settled', async () => {
    await setsPay(kamal);
    await plan({ [`shift_${D1}_1`]: kamal });
    await w.as(w.manager, (c) => enterAdvance(c, { staffId: nimal, rupees: 100, givenOn: D1 }));
    w.clock('2026-12-31', '23:00');
    expect((await salaryMonth(ctx(), DEC)).blockers).toEqual(['December 2026 is not over yet.', 'The owner has not set the pay of Nimal and Sunil for this month.', 'Attendance is not marked yet for 1 Dec.', 'An advance for Nimal is waiting for the owner.']);
    expect((await refused(send())).message).toContain('not over yet');
    expect(await dueMonth(ctx())).toBe(null);
    w.clock(JAN, '09:00');
    expect(await dueMonth(ctx())).toBe(DEC);
  });

  it('are worked out from the attendance, sent by the manager and approved by the owner', async () => {
    await december();
    await w.as(w.manager, (c) => addExtra(c, { month: DEC, staffId: sunil, direction: 'plus', rupees: 500, reason: 'New year bonus' }));
    await refused(send(w.operator));
    expect(await send()).toEqual({ waiting: true, month: DEC });
    const m = await salaryMonth(ctx(), DEC);
    expect(m.lines.map((l) => [l.name, l.base, l.overtimeHours, l.plus, l.epfStaff, l.net])).toEqual([['Kamal', 43500, 2, 0, 3480, 40020], ['Nimal', 1000, 0, 0, 80, 920], ['Sunil', 1500, 0, 500, 120, 1880]]);
    await refused(send());
    await refused(w.as(w.manager, (c) => approveSalaries(c, m.run!.id)));
    // Nothing of the month can change now
    for (const change of [() => marks(D2, { [`status-${kamal}_0500`]: 'present' }), () => setsPay(kamal, { rupees: 1 }), () => w.as(w.manager, (c) => addExtra(c, { month: DEC, staffId: sunil, direction: 'minus', rupees: 5, reason: 'x' })), () => w.as(w.manager, (c) => cancelExtra(c, m.lines[2].extras[0].id)), () => w.as(w.manager, (c) => setLastDay(c, kamal, D2))]) expect((await refused(change())).message).toContain('already sent');
    expect((await plan({ [`shift_${D2}_1`]: nimal })).changed).toBe(0);
    await expect(w.db.query('update salary_line set net = 0')).rejects.toThrow('records are kept');
    await w.as(w.owner, (c) => approveSalaries(c, m.run!.id));
    expect((await salaryMonth(ctx(), DEC)).run!.approvedBy).toBe('Test Owner');
    expect(await dueMonth(ctx())).toBe(null);
  });

  it('stop asking for days that can’t change any more', async () => {
    await december();
    await plan({ [`shift_2026-11-30_1`]: kamal });
    expect(await unmarkedDays(w.db, JAN)).toEqual(['2026-11-30']);
    await send();
    expect(await unmarkedDays(w.db, JAN)).toEqual([]);
  });

  it('can be sent back with a reason, changed and sent again', async () => {
    await december(); await send();
    const { run } = await salaryMonth(ctx(), DEC);
    await w.as(w.owner, (c) => takeBackSalaries(c, run!.id, 'Kamal came on 2 December'));
    expect((await salaryMonth(ctx(), DEC)).back).toEqual({ by: 'Test Owner', reason: 'Kamal came on 2 December' });
    await marks(D2, { [`status-${kamal}_0500`]: 'present' });
    await send();
    const again = await salaryMonth(ctx(), DEC);
    expect([again.run!.id > run!.id, again.lines[0].base, again.back]).toEqual([true, 45000, null]);
    await w.as(w.owner, (c) => approveSalaries(c, again.run!.id));
    expect((await refused(w.as(w.manager, (c) => takeBackSalaries(c, again.run!.id, 'x')))).message).toContain('Only the owner');
  });

  it('keep the rates they were sent with', async () => {
    await december();
    const cost = await salaryCost(ctx(), DEC);
    await send();
    await w.as(w.owner, (c) => changeSetting(c, 'epf_staff_pct', null, 10));
    await w.as(w.owner, (c) => changeSetting(c, 'epf_station_pct', null, 20));
    // The profit counts them as they were sent (B7): Kamal by the month, with EPF and ETF, and the two others by their work
    expect([cost.byMonth, cost.sent, await salaryCost(ctx(), DEC)]).toEqual([50025, false, { ...cost, sent: true }]);
    expect((await salaryMonth(ctx(), DEC)).lines[0].epfStaff).toBe(3480);
    w.clock(FEB, '09:00');
    expect((await salaryMonth(ctx(), JAN)).lines[0].epfStaff).toBe(4500);
  });

  it('are paid after the approval, one by one or together', async () => {
    await december(); await send();
    const { run, lines } = await salaryMonth(ctx(), DEC), [a, b, c3] = lines.map((l) => l.id!), pays = (ids: number[], over: Record<string, unknown> = {}, who = w.manager) => w.as(who, (c) => paySalaries(c, run!.id, { method: 'cash', paidOn: JAN, ...Object.fromEntries(ids.map((id) => [`line-${id}`, 'on'])), ...over }));
    expect((await refused(pays([a]))).message).toContain('not approved');
    await w.as(w.owner, (c) => approveSalaries(c, run!.id));
    expect(Object.keys((await refused(pays([], { method: 'card', paidOn: '2027-01-02' }))).fields).sort()).toEqual(['lines', 'method', 'paidOn']);
    expect((await refused(pays([a], { method: 'cheque' }))).fields.reference).toBeTruthy();
    expect(await pays([a, b])).toEqual({ names: ['Kamal', 'Nimal'], rupees: 40940 });
    await refused(pays([b, c3]));
    expect((await refused(w.as(w.owner, (c) => takeBackSalaries(c, run!.id, 'x')))).message).toContain('already paid');
    const first = (await salaryMonth(ctx(), DEC)).lines[0].payment!;
    await w.as(w.manager, (c) => cancelSalaryPayment(c, first.id, 'Not given yet'));
    await pays([a], { method: 'bank', reference: 'T1' });
    w.clock('2027-01-02', '09:00');
    const again = (await salaryMonth(ctx(), DEC)).lines[0].payment!;
    expect(again).toMatchObject({ method: 'bank', reference: 'T1', paidOn: JAN });
    expect((await refused(w.as(w.manager, (c) => cancelSalaryPayment(c, again.id, 'x')))).message).toContain('Only the owner');
    await w.as(w.owner, (c) => cancelSalaryPayment(c, again.id, 'x'));
  });

  it('come one month after the other', async () => {
    await december(); await send();
    w.clock('2027-03-01', '09:00');
    expect((await salaryMonth(ctx(), FEB)).blockers).toEqual(['The salaries of January 2027 come first.']);
    expect((await salaryMonth(ctx(), '2026-11-01')).blockers[0]).toContain('already sent');
    await w.as(w.owner, (c) => sendSalaries(c, JAN));
    expect((await refused(w.as(w.owner, async (c) => takeBackSalaries(c, (await salaryMonth(c, DEC)).run!.id, 'x')))).message).toContain('January 2027 are already sent');
  });

  it('can’t take off more than a person earned', async () => {
    await december();
    await w.as(w.manager, (c) => addExtra(c, { month: DEC, staffId: nimal, direction: 'minus', rupees: 1000, reason: 'Uniform' }));
    expect((await refused(send())).message).toBe('More is taken off than Nimal earned.');
  });
});

describe('money short at the pumps (W15)', () => {
  // 31 December is the first stock day, so it is the only one of its month
  const DAY = '2026-12-31';
  const lastDay = async (cash: number) => {
    w = await newStation(DAY);
    await w.as(w.manager, (c) => startStation(c, { asOf: '2026-12-30', values: { 'tank-1': '5000', 'tank-2': '5000', ...START } }));
    for (const [fuelId, rupees] of Object.entries(PRICES)) await w.as(w.manager, (c) => setPrice(c, { fuelId, rupees, from: DAY }));
    await withoutShifts(w);
    kamal = await person({ name: 'Kamal', userId: w.operator.id });
    await setsPay(kamal, { epf: 'no' });
    await takeShort('on');
    w.clock(DAY, '21:50');
    await readAll(w, 1100, 2000, 3000, 4000);
    const { id } = (await openDay(w.db))!;
    await w.as(w.manager, (c) => enterMoney(c, { dayId: id, operatorId: w.operator.id, cash, card: 0, note: 'Test', 'shift-1-0': 'on' }));
    return id;
  };

  it('counts in full when a shift is short by more than the limit, for the one who handed over the money', () => {
    const check = (difference: number | null, ...ids: number[]) => ({ difference, handovers: ids.map((operatorId) => ({ operatorId })) }) as never;
    expect([...shortOf([{ limit: 100, checks: [check(-120.5, 1), check(500, 1), check(-100, 1), check(null, 1), check(-130, 2, 2)] }, { limit: 0, checks: [check(-10, 1), check(-0.5, 1), check(-500, 1, 2)] }])]).toEqual([[1, 130.5], [2, 130]]);
  });

  it('comes off the salary once every day of the month is closed, and is given back when it was wrong', async () => {
    await lastDay(39800);
    w.clock(JAN, '08:00');
    expect((await salaryMonth(ctx(), DEC)).blockers).toEqual(['No day is closed yet. Close the days of December 2026 first, because money short comes off the salary.']);
    await w.as(w.manager, async (c) => closeDay(c, (await openDay(c.sql))!.id));
    expect((await salaryMonth(ctx(), DEC))).toMatchObject({ blockers: [], lines: [{ name: 'Kamal', base: 45000, short: 200, net: 44800 }] });
    await w.as(w.owner, (c) => sendSalaries(c, DEC));
    expect((await ownSalaries(ctx(w.operator)))[0]).toMatchObject({ short: 200, net: 44800 });
    expect((await salaryMonth(ctx(), JAN)).lines[0].short).toBe(0);
    await w.as(w.owner, (c) => changeSetting(c, 'money_difference_rupees', null, '500'));
    expect((await salaryMonth(ctx(), JAN)).lines[0].short).toBe(0);
    // The count was wrong: Rs 150 of it was there after all, and the Rs 50 that are left are under the limit of that month
    const [{ id }] = await w.db.query<{ id: number }>('select id from handover');
    await w.as(w.owner, (c) => askCorrection(c, { kind: 'handover_cash', subjectId: id, value: 39950, reason: 'Found in the safe' }));
    expect((await salaryMonth(ctx(), JAN)).lines[0]).toMatchObject({ short: -200, net: 45200 });
    expect((await salaryMonth(ctx(), DEC)).lines[0].short).toBe(200);
  });

  it('stays out of the salaries when the owner switches it off, also later', async () => {
    await lastDay(39800);
    await takeShort('off');
    w.clock(JAN, '08:00');
    expect((await salaryMonth(ctx(), DEC))).toMatchObject({ blockers: [], lines: [{ short: 0, net: 45000 }] });
    await w.as(w.owner, (c) => sendSalaries(c, DEC));
    await w.as(w.manager, async (c) => closeDay(c, (await openDay(c.sql))!.id));
    await takeShort('on');
    expect((await salaryMonth(ctx(), JAN)).lines[0].short).toBe(0);
  });
});

describe('what a person sees of their own work (W13)', () => {
  it('is their own plan, attendance and approved salaries', async () => {
    await december();
    expect((await ownWork(ctx(w.operator)))!).toMatchObject({ person: { name: 'Kamal' }, shifts: [], leave: { used: 0, left: 14 } });
    await plan({ [`shift_${JAN}_3`]: kamal, [`shift_${JAN}_5`]: kamal, 'shift_2027-01-02_1': nimal }, JAN);
    expect((await ownWork(ctx(w.operator)))!.shifts).toEqual([{ day: JAN, what: 'Pump 2 and Pump 3, 7:00 AM to 11:00 AM' }]);
    await send();
    const { run, lines } = await salaryMonth(ctx(), DEC);
    expect([await ownSalaries(ctx(w.operator)), await findSalarySlip(ctx(w.operator), lines[0].id!)]).toEqual([[], null]);
    await w.as(w.owner, (c) => approveSalaries(c, run!.id));
    expect((await ownSalaries(ctx(w.operator))).map((l) => [l.name, l.net])).toEqual([['Kamal', 40020]]);
    expect((await findSalarySlip(ctx(w.operator), lines[0].id!))!.net).toBe(40020);
    expect(await findSalarySlip(ctx(w.operator), lines[1].id!)).toBeNull();
    expect((await findSalarySlip(ctx(), lines[1].id!))!.name).toBe('Nimal');
    for (const no of [salaryMonth(ctx(w.operator), DEC), salariesOf(ctx(w.operator), kamal), waitingAdvances(ctx(w.operator)), weekPlan(ctx(w.operator), D1)]) await refused(no);
    expect(await ownWork(ctx(w.manager))).toBeNull();
  });
});
