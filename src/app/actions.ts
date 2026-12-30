'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { SettingName } from '@/domain/defaults';
import { difference, exactLitres, litres, money, signedLitres } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { monthName, plainDay, shortDay } from '@/domain/time';
import { addCustomer, cancelBill, cancelPayment, changeCustomer, customerChoices, enterPayment, makeBill, makeDueBills, setCreditLimit, setCustomerActive, setLetterhead, setOldBalance } from '@/server/accounts';
import { addBank, changeBank } from '@/server/banks';
import { cancelCardReceipt, cancelCount, cancelMove, cancelSupplierPayment, enterCardReceipt, enterCount, enterMove, markCountsSeen, paySupplier } from '@/server/cash';
import { change, RuleError, type Ctx } from '@/server/context';
import { getDb } from '@/server/db';
import { adjustStock, closeDay, decideAdjustment } from '@/server/closing';
import { askCorrection, decideCorrection, enterLateSlip, markCorrectionsSeen, type CorrectionKind } from '@/server/corrections';
import { checkStart, saveStart, saveWater, settleDifference } from '@/server/checks';
import { cancelDelivery, checkArrival, confirmDelivery, correctDelivery, enterDelivery, type ArrivalView } from '@/server/deliveries';
import { addTypes, cancelExpense, changeType, enterExpense, enterRefreshments, markExpensesSeen } from '@/server/expenses';
import { cancelMoney, correctMoney, countMoney, enterMoney, shiftsToHandOver } from '@/server/handovers';
import { addLender, cancelLoanMove, changeLender, enterLoanMove } from '@/server/loans';
import { cancelPrice, setPrice } from '@/server/money';
import { addAttendance, copyWeek, repeatWeek, saveAttendance, savePlan } from '@/server/roster';
import { addExtra, approveSalaries, cancelAdvance, cancelExtra, cancelSalaryPayment, decideAdvance, enterAdvance, paySalaries, sendSalaries, takeBackSalaries } from '@/server/salaries';
import { cancelMeterEvent, checkClosing, correctReading, recordMeterEvent, saveClosing, saveDip, type ReadingCheck } from '@/server/readings';
import { markShortagesSeen } from '@/server/reports';
import { addSlip, correctSlip, moveToAccount, paySameDay, removeSlip, unpaySameDay } from '@/server/slips';
import { cancelShift, checkShift, markShift, saveShift, unmarkShift } from '@/server/shift-readings';
import { setShifts } from '@/server/shifts';
import { addHoliday, changeSetting, removeHoliday } from '@/server/settings';
import { addNozzle, addPump, correctStartReading, saveFuel, saveTank, setStartCost, startStation, switchOff } from '@/server/station';
import { addPerson, changePerson, setLastDay, setPay } from '@/server/staff';
import { updateAlerts } from '@/server/stock';
import { saveMessage, setMessageDetails, takeBackMessage } from '@/server/supplier-message';
import { cancelTaxInvoice, makeTaxInvoice } from '@/server/tax-invoices';
import { addUser, createFirstOwner, resetPassword, setUserActive, signIn, signOut } from '@/server/users';
import { currentUser, HOME, setSession, takeSession } from './session';

export type FormState = { error?: string; fields?: Record<string, string>; ok?: string; next?: string; at?: number };
type Input = Record<string, string>;
type Result = string | { ok?: string; next?: string };

const input = (data: FormData): Input => Object.fromEntries([...data].filter((e): e is [string, string] => typeof e[1] === 'string'));

async function guarded<T>(run: () => Promise<T>): Promise<T | FormState> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof RuleError) return { error: e.message, fields: e.fields, at: Date.now() };
    throw e;
  }
}

