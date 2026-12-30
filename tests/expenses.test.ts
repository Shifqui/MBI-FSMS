import { beforeEach, describe, expect, it } from 'vitest';
import { bankDaysSince, cashBook, leftOf, overLimit, type CashLine } from '@/domain/cash';
import { addCustomer, enterPayment } from '@/server/accounts';
import { addBank, changeBank, listBanks } from '@/server/banks';
import { cancelCardReceipt, cancelCount, cancelMove, cancelSupplierPayment, cardsNow, cashMoves, cashNow, countBankWarnings, countsToSee, enterCardReceipt, enterCount, enterMove, fuelAccount, markCountsSeen, paySupplier } from '@/server/cash';
import { closeDay } from '@/server/closing';
import { confirmDelivery, enterDelivery } from '@/server/deliveries';
import { addTypes, cancelExpense, changeType, enterExpense, enterRefreshments, expenseMonth, expensesToSee, listTypes, markExpensesSeen, refreshmentsToEnter } from '@/server/expenses';
import { countMoney, enterMoney } from '@/server/handovers';
import { addLender, cancelLoanMove, changeLender, enterLoanMove, findLender, listLenders, loanAccount } from '@/server/loans';
import type { Sql } from '@/server/db';
import { openMoney } from '@/server/money';
import { addAttendance } from '@/server/roster';
import { advancesOf, enterAdvance } from '@/server/salaries';
import { addHoliday, changeSetting } from '@/server/settings';
import { addPerson, setPay } from '@/server/staff';
import { openDay } from '@/server/station';
import { delivery, newStation, readAll, refused, start, withoutShifts, type World } from './helpers';

const line = (day: string, kind: CashLine['kind'], rupees: number): CashLine => ({ day, kind, rupees });

describe('cash day by day (E7, E8)', () => {
  it('starts at the first count, and carries on from every later one', () => {
    const book = cashBook([{ day: '2026-12-03', rupees: 9000 }, { day: '2026-12-01', rupees: 5000 }], [
      line('2026-11-30', 'shifts', 99999), line('2026-12-01', 'shifts', 99999), line('2026-12-02', 'shifts', 40000), line('2026-12-02', 'expenses', 1500), line('2026-12-02', 'deposit', 35000), line('2026-12-03', 'loan_in', 1000), line('2026-12-04', 'owner_out', 500),
    ]);
    expect(book.map((d) => [d.day, d.opening, d.came, d.spent, d.banked, d.expected, d.difference, d.end])).toEqual([
      ['2026-12-01', 5000, 0, 0, 0, 5000, null, 5000], ['2026-12-02', 5000, 40000, 1500, 35000, 8500, null, 8500], ['2026-12-03', 8500, 1000, 0, 0, 9500, -500, 9000], ['2026-12-04', 9000, 0, 500, 0, 8500, null, 8500],
    ]);
    expect(cashBook([], [line('2026-12-01', 'shifts', 1)])).toEqual([]);
  });

  it('takes the oldest money first (E9, E10)', () => {
    const came = [{ day: '2026-12-02', rupees: 100 }, { day: '2026-12-01', rupees: 50 }, { day: '2026-12-03', rupees: 30 }];
    expect(leftOf(came, 90, '2026-11-30')).toEqual([{ day: '2026-12-02', rupees: 60 }, { day: '2026-12-03', rupees: 30 }]);
    expect(leftOf(came, 200, '2026-11-30')).toEqual([{ day: '2026-11-30', rupees: 20 }, { day: '2026-12-01', rupees: 50 }, { day: '2026-12-02', rupees: 100 }, { day: '2026-12-03', rupees: 30 }]);
    expect([leftOf(came, 0, '2026-11-30'), leftOf(came, -10, '2026-11-30')]).toEqual([[], []]);
  });

  it('counts the days on which a bank works (E10)', () => {
    // 4 December 2026 is a Friday
    expect(bankDaysSince('2026-12-04', '2026-12-07', new Set())).toBe(1);
    expect(bankDaysSince('2026-12-04', '2026-12-06', new Set())).toBe(0);
    expect(bankDaysSince('2026-12-04', '2026-12-10', new Set(['2026-12-08']))).toBe(3);
  });

  it('tells which day or type is over its limit (E3)', () => {
    const types = [{ id: 1, name: 'Charity', limit: 300, per: 'day' as const }, { id: 2, name: 'Unloading', limit: 300, per: 'expense' as const }, { id: 3, name: 'Other', limit: null, per: null }];
    expect(overLimit([{ typeId: 1, rupees: 200 }, { typeId: 1, rupees: 150 }, { typeId: 2, rupees: 300 }, { typeId: 2, rupees: 300 }, { typeId: 3, rupees: 4050 }], types, 5000)).toEqual({ all: null, types: [{ name: 'Charity', rupees: 350, limit: 300 }] });
    expect(overLimit([{ typeId: 3, rupees: 5000.5 }, { typeId: 2, rupees: 301 }], types, 5000)).toEqual({ all: 5301.5, types: [{ name: 'Unloading', rupees: 301, limit: 300 }] });
  });
});

