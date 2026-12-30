import Link from 'next/link';
import { PAY_METHODS } from '@/domain/credit';
import { count, money } from '@/domain/numbers';
import { PAY_KINDS, PAY_UNITS, type Work } from '@/domain/pay';
import { can, type Role } from '@/domain/roles';
import { moment, monthName, plainDay } from '@/domain/time';
import type { Ctx } from '@/server/context';
import { salaryMonth, totalOf, waitingAdvances, waitingRun, type Line, type SlipRow } from '@/server/salaries';
import { accountName, type Person, type Terms } from '@/server/staff';
import { decideAdvanceAction } from '@/app/actions';
import { Field, Form } from './form';
import { Table } from './parts';

/** The ways in which the station pays its staff */
export const PAID_OUT = Object.entries(PAY_METHODS).filter(([m]) => m !== 'card').map(([value, text]) => ({ value, text }));

const REFUSE = { name: 'decision', submitValue: 'approve', value: 'refuse', text: 'Refuse' };

/** W9 and W10: advances and salaries that wait for the owner. The owner decides; the manager sees that they wait. */
export async function StaffApprovals({ ctx, salaries = true }: { ctx: Ctx; /** Off on the page that shows them anyway */ salaries?: boolean }) {
  const advances = await waitingAdvances(ctx), run = salaries ? await waitingRun(ctx) : null, lines = run ? (await salaryMonth(ctx, run.month)).lines : [], decides = can(ctx.user.role, 'approve');
  return (
    <>
      {run && <section className="card row">
        <span><b>The salaries of {monthName(run.month)} {decides ? 'wait for your approval' : 'wait for the owner'}</b><br /><span className="quiet">{count(lines.length, 'people').replace(/^1 people/, '1 person')}, {money(totalOf(lines, 'net'))} to pay. Sent by {run.sentBy}, {moment(run.sentAt)}</span></span>
        <Link className={decides ? 'button primary' : 'button secondary'} href={`/staff/salaries?month=${run.month}`}>Open the salaries</Link>
      </section>}
      {advances.map((a) => (
        <section key={a.id} className="card">
          <h2>{decides ? 'Salary advance to approve' : 'Salary advance waiting for the owner'}</h2>
          <p><b>{a.name}, {money(a.rupees)}, given on {plainDay(a.givenOn)}.</b> {a.note}{a.why && <><br />{a.why}</>}<br /><span className="quiet">{a.enteredBy}, {moment(a.enteredAt)}</span></p>
          {decides && <Form action={decideAdvanceAction} hidden={{ id: a.id }} submit="Approve" other={REFUSE} />}
        </section>
      ))}
    </>
  );
}

export const PersonFields = ({ p, accounts, today }: { p?: Person; accounts: { id: number; name: string; role: Role }[]; today: string }) => (
  <div className="fields">
    <Field label="Name" name="name" value={p?.name} /><Field label="Job" name="job" value={p?.job} hint="Such as pumper, manager or accountant" />
    <Field label="Works" name="works" empty="Choose" value={p && (p.atPumps ? 'pumps' : 'day')} options={[{ value: 'pumps', text: 'In the shifts of the pumps' }, { value: 'day', text: 'By the day' }]} />
    <Field label="First working day" name="startedOn" type="date" value={p?.startedOn} max={p ? undefined : `${Number(today.slice(0, 4)) + 1}-12-31`} />
    <Field label="Phone" name="phone" value={p?.phone ?? undefined} /><Field label="EPF number" name="epfNo" value={p?.epfNo ?? undefined} hint="Printed on the salary slip" />
    <Field label="Signs in as" name="userId" empty="Does not sign in" value={p?.userId ?? undefined} options={accounts.map((a) => ({ value: a.id, text: accountName(a) }))} hint="Then they can see their own shifts and salary" />
  </div>
);

export const PayFields = ({ t, months, month }: { t?: Terms; months: string[]; month: string }) => (
  <div className="fields">
    <Field label="Paid" name="kind" empty="Choose" value={t?.kind} options={Object.entries(PAY_KINDS).map(([value, text]) => ({ value, text }))} />
    <Field label="Pay, Rs" name="rupees" numeric value={t?.rupees} hint="For one month, day or shift" />
    <Field label="Allowance a month, Rs" name="allowance" numeric value={t?.allowance || undefined} hint="Leave empty if none" />
    <Field label="Refreshments, Rs for each day" name="dayAllowance" numeric value={t?.dayAllowance || undefined} hint="For each day the person comes. Leave empty if none." />
    <Field label="Overtime, Rs for one hour" name="overtimeRate" numeric value={t?.overtimeRate || undefined} hint="Leave empty if none. The law asks for at least 1.5 times the normal pay of an hour." />
    <Field label="Paid leave, days a year" name="leaveDays" numeric value={t?.leaveDays ?? 0} hint="0 when there is no paid leave" />
    <Field label="EPF and ETF" name="epf" empty="Choose" value={t && (t.epf ? 'yes' : 'no')} hint="The EPF Department asks for temporary, casual and shift staff too" options={[{ value: 'yes', text: 'Yes' }, { value: 'no', text: 'No' }]} />
    <Field label="From the start of" name="from" value={month} options={months.map((m) => ({ value: m, text: monthName(m) }))} />
  </div>
);

/** 26 days at work, 1 day of paid leave */
export function workText(w: Work, byShift: boolean): string {
  return [
    `${byShift ? count(w.shifts, 'shifts') : count(w.days, 'days')} at work`,
    ...((byShift ? w.leaveShifts : w.leaveDays) ? [`${byShift ? count(w.leaveShifts, 'shifts') : count(w.leaveDays, 'days')} of paid leave`] : []),
    ...(w.coverDays ? [`covered ${count(w.coverDays, 'days')} for someone`] : []), ...(w.absentDays ? [`${count(w.absentDays, 'days')} absent without pay`] : []), ...(w.overtimeHours ? [`${count(w.overtimeHours, 'hours')} overtime`] : []),
  ].join(', ');
}

/** How the pay of a line comes about, for the salary slip */
export function baseText(l: Line): string {
  if (l.kind === 'month') return `Pay for the month${l.absentDays ? `, less ${count(l.absentDays, 'days')} without pay` : ''}`;
  const n = l.kind === 'day' ? l.days + l.leaveDays : l.shifts + l.leaveShifts;
  return `${count(Math.round(n * 100) / 100, l.kind === 'day' ? 'days' : 'shifts')} at ${money(l.rate)} ${PAY_UNITS[l.kind]}`;
}

export const SlipTable = ({ rows }: { rows: SlipRow[] }) => <Table head={['Month', 'Amount', 'Paid']} numeric={[1]} empty="No salary yet." rows={rows.map((l) => ({
  key: l.id!, cells: [<Link key="m" href={`/staff/salaries/slip/${l.id}`}>{monthName(l.month)}</Link>, money(l.net), l.payment ? plainDay(l.payment.paidOn) : l.approved ? 'Not yet' : 'Waiting for the owner'],
}))} />;