/** Every change goes through here: signed in, one at a time, and the time comes from the server */
async function act(data: FormData, run: (ctx: Ctx, f: Input) => Promise<Result>): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect('/login');
  const db = await getDb();
  return guarded(async () => {
    const result = await change(db, user, new Date(), (ctx) => run(ctx, input(data)));
    revalidatePath('/', 'layout');
    return { ...(typeof result === 'string' ? { ok: result } : result), at: Date.now() };
  });
}

// Accounts

export async function signInAction(_: FormState, data: FormData): Promise<FormState> {
  const f = input(data), failed = await guarded(async () => { await setSession(await signIn(await getDb(), f.username, f.password, new Date())); return null; });
  return failed ?? redirect('/');
}

export async function signOutAction() {
  const token = await takeSession();
  if (token) await signOut(await getDb(), token);
  redirect('/login');
}

export async function firstOwnerAction(_: FormState, data: FormData): Promise<FormState> {
  const f = input(data), failed = await guarded(async () => {
    const code = process.env.SETUP_CODE;
    if (process.env.NODE_ENV === 'production' && (!code || f.code !== code)) throw new RuleError('The setup code is wrong.', { code: 'This does not match SETUP_CODE on the server.' });
    const db = await getDb();
    await createFirstOwner(db, f, new Date());
    await setSession(await signIn(db, f.username, f.password, new Date()));
    return null;
  });
  return failed ?? redirect('/setup');
}

export const addUserAction = async (_: FormState, data: FormData) => act(data, async (c, f) => `${(await addUser(c, f)).name} can sign in now.`);
export const userActiveAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await setUserActive(c, Number(f.id), f.active === 'yes'); return f.active === 'yes' ? 'Account switched on.' : 'Account switched off.'; });
export const resetPasswordAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await resetPassword(c, Number(f.id), f.password); return 'Password changed. They have to sign in again.'; });

// Readings

export async function checkClosingAction(pumpId: number, typed: Input): Promise<{ checks?: ReadingCheck[]; error?: string }> {
  const user = await currentUser();
  if (!user) redirect('/login');
  const db = await getDb(), result = await guarded(async () => ({ checks: await checkClosing({ sql: db, user, now: new Date() }, Number(pumpId), typed) }));
  return 'checks' in result ? result : { error: (result as FormState).error };
}
export const saveClosingAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await saveClosing(c, Number(f.pumpId), f); return { ok: 'Readings saved.', next: '/readings' }; });
export async function checkShiftAction(shiftId: number, day: string, typed: Input): Promise<{ checks?: ReadingCheck[]; error?: string }> {
  const user = await currentUser();
  if (!user) redirect('/login');
  const db = await getDb(), result = await guarded(async () => ({ checks: await checkShift({ sql: db, user, now: new Date() }, Number(shiftId), String(day), typed) }));
  return 'checks' in result ? result : { error: (result as FormState).error };
}
export const saveShiftAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { 
  await saveShift(c, Number(f.shiftId), f.day, f);
  const mine = (await shiftsToHandOver(c)).some((d) => d.shifts.some((s) => s.mine));
  return { ok: mine ? 'Readings saved. Next, hand over the money.' : 'Readings saved.', next: '/readings' };
});
export async function checkStartAction(shiftId: number, day: string, typed: Input): Promise<{ checks?: ReadingCheck[]; error?: string }> {
  const user = await currentUser();
  if (!user) redirect('/login');
  const db = await getDb(), result = await guarded(async () => ({ checks: await checkStart({ sql: db, user, now: new Date() }, Number(shiftId), String(day), typed) }));
  return 'checks' in result ? result : { error: (result as FormState).error };
}
export const saveStartAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { different } = await saveStart(c, Number(f.shiftId), f.day, f); return { ok: different ? 'Check saved. The manager can see that a meter was different.' : 'Check saved. The meters match.', next: '/readings' }; });
export const settleDifferenceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await settleDifference(c, Number(f.id), f.cause); return 'Saved. The cause stays on record.'; });
export const saveWaterAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { over } = await saveWater(c, f); return over.length ? `Water depth saved. ${over.join(' and ')} has too much water.` : 'Water depth saved.'; });
export const cancelShiftAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelShift(c, Number(f.id), f.reason); return 'Readings taken out. They stay on record.'; });
export const markShiftAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await markShift(c, Number(f.id), f); return 'Saved. This shift no longer holds up the close.'; });
export const unmarkShiftAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await unmarkShift(c, Number(f.id)); return 'Taken back. The day needs the readings of this shift again.'; });
export const saveDipAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await saveDip(c, Number(f.tankId), f.depth); return { ok: 'Dip saved.', next: '/readings' }; });
export const correctReadingAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await correctReading(c, Number(f.id), f.value, f.reason); return 'Reading corrected. The first reading stays on record.'; });
export const meterEventAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await recordMeterEvent(c, f); return 'Saved.'; });
export const cancelMeterEventAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelMeterEvent(c, Number(f.id), f.reason); return 'Taken out. It stays in the audit trail.'; });