let w: World;
const DAY = '2026-12-01';
const type = async (name: string, sql: Sql = w.db) => (await listTypes(sql)).find((t) => t.name === name)!;
const spend = async (over: Record<string, unknown> = {}, who = w.manager) => w.as(who, async (c) => enterExpense(c, { typeId: (await type('Electricity', c.sql)).id, rupees: 1200, day: DAY, method: 'cash', ...over }));
const lastId = async (table: string, sql: Sql = w.db) => (await sql.query<{ id: number }>(`select max(id)::int as id from ${table}`))[0].id;
let bank = 0;
beforeEach(async () => {
  w = await newStation();
  await start(w);
  await withoutShifts(w);
  await w.as(w.manager, (c) => addBank(c, { name: 'Sample Bank' }));
  await w.as(w.manager, (c) => addBank(c, { name: 'Card Bank', cardsOnly: 'on' }));
  bank = (await listBanks(w.db))[0].id;
  w.clock(DAY, '18:00');
});

describe('expenses', () => {
  it('keeps the list of types (E1)', async () => {
    const { added } = await w.as(w.manager, (c) => addTypes(c, { names: 'Charity\n  Unloading   a bowser \r\n\nelectricity\nCharity' }));
    expect(added).toEqual(['Charity', 'Unloading a bowser']);
    expect((await refused(w.as(w.manager, (c) => addTypes(c, { names: 'Water' })))).message).toContain('already');
    const charity = await type('Charity');
    // Only the owner sets a limit. What the manager sends is not used.
    await w.as(w.manager, (c) => changeType(c, charity.id, { name: 'Daily charity', limit: 9999, per: 'day', active: 'on' }));
    expect(await type('Daily charity')).toMatchObject({ limit: null, per: null, active: true });
    await w.as(w.owner, (c) => changeType(c, charity.id, { name: 'Daily charity', limit: 300, per: 'day', active: 'on' }));
    await w.as(w.manager, (c) => changeType(c, charity.id, { name: 'Daily charity' }));
    expect(await type('Daily charity')).toMatchObject({ limit: 300, per: 'day', active: false });
    expect((await refused(spend({ typeId: charity.id }))).fields).toHaveProperty('typeId');
    expect((await refused(w.as(w.owner, (c) => changeType(c, charity.id, { name: 'water', limit: 5 })))).fields).toMatchObject({ name: expect.any(String), per: expect.any(String) });
    // The refreshment money needs its type
    const food = await type('Staff refreshments');
    await w.as(w.owner, (c) => changeType(c, food.id, { name: 'Tea and food' }));
    expect(await type('Tea and food')).toMatchObject({ refreshments: true, active: true });
  });

  it('takes an expense with or without a bill, and asks for what is missing (E2)', async () => {
    expect(await spend()).toEqual({ type: 'Electricity', rupees: 1200, flagged: [], tooMuchCash: false });
    await spend({ typeId: (await type('Water')).id, rupees: '800', method: 'bank', bankId: bank, reference: 'T-1', billNo: '77', paidTo: 'Water Board' });
    expect((await refused(spend({ typeId: '', rupees: '', day: '2026-12-02', method: 'cheque' }))).fields).toEqual({ typeId: expect.any(String), rupees: expect.any(String), day: expect.any(String), reference: expect.any(String), bankId: expect.any(String) });
    expect((await refused(spend({ rupees: 5001 }))).fields).toHaveProperty('note');
    await w.as(w.manager, async (c) => { await enterExpense(c, { typeId: (await type('Water', c.sql)).id, rupees: 5001, day: '2026-11-15', method: 'cash', billNo: '78' }); });
    const m = await w.as(w.owner, (c) => expenseMonth(c, DAY));
    expect(m).toMatchObject({ rupees: 2000, types: [{ name: 'Electricity', entries: 1, rupees: 1200 }, { name: 'Water', entries: 1, rupees: 800 }], days: [{ day: DAY, rupees: 2000, reasons: [] }] });
    expect(m.days[0].list[0]).toMatchObject({ bank: 'Sample Bank', reference: 'T-1', billNo: '77' });
  });

  it('shows the owner the days that are over a limit until they are ticked off (E3)', async () => {
    await spend({ rupees: 3000 });
    expect(await w.as(w.owner, (c) => expensesToSee(c))).toBeNull();
    expect((await spend({ rupees: 2001 })).flagged).toHaveLength(1);
    const see = (await w.as(w.owner, (c) => expensesToSee(c)))!;
    expect(see.days).toMatchObject([{ day: DAY, rupees: 5001 }]);
    // One that is entered after the page was opened stays in the list
    await spend({ rupees: 10 });
    await w.as(w.owner, (c) => markExpensesSeen(c, see.upTo));
    expect((await w.as(w.owner, (c) => expensesToSee(c)))!.days[0].list.map((e) => e.seen)).toEqual([false, true, true]);
    await w.as(w.owner, (c) => markExpensesSeen(c, see.upTo + 1));
    expect(await w.as(w.owner, (c) => expensesToSee(c))).toBeNull();
    // What the owner enters is seen
    expect((await spend({ rupees: 7000, paidTo: 'Shop' }, w.owner)).flagged).toEqual([]);
    expect(await w.as(w.owner, (c) => expensesToSee(c))).toBeNull();
    await refused(w.as(w.manager, (c) => expensesToSee(c)));
  });

  it('refuses the manager Rs 500,000 in cash to one person in a day or for one bill (E4)', async () => {
    await spend({ rupees: 300000, paidTo: 'Builder', billNo: 'B-1' });
    expect((await refused(spend({ rupees: 200000, paidTo: 'builder' }))).message).toContain('500,000 in cash');
    await spend({ rupees: 199999, paidTo: 'Builder' });
    await spend({ rupees: 200000, paidTo: 'Other builder' });
    w.clock('2026-12-02', '10:00');
    // Another day, but the same bill
    expect((await refused(spend({ rupees: 200000, day: '2026-12-02', paidTo: 'Builder', billNo: 'b-1' }))).fields).toHaveProperty('method');
    await spend({ rupees: 200000, day: '2026-12-02', paidTo: 'Builder', billNo: 'b-1', method: 'bank', bankId: bank });
    expect(await spend({ rupees: 200000, day: '2026-12-02', paidTo: 'Builder', billNo: 'b-1' }, w.owner)).toMatchObject({ tooMuchCash: true });
  });

  it('takes out a wrong one: the manager on the same day, the owner later (E6)', async () => {
    await spend();
    const id = await lastId('expense');
    expect((await refused(w.as(w.manager, (c) => cancelExpense(c, id, ' ')))).fields).toHaveProperty('reason');
    w.clock('2026-12-02', '08:00');
    expect((await refused(w.as(w.manager, (c) => cancelExpense(c, id, 'Twice')))).message).toContain('Only the owner');
    await w.as(w.owner, (c) => cancelExpense(c, id, 'Twice'));
    expect((await w.as(w.manager, (c) => expenseMonth(c, DAY))).rupees).toBe(0);
    await refused(w.as(w.owner, (c) => cancelExpense(c, id, 'Again')));
    await expect(w.db.query('delete from expense')).rejects.toThrow();
  });

  it('works out the refreshment money from who came (E5)', async () => {
    const hire = async (name: string, dayAllowance: number) => {
      const { id } = await w.as(w.manager, (c) => addPerson(c, { name, job: 'Pumper', works: 'day', userId: '', startedOn: '2026-01-01', epfNo: '' }));
      await w.as(w.owner, (c) => setPay(c, id, { from: '2026-12-01', kind: 'month', rupees: 45000, dayAllowance, epf: 'no', leaveDays: 0 }));
      return id;
    };
    const [a, b, office] = [await hire('First', 300), await hire('Second', 300), await hire('Office', 0)], came = (staffId: number, day = DAY) => w.as(w.manager, (c) => addAttendance(c, { day, staffId, time: 'day', status: 'present' }));
    await came(a); await came(office);
    expect(await w.as(w.manager, (c) => refreshmentsToEnter(c))).toEqual([{ day: DAY, names: ['First'], rupees: 300, entered: null }]);
    await refused(w.as(w.manager, (c) => enterRefreshments(c, {})));
    expect(await w.as(w.manager, (c) => enterRefreshments(c, { [`day-${DAY}`]: 'on' }))).toEqual({ days: 1, rupees: 300 });
    expect(await w.as(w.manager, (c) => refreshmentsToEnter(c))).toEqual([]);
    await refused(w.as(w.manager, (c) => enterRefreshments(c, { [`day-${DAY}`]: 'on' })));
    // The attendance changes later, and the new amount takes the place of the old one
    await came(b);
    expect(await w.as(w.manager, (c) => refreshmentsToEnter(c))).toEqual([{ day: DAY, names: ['First', 'Second'], rupees: 600, entered: 300 }]);
    await w.as(w.manager, (c) => enterRefreshments(c, { [`day-${DAY}`]: 'on' }));
    expect(await w.as(w.manager, (c) => expenseMonth(c, DAY))).toMatchObject({ rupees: 600, types: [{ name: 'Staff refreshments', entries: 1 }] });
    // Paid with the salary instead: nothing to give in cash
    w.clock('2026-12-02', '18:00');
    await came(a, '2026-12-02');
    await w.as(w.owner, (c) => changeSetting(c, 'day_allowance_in_salary', null, 'on'));
    expect(await w.as(w.manager, (c) => refreshmentsToEnter(c))).toEqual([]);
  });
});

