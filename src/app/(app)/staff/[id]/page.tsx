import { notFound } from 'next/navigation';
import { PAY_METHODS } from '@/domain/credit';
import { money } from '@/domain/numbers';
import { STATUS_NAMES } from '@/domain/pay';
import { can } from '@/domain/roles';
import { dayOf, longDay, monthName, monthOf, shortDay } from '@/domain/time';
import { markText, workOf } from '@/server/roster';
import { advanceLeft, advancesOf, managerCanUndo, salariesOf } from '@/server/salaries';
import { findPerson, freeAccounts, payMonths, payText, termsOf } from '@/server/staff';
import { Field, Form } from '@/ui/form';
import { Facts, Fold, Table } from '@/ui/parts';
import { PAID_OUT, PayFields, PersonFields, SlipTable, workText } from '@/ui/staff';
import { cancelAdvanceAction, changePersonAction, enterAdvanceAction, lastDayAction, setPayAction } from '../../../actions';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Staff' };

const STATES = { waiting: 'Waiting for the owner', approved: '', refused: 'Refused' };

export default async function PersonPage({ params }: PageProps<'/staff/[id]'>) {
  const ctx = await pageCtx('manageStaff'), id = Number((await params).id), p = Number.isInteger(id) && id > 0 && id < 2 ** 31 ? await findPerson(ctx.sql, id) : null;
  if (!p) notFound();
  const today = dayOf(ctx.now), month = monthOf(today), terms = await termsOf(ctx, p.id), now = terms.find((t) => t.from <= month), next = terms.filter((t) => t.from > month).reverse(), work = await workOf(ctx, p.id, month), advances = await advancesOf(ctx, p.id), left = await advanceLeft(ctx.sql, p.id, today), slips = await salariesOf(ctx, p.id), months = await payMonths(ctx.sql, ctx.now, p.startedOn);
  const setsPay = can(ctx.user.role, 'setPay'), isOwner = can(ctx.user.role, 'approve'), older = terms.filter((t) => t.from <= month).slice(1);
  return (
    <>
      <div className="head"><h1>{p.name}</h1><p className="quiet">{[p.job, p.phone, `works here since ${longDay(p.startedOn)}`].filter(Boolean).join(', ')}</p></div>
      {p.leftOn && <p className="notice">{p.leftOn < today ? 'Does not work here any more.' : 'Leaves soon.'} The last working day {p.leftOn < today ? 'was' : 'is'} {longDay(p.leftOn)}.</p>}
      <div className="grid">
        <section className="card">
          <h2>Pay</h2>
          {now ? <Facts wide items={[
            ['Pay', `${payText({ ...now, allowance: 0, dayAllowance: 0 })}`], ...(now.allowance ? [['Allowance', `${money(now.allowance)} a month`] as [string, string]] : []), ...(now.dayAllowance ? [['Refreshments', `${money(now.dayAllowance)} for each day at work`] as [string, string]] : []), ...(now.overtimeRate ? [['Overtime', `${money(now.overtimeRate)} an hour`] as [string, string]] : []),
            ['EPF and ETF', now.epf ? 'Yes' : 'No'], ['Since', monthName(now.from)],
          ]} /> : <p>{setsPay ? 'Set the pay, so that the salary can be worked out.' : 'The owner sets the pay. The salary can’t be worked out until then.'}</p>}
          {next.map((t) => <p key={t.id}>From {monthName(t.from)}: <b>{payText(t)}</b></p>)}
          {setsPay && <Fold title={now ? 'Change the pay' : 'Set the pay'} look={now ? 'link' : 'secondary'}><Form action={setPayAction} hidden={{ id: p.id }} submit="Save pay"><PayFields t={next.at(-1) ?? now} months={months} month={now && months.includes(month) ? month : months[0]} /></Form></Fold>}
          {older.length > 0 && <Fold title="Earlier pay" look="link"><Table head={['From', 'Pay', 'Set by']} rows={older.map((t) => ({ key: t.id, cells: [monthName(t.from), payText(t), t.setBy] }))} /></Fold>}
        </section>
        <section className="card">
          <h2>{monthName(month)}</h2>
          <p>{workText(work.work, p.atPumps)}</p>
          {(work.leave.used > 0 || !!work.leave.left) && <Facts wide items={[['Paid leave used this year', `${work.leave.used}`], ['Paid leave left', `${work.leave.left ?? 'Not set yet'}`]]} />}
          {work.marks.length > 0 && <Fold title="Show each day" look="link"><Table head={['Day', 'Shift', 'Attendance', 'Overtime']} numeric={[3]} rows={work.marks.map((m) => ({ key: m.id, cells: [<span key="d" style={{ whiteSpace: 'nowrap' }}>{shortDay(m.day)}</span>, markText(m), STATUS_NAMES[m.status], m.overtime || ''] }))} /></Fold>}
        </section>
      </div>

      <section className="card">
        <h2>Salary advances</h2>
        {left > 0 && <p><b>{money(left)}</b> is still to be taken off the next salary.</p>}
        {advances.length > 0 && <ul className="list">{advances.map((a) => (
          <li key={a.id}>
            <div className="line"><span><b>{longDay(a.givenOn)}</b>{a.note && `, ${a.note}`}<br /><span className="quiet">Entered by {a.enteredBy}</span></span><span>{STATES[a.status]}, {PAY_METHODS[a.method].toLowerCase()}</span><b>{money(a.rupees)}</b></div>
            {(managerCanUndo(a, ctx.now) || (a.status === 'approved' && isOwner)) && (a.status === 'waiting' || left >= a.rupees) && <Fold title="Take it out" look="link"><Form action={cancelAdvanceAction} hidden={{ id: a.id }} submit="Take it out" look="danger"><p>For an advance that was entered wrong, or was never given. It stays on record.</p><Field label="What went wrong" name="reason" /></Form></Fold>}
          </li>
        ))}</ul>}
        <Fold title="Enter an advance"><Form action={enterAdvanceAction} hidden={{ staffId: p.id }} submit="Save advance">
          <p>It is taken off the next salary.{!isOwner && ' If it is more than you can give alone, it goes to the owner first.'}</p>
          <div className="fields"><Field label="Amount, Rs" name="rupees" numeric /><Field label="Given on" name="givenOn" type="date" value={today} max={today} /><Field label="Given by" name="method" value="cash" options={PAID_OUT} /><Field label="Note" name="note" /></div>
        </Form></Fold>
      </section>

      <section className="card"><h2>Salaries</h2><SlipTable rows={slips} /></section>

      <section className="card">
        <h2>Details</h2>
        <Facts wide items={[['Works', p.atPumps ? 'In the shifts of the pumps' : 'By the day'], ['EPF number', p.epfNo ?? 'Not entered'], ['Signs in as', p.account ?? 'Does not sign in']]} />
        <div className="folds">
          <Fold title="Change the details" look="link"><Form action={changePersonAction} hidden={{ id: p.id }} submit="Save details"><PersonFields p={p} accounts={await freeAccounts(ctx.sql, p.id)} today={today} /></Form></Fold>
          {p.leftOn ? <Form action={lastDayAction} hidden={{ id: p.id, leftOn: '' }} submit="Works here again" look="link" className="" />
            : <Fold title="Leaves the station" look="link"><Form action={lastDayAction} hidden={{ id: p.id }} submit="Save"><p>The salary counts up to this day, and later shifts in the plan are taken out. The records stay.</p><Field label="Last working day" name="leftOn" type="date" value={today} /></Form></Fold>}
        </div>
      </section>
    </>
  );
}