// Deliveries

export async function checkArrivalAction(typed: Input): Promise<ArrivalView | null> {
  const user = await currentUser();
  if (!user) redirect('/login');
  const db = await getDb(), result = await guarded(() => change(db, user, new Date(), (c) => checkArrival(c, typed)));
  return 'readings' in result ? result : null;
}
export const enterDeliveryAction = async (_: FormState, data: FormData) => act(data, async (c, f) => {
  const d = await enterDelivery(c, f), what = `${litres(d.litres)} L of ${d.fuel}`;
  return d.waiting ? { ok: `Delivery sent. ${what} counts in stock when the manager confirms it.`, next: '/readings' } : { ok: `Delivery saved. ${what} now counts in stock.` };
});
export const confirmDeliveryAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const d = await confirmDelivery(c, Number(f.id), f.cost); return `Delivery confirmed. ${litres(d.litres)} L of ${d.fuel} now counts in stock.`; });
export const correctDeliveryAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await correctDelivery(c, Number(f.id), f); return 'Delivery corrected. The first entry stays on record.'; });
export const cancelDeliveryAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelDelivery(c, Number(f.id), f.reason); return 'Delivery taken out. It stays on record.'; });

// Stock and closing

export const adjustStockAction = async (_: FormState, data: FormData) => act(data, async (c, f) => {
  const a = await adjustStock(c, f);
  return a.waiting ? 'Sent to the owner. It counts in stock when the owner approves it.' : `Adjustment saved. ${signedLitres(a.litres)} of ${a.fuel}.`;
});
export const decideAdjustmentAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await decideAdjustment(c, Number(f.id), f.decision === 'approve'); return f.decision === 'approve' ? 'Adjustment approved.' : 'Adjustment refused. Stock stays as it was.'; });
export const closeDayAction = async (_: FormState, data: FormData) => act(data, async (c, f) => `${plainDay((await closeDay(c, Number(f.id))).day)} is closed. The next day starts from this book stock.`);
export const askCorrectionAction = async (_: FormState, data: FormData) => act(data, async (c, f) => {
  const { waiting } = await askCorrection(c, { kind: f.kind as CorrectionKind, subjectId: Number(f.id), value: f.value, reason: f.reason });
  return waiting ? 'Sent to the owner. Nothing changes until the owner approves it.' : `Corrected. The figures after it have been worked out again.${can(c.user.role, 'approve') ? '' : ' The owner can see it.'}`;
});
export const decideCorrectionAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await decideCorrection(c, Number(f.id), f.decision === 'approve'); return f.decision === 'approve' ? 'Correction approved. The figures after it have been worked out again.' : 'Correction refused. Nothing changed.'; });

// Sales and cash