/** One whole day: the meters, the money of all pumps by one operator, and closing. 100 L of petrol make Rs 40,000. */
async function day(date: string, n: number, card = 0, counted?: number) {
  w.clock(date, '21:00');
  await readAll(w, 1000 + 100 * n, 2000, 3000, 4000);
  const today = (await openDay(w.db))!, id = today.id, shifts = Object.fromEntries((await openMoney(w.db, today, w.now)).ready.map((r) => [`shift-${r.key}`, 'on']));
  await w.as(w.operator, (c) => enterMoney(c, { dayId: id, cash: 40000 - card, card, ...shifts }));
  if (counted !== 0) await w.as(w.manager, async (c) => countMoney(c, await lastId('handover', c.sql), { cash: counted ?? 40000 - card, card, note: 'Counted' }));
  if (counted !== 0) await w.as(w.manager, (c) => closeDay(c, id));
}
const count = (d: string, rupees: number, note = '') => w.as(w.manager, (c) => enterCount(c, { day: d, rupees, note }));
const bankIt = (rupees: number, d: string, over: Record<string, unknown> = {}) => w.as(w.manager, (c) => enterMove(c, { kind: 'deposit', day: d, rupees, bankId: bank, way: 'machine', reference: 'S-1', ...over }));
const cash = () => w.as(w.manager, (c) => cashNow(c));

