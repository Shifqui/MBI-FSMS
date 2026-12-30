import Link from 'next/link';
import { PAY_METHODS } from '@/domain/credit';
import { money, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { addMonths, dayOf, isMonth, moment, monthName, monthOf, plainDay } from '@/domain/time';
import { dueMonth, salaryMonth, totalOf, type Line } from '@/server/salaries';
import { getSettings } from '@/server/settings';
import { lastSentMonth, listStaff } from '@/server/staff';
import { Checks, Field, Form } from '@/ui/form';
import { Facts, Fold, Table, Warning } from '@/ui/parts';
import { StaffApprovals, workText } from '@/ui/staff';
import { addExtraAction, approveSalariesAction, cancelExtraAction, cancelSalaryPaymentAction, paySalariesAction, sendSalariesAction, takeBackSalariesAction } from '../../../actions';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Salaries' };

const METHODS = Object.entries(PAY_METHODS).filter(([m]) => m !== 'card').map(([value, text]) => ({ value, text }));

/** Only the columns that someone has something in are shown */
const COLUMNS: { head: string; of: (l: Line) => number }[] = [
  { head: 'Pay', of: (l) => l.base }, { head: 'Allowance', of: (l) => l.allowance }, { head: 'Covered shifts', of: (l) => l.cover }, { head: 'Refreshments', of: (l) => l.dayAllowance }, { head: 'Overtime', of: (l) => l.overtime },
  { head: 'Extra', of: (l) => round2(l.plus - l.minus) }, { head: 'EPF', of: (l) => -l.epfStaff }, { head: 'Money short', of: (l) => -l.short }, { head: 'Advance', of: (l) => -l.advance },
];

/** W5 to W12, and W15 */
export default async function Salaries({ searchParams }: PageProps<'/staff/salaries'>) {
  const ctx = await pageCtx('manageStaff'), today = dayOf(ctx.now), current = monthOf(today), asked = (await searchParams).month, month = isMonth(asked) && asked <= current ? asked : (await dueMonth(ctx)) ?? (await lastSentMonth(ctx.sql)) ?? current;
  const m = await salaryMonth(ctx, month), { run, lines } = m, { payRules } = await getSettings(ctx.sql), isOwner = can(ctx.user.role, 'approve'), people = (await listStaff(ctx.sql)).filter((p) => lines.some((l) => l.staffId === p.id));
  const columns = COLUMNS.filter((c) => lines.some(c.of)), unpaid = lines.filter((l) => l.net > 0 && !l.payment), paid = lines.filter((l) => l.payment), extras = lines.flatMap((l) => l.extras.map((x) => ({ ...x, name: l.name }))), epf = totalOf(lines, 'epfStaff'), epfStation = totalOf(lines, 'epfStation'), kinds = new Set(people.filter((p) => p.atPumps).map((p) => p.id));
  const to = (n: number) => `/staff/salaries?month=${addMonths(month, n)}`, state = !run ? 'Not sent yet' : !run.approvedAt ? (isOwner ? 'Waiting for your approval' : 'Waiting for the owner') : unpaid.length ? (paid.length ? `${paid.length} of ${paid.length + unpaid.length} paid` : 'Approved, not paid yet') : 'Paid';
  const back = run && <Fold title={isOwner ? 'Send them back' : 'Take them back'} look="link"><Form action={takeBackSalariesAction} hidden={{ id: run.id }} submit={isOwner ? 'Send them back' : 'Take them back'} look="danger"><p>Then the attendance and the salaries of this month can change again, and the manager sends them once more.</p><Field label="What is wrong" name="reason" /></Form></Fold>;
  return (
    <>
      <div className="head"><h1>Salaries, {monthName(month)}</h1><p className="quiet">{state}</p></div>
      <nav className="choices" aria-label="Month"><Link href={to(-1)}>{monthName(addMonths(month, -1))}</Link>{month < current && <Link href={to(1)}>{monthName(addMonths(month, 1))}</Link>}</nav>
      <StaffApprovals ctx={ctx} salaries={false} />
      {m.back && <p className="warn"><Warning /><span>{m.back.by} sent these salaries back: {m.back.reason}</span></p>}

      <section className="card">
        <h2>{run ? 'What each person gets' : month === current ? 'So far' : 'What each person would get'}</h2>
        <Table head={['Name', 'To pay', ...columns.map((c) => c.head)]} numeric={[1, ...columns.map((_, i) => i + 2)]} empty="There is nobody to pay for this month yet." rows={lines.length ? [
          ...lines.map((l) => ({ key: l.staffId, cells: [
            <span key="n" style={{ display: 'block', minWidth: 130 }}>{l.id ? <Link href={`/staff/salaries/slip/${l.id}`}><b>{l.name}</b></Link> : <Link href={`/staff/${l.staffId}`}><b>{l.name}</b></Link>}<br /><span className="quiet">{workText(l, kinds.has(l.staffId))}</span></span>,
            <b key="t">{money(l.net)}</b>, ...columns.map((c) => (c.of(l) ? money(c.of(l)) : '')),
          ] })),
          { key: 'sum', total: true, cells: ['Together', money(totalOf(lines, 'net')), ...columns.map((c) => money(round2(lines.reduce((sum, l) => sum + c.of(l), 0))))] },
        ] : []} />
        {lines.some((l) => l.dayRate && l.presentDays && !l.dayAllowance) && <p className="quiet">The refreshment money is not in it, because it is given in cash on the day.</p>}
        {m.blockers.length > 0 && lines.length + m.blockers.length > 1 && <div><p><b>Before they can be sent:</b></p><ul>{m.blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>}
        {!run && !m.blockers.length && <Form action={sendSalariesAction} hidden={{ month }} submit={isOwner ? 'Approve the salaries' : 'Send to the owner'}><p>{isOwner ? 'Then they can be paid, and the attendance of this month can’t change any more.' : 'The owner approves them before they are paid. The attendance of this month can’t change while they wait.'}</p></Form>}
        {run && !run.approvedAt && <><p className="quiet">Sent by {run.sentBy}, {moment(run.sentAt)}</p>{isOwner && <Form action={approveSalariesAction} hidden={{ id: run.id }} submit="Approve the salaries" />}{back}</>}
        {run?.approvedAt && <><p className="quiet">Approved by {run.approvedBy}, {moment(run.approvedAt)}</p>{isOwner && !paid.length && back}</>}
      </section>

      {run?.approvedAt && unpaid.length > 0 && <section className="card">
        <h2>Mark as paid</h2>
        <p>Do this after the money is given or sent. Choose the people who were paid in the same way.</p>
        <Form key={unpaid.map((l) => l.id).join()} action={paySalariesAction} hidden={{ id: run.id }} submit="Mark as paid">
          <Checks label="Paid to" name="lines" items={unpaid.map((l) => ({ name: `line-${l.id}`, text: `${l.name}, ${money(l.net)}` }))} />
          <div className="fields"><Field label="Paid by" name="method" empty="Choose" options={METHODS} /><Field label="Paid on" name="paidOn" type="date" value={today} max={today} /><Field label="Cheque or transfer number" name="reference" /></div>
        </Form>
      </section>}

      {paid.length > 0 && <section className="card">
        <h2>Paid</h2>
        <ul className="list">{paid.map(({ payment: p, ...l }) => (
          <li key={l.id}>
            <div className="line"><span><b>{l.name}</b><br /><span className="quiet">Entered by {p!.enteredBy}</span></span><span>{PAY_METHODS[p!.method]}{p!.reference && ` ${p!.reference}`}, {plainDay(p!.paidOn)}</span><b>{money(l.net)}</b></div>
            {(isOwner || dayOf(p!.enteredAt) === today) && <Fold title="Take it out" look="link"><Form action={cancelSalaryPaymentAction} hidden={{ id: p!.id }} submit="Take it out" look="danger"><p>For a payment that was entered wrong. It stays on record.</p><Field label="What went wrong" name="reason" /></Form></Fold>}
          </li>
        ))}</ul>
      </section>}

      {(lines.length > 0 && (!run || extras.length > 0)) && <section className="card">
        <h2>Extra lines</h2>
        <p>A bonus, such as for Ramadan or Eid, or something else that is taken off. They are printed on the salary slip. EPF is not worked out from them.</p>
        {extras.length > 0 && <ul className="list">{extras.map((x) => <li key={x.id}><div className="line"><span><b>{x.name}</b><br /><span className="quiet">{x.reason}</span></span><b>{money(x.rupees)}</b>{!run && <Form action={cancelExtraAction} hidden={{ id: x.id }} submit="Take it out" look="link" className="" />}</div></li>)}</ul>}
        {!run && <Fold title="Add an extra line"><Form action={addExtraAction} hidden={{ month }} submit="Save"><div className="fields">
          <Field label="Name" name="staffId" empty="Choose a person" options={people.map((p) => ({ value: p.id, text: p.name }))} /><Field label="What it does" name="direction" empty="Choose" options={[{ value: 'plus', text: 'Is added to the salary' }, { value: 'minus', text: 'Is taken off the salary' }]} />
          <Field label="Amount, Rs" name="rupees" numeric /><Field label="What it is for" name="reason" />
        </div></Form></Fold>}
      </section>}

      {lines.some((l) => l.epfBase) && <section className="card">
        <h2>EPF and ETF for this month</h2>
        <Facts wide items={[
          [`EPF from the salaries${run ? '' : `, ${payRules.epfStaff}%`}`, money(epf)], [`EPF from the station${run ? '' : `, ${payRules.epfStation}%`}`, money(epfStation)], [<b key="e">EPF to pay</b>, <b key="v">{money(round2(epf + epfStation))}</b>],
          [<b key="f">ETF to pay</b>, <b key="w">{money(totalOf(lines, 'etf'))}</b>],
        ]} />
        <p className="quiet">The station pays both by the last working day of {monthName(addMonths(month, 1))}. They are worked out from the pay, the allowances and covered shifts, without overtime and extra lines.</p>
      </section>}
      <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/staff">Back to Staff</Link>
    </>
  );
}