const outcome = (v: number | null) => (v == null ? '' : ` ${difference(v)}.`);
export const enterMoneyAction = async (_: FormState, data: FormData) => act(data, async (c, f) => {
  const { counted, difference: out } = await enterMoney(c, f);
  return counted ? { ok: `Money saved as counted.${outcome(out)}`, next: '/sales' } : { ok: 'Money handed over. The manager counts it next.', next: '/readings' };
});
export const countMoneyAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { operator, difference: out } = await countMoney(c, Number(f.id), f); return `The money from ${operator} is counted.${outcome(out)}`; });
export const correctMoneyAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await correctMoney(c, Number(f.id), f); return 'Corrected. The first amounts stay on record.'; });
export const cancelMoneyAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelMoney(c, Number(f.id), f.reason); return 'Taken out. It stays on record, and the money can be entered again.'; });
export const setPriceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const p = await setPrice(c, f); return `${p.fuel} costs ${money(p.rupees)} from ${plainDay(p.from)}.`; });
export const cancelPriceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelPrice(c, Number(f.id)); return 'Price taken out.'; });

// What the owner ticks off

export const correctionsSeenAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await markCorrectionsSeen(c, Number(f.upTo)); return 'Ticked off. The corrections stay in the audit trail.'; });
export const shortagesSeenAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await markShortagesSeen(c, f.upTo); return 'Ticked off. You find them again under Money short, by operator.'; });

// Credit customers

export const enterSlipAction = async (_: FormState, data: FormData) => act(data, async (c, f) => {
  const s = await addSlip(c, f), ask = (await customerChoices(c)).find((x) => x.id === s.customerId)?.askFirst;
  return `Slip ${s.slipNo} saved: ${exactLitres(s.litres)} of ${s.fuel} for ${s.customer}${s.rupees == null ? '' : `, ${money(s.rupees)}`}.${!ask ? '' : can(c.user.role, 'manageCredit') ? ` ${s.customer} has no credit left.` : ` Ask the manager before you give ${s.customer} more.`}`;
});
export const lateSlipAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const s = await enterLateSlip(c, f); return `Slip ${s.slipNo} of ${s.customer} is saved for ${plainDay(s.day)}.${can(c.user.role, 'approve') ? '' : ' The owner can see it.'}`; });
export const sameDayAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const s = await addSlip(c, f, true); return `Saved: ${s.customer}, ${exactLitres(s.litres)} of ${s.fuel}${s.rupees == null ? '' : `, ${money(s.rupees)} to be paid today`}.`; });
export const sameDayPaidAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const p = await paySameDay(c, Number(f.id), f); return `${p.name} has paid ${money(p.rupees)}.`; });
export const sameDayUnpaidAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await unpaySameDay(c, Number(f.id), f.reason); return 'Payment taken back. It is in the list of people who still have to pay.'; });
export const moveToAccountAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const s = await moveToAccount(c, Number(f.id), f); return `Slip ${s.slipNo} is on the account of ${s.customer} now.`; });
export const correctSlipAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await correctSlip(c, Number(f.id), f); return 'Slip corrected. The first entry stays on record.'; });
export const removeSlipAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await removeSlip(c, Number(f.id), f.reason); return 'Slip taken out. It stays on record.'; });
export const addCustomerAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const x = await addCustomer(c, f); return { ok: `${x.name} is in the list.${x.limit == null ? ' The owner sets the credit limit next.' : ''}`, next: `/credit/${x.id}` }; });
export const changeCustomerAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await changeCustomer(c, Number(f.id), f); return 'Details saved.'; });
export const creditLimitAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await setCreditLimit(c, Number(f.id), f.limit); return 'Credit limit saved.'; });
export const oldBalanceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await setOldBalance(c, Number(f.id), f.oldBalance, f.reason); return 'Old balance saved.'; });
export const customerActiveAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await setCustomerActive(c, Number(f.id), f.active === 'yes'); return f.active === 'yes' ? 'This customer can have fuel on credit again.' : 'Credit stopped. What they owe stays on record.'; });
export const enterPaymentAction = async (_: FormState, data: FormData) => act(data, async (c, f) => {
  const p = await enterPayment(c, Number(f.id), f);
  return `${money(p.rupees)} from ${p.name} is saved. ${p.owed > 0 ? `They still owe ${money(p.owed)}.` : p.owed < 0 ? `They have paid ${money(-p.owed)} ahead.` : 'They owe nothing now.'}`;
});
export const cancelPaymentAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelPayment(c, Number(f.id), f.reason); return 'Payment taken out. It stays on record.'; });
export const makeBillsAction = async (_: FormState, data: FormData) => act(data, async (c) => { const { ids } = await makeDueBills(c); return ids.length === 1 ? { ok: `Bill ${ids[0]} is ready to print.`, next: `/credit/bill/${ids[0]}` } : { ok: `${ids.length} bills are ready to print.`, next: '/credit' }; });
export const makeBillAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const id = await makeBill(c, Number(f.id), f); return { ok: `Bill ${id} is ready to print.`, next: `/credit/bill/${id}` }; });
export const taxInvoiceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => ({ ok: `Tax invoice ${await makeTaxInvoice(c, Number(f.id), f.day)} is ready to print.`, next: `/credit/bill/${Number(f.id)}/tax-invoice` }));
export const cancelTaxInvoiceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => ({ ok: 'Tax invoice cancelled. Its number stays on record.', next: `/credit/bill/${await cancelTaxInvoice(c, Number(f.id), f.reason)}` }));
export const cancelBillAction = async (_: FormState, data: FormData) => act(data, async (c, f) => ({ ok: `Bill ${Number(f.id)} is taken out. Its slips go on the next bill.`, next: `/credit/${await cancelBill(c, Number(f.id), f.reason)}` }));
export const messageDetailsAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await setMessageDetails(c, f); return 'Saved. It is in the daily message from now on.'; });
export const letterheadAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await setLetterhead(c, f); return 'Saved. It is printed at the top of the bills.'; });