describe('cash in hand (E7 to E9)', () => {
  it('adds up everything that moves cash', async () => {
    expect(await cash()).toBeNull();
    expect((await refused(count('2026-12-01', 1))).fields).toHaveProperty('day');
    expect(await count('2026-11-30', 10000)).toEqual({ day: '2026-11-30', rupees: 10000, difference: null });
    // Handed over but not counted yet: it does not count as cash in hand
    await day('2026-12-01', 1, 5000, 0);
    expect(await cash()).toMatchObject({ inHand: 10000, uncounted: 35000 });
    // The manager's count counts, not what the operator typed in
    await w.as(w.manager, async (c) => countMoney(c, await lastId('handover', c.sql), { cash: 34950, card: 5000, note: 'Counted' }));
    expect(await cash()).toMatchObject({ inHand: 44950, uncounted: 0 });
    // A customer pays the manager in cash, and another one by bank transfer
    const { id } = await w.as(w.owner, (c) => addCustomer(c, { name: 'Customer', payDays: 7, oldBalance: 5000, limit: 10000 }));
    await w.as(w.manager, (c) => enterPayment(c, id, { rupees: 2000, method: 'cash', paidOn: DAY }));
    await w.as(w.manager, (c) => enterPayment(c, id, { rupees: 500, method: 'bank', paidOn: DAY }));
    await spend({ rupees: 700 });
    await spend({ rupees: 900, method: 'bank', bankId: bank });
    // Advances: only the one in cash, and only once it is approved
    const { id: staffId } = await w.as(w.manager, (c) => addPerson(c, { name: 'Pumper', job: 'Pumper', works: 'day', userId: '', startedOn: '2026-01-01', epfNo: '' }));
    await w.as(w.owner, (c) => setPay(c, staffId, { from: '2026-12-01', kind: 'month', rupees: 45000, epf: 'no', leaveDays: 0 }));
    for (const x of [{ rupees: 1000 }, { rupees: 3000, method: 'bank' }, { rupees: 30000, method: 'cash' }]) await w.as(w.manager, (c) => enterAdvance(c, { staffId, givenOn: DAY, ...x }));
    expect((await w.as(w.manager, (c) => advancesOf(c, staffId))).map((a) => [a.rupees, a.method, a.status])).toEqual(expect.arrayContaining([[1000, 'cash', 'approved'], [3000, 'bank', 'approved'], [30000, 'cash', 'waiting']]));
    expect((await refused(w.as(w.manager, (c) => enterAdvance(c, { staffId, givenOn: DAY, rupees: 1, method: 'card' })))).fields).toHaveProperty('method');
    for (const [kind, rupees, over] of [['withdrawal', 6000, { bankId: bank }], ['owner_out', 2500, {}], ['owner_in', 100, {}]] as const) await w.as(w.manager, (c) => enterMove(c, { kind, day: DAY, rupees, ...over }));
    const { inHand } = await bankIt(30000, DAY);
    expect(inHand).toBe(44950 + 2000 - 700 - 1000 + 6000 - 2500 + 100 - 30000);
    expect((await cash())!.book[0].lines.map((l) => l.kind).sort()).toEqual(['customers', 'deposit', 'expenses', 'owner_in', 'owner_out', 'shifts', 'staff', 'withdrawal']);
  });

  it('asks for the bank, the way and the slip number of a deposit (E9)', async () => {
    expect((await refused(bankIt(100, DAY, { bankId: '', way: '', reference: '' }))).fields).toEqual({ bankId: expect.any(String), way: expect.any(String), reference: expect.any(String) });
    expect((await refused(w.as(w.manager, (c) => enterMove(c, { kind: 'gift', day: DAY, rupees: 5 })))).fields).toHaveProperty('kind');
    expect(await bankIt(100, DAY)).toMatchObject({ inHand: null });
    expect(await w.as(w.manager, (c) => cashMoves(c))).toMatchObject([{ kind: 'deposit', bank: 'Sample Bank', way: 'machine', reference: 'S-1' }]);
    await w.as(w.manager, async (c) => cancelMove(c, await lastId('cash_move', c.sql), 'Wrong slip'));
    expect(await w.as(w.manager, (c) => cashMoves(c))).toEqual([]);
  });

  it('compares a count with what should be there, also when an expense is entered later (E8)', async () => {
    await count('2026-11-30', 10000);
    await day('2026-12-01', 1);
    expect((await refused(count(DAY, 49000))).fields).toHaveProperty('note');
    expect(await count(DAY, 49000, 'Counted twice')).toMatchObject({ difference: -1000 });
    expect((await refused(count(DAY, 49000))).fields).toHaveProperty('day');
    const seen = async () => w.as(w.owner, async (c) => countsToSee(c, await cashNow(c)));
    expect(await seen()).toMatchObject([{ day: DAY, difference: -1000, note: 'Counted twice' }]);
    // The expense that was missing explains a part. The next day starts from the count.
    await spend({ rupees: 950 });
    expect(await seen()).toMatchObject([{ difference: -50 }]);
    expect((await cash())!.inHand).toBe(49000);
    await w.as(w.owner, async (c) => markCountsSeen(c, (await cashNow(c))!.counts[0].id));
    expect(await seen()).toEqual([]);
    await w.as(w.manager, async (c) => cancelCount(c, await lastId('cash_count', c.sql), 'Wrong day'));
    expect((await cash())!.inHand).toBe(49050);
  });

  it('warns about cash that is not at the bank on the next day (E9)', async () => {
    await count('2026-11-30', 4000);
    await day('2026-12-01', 1);
    w.clock('2026-12-02', '20:00');
    expect((await cash())!.late).toBeNull();
    w.clock('2026-12-03', '08:00');
    expect((await cash())!.late).toEqual({ rupees: 44000, from: '2026-11-30' });
    expect(await countBankWarnings(w.db, w.now)).toBe(1);
    // A small sum can stay
    await bankIt(39000, '2026-12-03');
    expect((await cash())!.late).toBeNull();
    expect(await countBankWarnings(w.db, w.now)).toBe(0);
  });
});