// Staff

export const addPersonAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const p = await addPerson(c, f); return { ok: `${p.name} is in the staff list. ${can(c.user.role, 'setPay') ? 'Set the pay next.' : 'The owner sets the pay next.'}`, next: `/staff/${p.id}` }; });
export const changePersonAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await changePerson(c, Number(f.id), f); return 'Details saved.'; });
export const lastDayAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const p = await setLastDay(c, Number(f.id), f.leftOn); return p.leftOn ? `Saved. ${p.name} is out of the plan after ${plainDay(p.leftOn)}.${p.account ? ' The owner can switch off their account on the People page.' : ''}` : `${p.name} works here again.`; });
export const setPayAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const p = await setPay(c, Number(f.id), f); return `The pay of ${p.name} counts from ${monthName(p.from)}.`; });
export const savePlanAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { changed } = await savePlan(c, f); return changed ? 'Plan saved.' : 'Nothing was changed.'; });
export const copyWeekAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { filled } = await copyWeek(c, f.monday); return `${filled === 1 ? 'One shift is' : `${filled} shifts are`} filled in from the week before.`; });
export const repeatWeekAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { filled, upTo } = await repeatWeek(c, f); return `${filled === 1 ? 'One shift is' : `${filled} shifts are`} filled in, up to ${plainDay(upTo)}.`; });
export const saveAttendanceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { day, saved } = await saveAttendance(c, f); return saved ? `Attendance of ${shortDay(day)} saved.` : 'Nothing was changed.'; });
export const addAttendanceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { name, day } = await addAttendance(c, f); return `${name} is added to ${shortDay(day)}.`; });
export const enterAdvanceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const a = await enterAdvance(c, f); return a.why ? `Sent to the owner. ${a.why} The ${money(a.rupees)} for ${a.name} counts when the owner approves it.` : `Saved. ${money(a.rupees)} is taken off the next salary of ${a.name}.`; });
export const decideAdvanceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await decideAdvance(c, Number(f.id), f.decision === 'approve'); return f.decision === 'approve' ? 'Advance approved. It is taken off the next salary.' : 'Advance refused.'; });
export const cancelAdvanceAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelAdvance(c, Number(f.id), f.reason); return 'Advance taken out. It stays on record.'; });
export const addExtraAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { name } = await addExtra(c, f); return `Saved. The salary of ${name} is worked out again.`; });
export const cancelExtraAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelExtra(c, Number(f.id)); return 'Taken out. It stays on record.'; });
export const sendSalariesAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { waiting, month } = await sendSalaries(c, f.month); return waiting ? `The salaries of ${monthName(month)} are sent to the owner. They can be paid once the owner approves them.` : `The salaries of ${monthName(month)} are approved and can be paid.`; });
export const approveSalariesAction = async (_: FormState, data: FormData) => act(data, async (c, f) => `The salaries of ${monthName((await approveSalaries(c, Number(f.id))).month)} are approved and can be paid.`);
export const takeBackSalariesAction = async (_: FormState, data: FormData) => act(data, async (c, f) => `The salaries of ${monthName((await takeBackSalaries(c, Number(f.id), f.reason)).month)} are back with the manager and can change again.`);
export const paySalariesAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { names, rupees } = await paySalaries(c, Number(f.id), f); return `${names.length === 1 ? `The salary of ${names[0]} is` : `${names.length} salaries are`} marked as paid, ${money(rupees)}.`; });
export const cancelSalaryPaymentAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelSalaryPayment(c, Number(f.id), f.reason); return 'Payment taken out. It stays on record.'; });

// Reports and the daily message

export const saveMessageAction = async (_: FormState, data: FormData) => act(data, async (c, f) => `The message for ${plainDay((await saveMessage(c, f)).day)} is marked as sent.`);
export const takeBackMessageAction = async (_: FormState, data: FormData) => act(data, async (c, f) => `The message for ${plainDay((await takeBackMessage(c, Number(f.id))).day)} counts as not sent.`);
export const startCostAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { fuel, cost } = await setStartCost(c, Number(f.id), f.cost); return `Saved. The ${fuel} in the tank at the start counts at ${money(cost)} a litre.`; });

// Expenses

export const enterExpenseAction = async (_: FormState, data: FormData) => act(data, async (c, f) => {
  const e = await enterExpense(c, f);
  return `Saved: ${e.type}, ${money(e.rupees)}.${e.flagged.length ? ' The owner sees this day, because it is over a limit.' : ''}${e.tooMuchCash ? ' It was paid in cash, so the tax office may not accept it as a cost.' : ''}`;
});
export const cancelExpenseAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelExpense(c, Number(f.id), f.reason); return 'Expense taken out. It stays on record.'; });
export const refreshmentsAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { days, rupees } = await enterRefreshments(c, f); return `Refreshment money of ${days === 1 ? 'one day' : `${days} days`} saved, ${money(rupees)}.`; });
export const expensesSeenAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await markExpensesSeen(c, Number(f.upTo)); return 'Ticked off. You find them again on the Expenses page.'; });
export const addTypesAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { added } = await addTypes(c, f); return added.length === 1 ? `${added[0]} is in the list.` : `${added.length} types are in the list.`; });
export const changeTypeAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await changeType(c, Number(f.id), f); return 'Type saved.'; });

// Cash, banks and loans