describe('card money and banks (E10, E11)', () => {
  it('follows the card money until it reaches the bank', async () => {
    const cards = () => w.as(w.manager, (c) => cardsNow(c)), came = (rupees: number, d: string, charge: number | '' = '') => w.as(w.manager, (c) => enterCardReceipt(c, { day: d, rupees, charge, bankId: bank }));
    expect(await cards()).toBeNull();
    expect((await refused(came(1, DAY))).message).toContain('Count the cash first');
    await count('2026-11-30', 0);
    await day('2026-12-01', 1, 5000);
    await day('2026-12-02', 2, 8000);
    expect(await cards()).toMatchObject({ waiting: 13000, late: 0, days: [{ day: '2026-12-01', rupees: 5000 }, { day: '2026-12-02', rupees: 8000 }] });
    // Three bank days after Tuesday 1 December is Friday. The 4th is a holiday here, so the 7th is the third day.
    await w.as(w.manager, (c) => addHoliday(c, { day: '2026-12-04', name: 'Holiday' }));
    w.clock('2026-12-07', '12:00');
    expect((await cards())!.late).toBe(0);
    w.clock('2026-12-08', '12:00');
    expect((await cards())!.late).toBe(5000);
    expect(await came(4900, '2026-12-08', 100)).toEqual({ rupees: 4900, waiting: 8000 });
    expect(await cards()).toMatchObject({ waiting: 8000, late: 0, receipts: [{ rupees: 4900, charge: 100, bank: 'Sample Bank' }] });
    expect((await refused(came(8001, '2026-12-08'))).fields).toHaveProperty('rupees');
    // What the bank kept is a cost of the month
    expect(await w.as(w.manager, (c) => expenseMonth(c, DAY))).toMatchObject({ cardCharges: 100, rupees: 100 });
    await w.as(w.manager, async (c) => cancelCardReceipt(c, await lastId('card_receipt', c.sql), 'Wrong amount'));
    expect((await cards())!.waiting).toBe(13000);
  });

  it('keeps the banks by name only', async () => {
    expect((await refused(w.as(w.manager, (c) => addBank(c, { name: 'Sample Bank 0012-345 678' })))).message).toContain('account number');
    await refused(w.as(w.manager, (c) => addBank(c, { name: 'sample bank' })));
    await w.as(w.manager, (c) => changeBank(c, bank, { name: 'Main Bank' }));
    expect((await listBanks(w.db)).map((b) => [b.name, b.cardsOnly, b.active])).toEqual([['Card Bank', true, true], ['Main Bank', false, false]]);
    expect((await refused(bankIt(100, DAY))).fields).toHaveProperty('bankId');
  });
});