const leftInHand = (v: number | null) => (v == null ? '' : v < 0 ? ' More cash has gone out than came in, so something is not entered yet.' : ` ${money(v)} is in hand now.`);
export const countCashAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { rupees, difference: out } = await enterCount(c, f); return `${money(rupees)} saved as counted.${outcome(out)}`; });
export const cancelCountAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelCount(c, Number(f.id), f.reason); return 'Count taken out. It stays on record.'; });
export const countsSeenAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await markCountsSeen(c, Number(f.upTo)); return 'Ticked off. The counts stay on the Cash and bank page.'; });
export const cashMoveAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { kind, rupees, inHand } = await enterMove(c, f); return `${money(rupees)} ${{ deposit: 'taken to the bank', withdrawal: 'taken from the bank', owner_out: 'given to the owner', owner_in: 'put in by the owner' }[kind]}.${leftInHand(inHand)}`; });
export const cancelMoveAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelMove(c, Number(f.id), f.reason); return 'Taken out. It stays on record.'; });
export const cardReceiptAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { rupees, waiting } = await enterCardReceipt(c, f); return `${money(rupees)} of card money saved. ${waiting ? `${money(waiting)} is still on its way.` : 'Nothing is on its way now.'}`; });
export const cancelCardReceiptAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelCardReceipt(c, Number(f.id), f.reason); return 'Taken out. This card money is on its way again.'; });
export const supplierPaymentAction = async (_: FormState, data: FormData) => act(data, async (c, f) => `${money((await paySupplier(c, f)).rupees)} for fuel saved.`);
export const cancelSupplierPaymentAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelSupplierPayment(c, Number(f.id), f.reason); return 'Payment taken out. It stays on record.'; });
export const addBankAction = async (_: FormState, data: FormData) => act(data, async (c, f) => `${(await addBank(c, f)).name} is in the list.`);
export const changeBankAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await changeBank(c, Number(f.id), f); return 'Bank saved.'; });
export const addLenderAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const l = await addLender(c, f); return { ok: `${l.name} is in the list.`, next: `/bank/loans/${l.id}` }; });
export const changeLenderAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await changeLender(c, Number(f.id), f); return 'Details saved.'; });
export const loanMoveAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { const { name, rupees, owed } = await enterLoanMove(c, Number(f.lenderId), f); return `${money(rupees)} ${f.kind === 'borrowed' ? 'borrowed from' : 'paid back to'} ${name}. ${owed ? `The station owes ${money(owed)} now.` : 'Nothing is owed now.'}`; });
export const cancelLoanMoveAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await cancelLoanMove(c, Number(f.id), f.reason); return 'Taken out. It stays on record.'; });

// Setup and limits

export const startStationAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await startStation(c, { asOf: f.asOf, values: f }); await updateAlerts(c, true); return { ok: 'The station has started.', next: HOME[c.user.role] }; });
export const correctStartReadingAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await correctStartReading(c, Number(f.id), f.value, f.reason); return 'Starting reading corrected.'; });
export const saveTankAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await saveTank(c, f.id ? Number(f.id) : null, f); await updateAlerts(c, true); return 'Tank saved.'; });
export const saveFuelAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await saveFuel(c, f.id ? Number(f.id) : null, f); await updateAlerts(c, true); return 'Fuel saved.'; });
export const addPumpAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await addPump(c, f); return 'Pump added.'; });
export const addNozzleAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await addNozzle(c, f); return 'Nozzle added.'; });
export const setShiftsAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await setShifts(c, Number(f.pumpId), f); return 'Shift times saved.'; });
export const switchOffAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await switchOff(c, f.kind === 'tank' ? 'tank' : 'nozzle', Number(f.id), f.off === 'yes'); await updateAlerts(c, true); return f.off === 'yes' ? 'Switched off.' : 'Switched on.'; });
export const addHolidayAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await addHoliday(c, f); await updateAlerts(c, true); return 'Holiday added.'; });
export const removeHolidayAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await removeHoliday(c, Number(f.id)); await updateAlerts(c, true); return 'Holiday removed.'; });
export const changeSettingAction = async (_: FormState, data: FormData) => act(data, async (c, f) => { await changeSetting(c, f.name as SettingName, f.fuelId ? Number(f.fuelId) : null, f.value); await updateAlerts(c, true); return 'Limit saved. It applies from today.'; });