describe('payments for fuel (E12)', () => {
  it('shows how much is paid ahead', async () => {
    const fuel = () => w.as(w.manager, (c) => fuelAccount(c));
    expect(await fuel()).toBeNull();
    await w.as(w.manager, (c) => paySupplier(c, { day: '2026-11-30', rupees: 5000000, bankId: bank, reference: 'T-9' }));
    w.clock(DAY, '15:00');
    const { id } = await w.as(w.operator, (c) => enterDelivery(c, { ...delivery({ litres: '6600', cost: undefined }), 'nozzle-1': 1000, 'nozzle-3': 3000 }));
    expect(await fuel()).toMatchObject({ paid: 5000000, came: 0, ahead: 5000000 });
    await w.as(w.manager, (c) => confirmDelivery(c, id, 400));
    expect(await fuel()).toMatchObject({ paid: 5000000, came: 2640000, ahead: 2360000, from: '2026-11-30' });
    await w.as(w.manager, async (c) => cancelSupplierPayment(c, await lastId('supplier_payment', c.sql), 'Not sent'));
    expect(await fuel()).toBeNull();
  });
});

describe('loans (E13)', () => {
  it('takes what is paid back off the oldest loan first', async () => {
    const { id } = await w.as(w.manager, (c) => addLender(c, { name: 'Test Person', phone: '', oldBalance: 100000 })), move = (x: Record<string, unknown>) => w.as(w.manager, (c) => enterLoanMove(c, id, { day: DAY, method: 'bank', bankId: bank, ...x })), get = async () => (await w.as(w.owner, (c) => findLender(c, id)))!;
    expect(loanAccount('Test Person')).toBe('Loan Payable – Test Person');
    await refused(w.as(w.manager, (c) => addLender(c, { name: 'test person' })));
    await count('2026-11-30', 0);
    await move({ kind: 'borrowed', rupees: 50000, method: 'cash', bankId: '', dueOn: '2026-12-05' });
    expect(await move({ kind: 'repaid', rupees: 120000 })).toEqual({ name: 'Test Person', rupees: 120000, owed: 30000 });
    expect((await cash())!.inHand).toBe(50000);
    expect(await get()).toMatchObject({ owed: 30000, oldLeft: 0, late: 0, nextDue: '2026-12-05', moves: [{ kind: 'borrowed', left: 30000, balance: 150000 }, { kind: 'repaid', balance: 30000 }] });
    expect((await refused(move({ kind: 'repaid', rupees: 30001 }))).fields).toHaveProperty('rupees');
    expect((await refused(move({ kind: 'borrowed', rupees: 5, dueOn: '2026-11-01' }))).fields).toHaveProperty('dueOn');
    w.clock('2026-12-06', '09:00');
    expect(await get()).toMatchObject({ late: 30000 });
    // A loan of which a part is paid back stays. Only the owner changes what was owed before.
    const [borrowed, repaid] = (await get()).moves;
    expect((await refused(w.as(w.owner, (c) => cancelLoanMove(c, borrowed.id, 'Wrong')))).message).toContain('already paid back');
    await expect(w.as(w.manager, (c) => changeLender(c, id, { name: 'Test Person', oldBalance: 90000 }))).rejects.toThrow();
    expect((await refused(w.as(w.owner, (c) => changeLender(c, id, { name: 'Test Person', oldBalance: 60000 })))).fields).toHaveProperty('oldBalance');
    await w.as(w.manager, (c) => changeLender(c, id, { name: 'New Name', phone: '1' }));
    await w.as(w.owner, (c) => cancelLoanMove(c, repaid.id, 'Wrong person'));
    expect((await w.as(w.manager, (c) => listLenders(c))).map((l) => [l.name, l.owed])).toEqual([['New Name', 150000]]);
  });
});

describe('who sees it (E14)', () => {
  it('keeps all of it from an operator', async () => {
    const all: ((c: Parameters<Parameters<World['as']>[1]>[0]) => Promise<unknown>)[] = [
      (c) => expenseMonth(c, DAY), (c) => refreshmentsToEnter(c), (c) => enterExpense(c, {}), (c) => addTypes(c, { names: 'X' }), (c) => cashNow(c), (c) => cashMoves(c), (c) => cardsNow(c), (c) => fuelAccount(c), (c) => enterMove(c, {}), (c) => enterCount(c, {}), (c) => enterCardReceipt(c, {}), (c) => paySupplier(c, {}), (c) => addBank(c, {}), (c) => listLenders(c), (c) => addLender(c, {}), (c) => enterLoanMove(c, 1, {}),
    ];
    for (const run of all) expect((await refused(w.as(w.operator, run))).message).toMatch(/can’t|cannot|not allowed|only/i);
  });
});
