import Link from 'next/link';
import { can } from '@/domain/roles';
import { STATUS_NAMES, type Status } from '@/domain/pay';
import { money } from '@/domain/numbers';
import { addDays, clock, dayOf, isDay, longDay, monthName, monthOf, ordinal, plainDay, shortDay } from '@/domain/time';
import { attendanceOn, timesOn, unmarkedDays, weekPlan, type Turn } from '@/server/roster';
import { advanceRooms, dueMonth } from '@/server/salaries';
import { getSettings } from '@/server/settings';
import { freeAccounts, lastSentMonth, listStaff, payText, termsIn, worksOn } from '@/server/staff';
import { Field, Form } from '@/ui/form';
import { Fold, Table } from '@/ui/parts';
import { PAID_OUT, PersonFields, StaffApprovals } from '@/ui/staff';
import { addAttendanceAction, addPersonAction, enterAdvanceAction, saveAttendanceAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Staff' };

const options = (...list: Status[]) => list.map((value) => ({ value, text: STATUS_NAMES[value] }));
/** W4: what fits the person. Someone who was not in the plan covers for someone who is absent, or has swapped with them. */
const optionsFor = (t: Turn) => (t.planned ? options('present', 'absent', 'swapped', ...(t.leave ? ['leave' as const] : []))
  : [...options('cover', 'present'), ...(t.status && !['cover', 'present'].includes(t.status) ? options(t.status) : []), { value: 'none', text: t.status ? 'Take out' : 'Leave out' }]);

export default async function Staff({ searchParams }: PageProps<'/staff'>) {
  const ctx = await pageCtx('manageStaff'), { sql, now } = ctx, today = dayOf(now), asked = (await searchParams).day, day = isDay(asked) && asked <= today ? asked : today;
  const people = await listStaff(sql), turns = await attendanceOn(ctx, day), unmarked = await unmarkedDays(sql, today), sent = await lastSentMonth(sql), locked = !!sent && monthOf(day) <= sent, plan = await weekPlan(ctx, today), next = await weekPlan(ctx, addDays(today, 7)), terms = await termsIn(sql, monthOf(today)), due = await dueMonth(ctx), rooms = await advanceRooms(ctx, today), { advanceLimit } = await getSettings(sql), isOwner = can(ctx.user.role, 'approve'), overtime = [...terms.values()].some((t) => t.overtimeRate);
  const nameOf = new Map(people.map((p) => [p.id, p.name])), begun = turns.filter((t) => t.begun), later = turns.filter((t) => !t.begun), fields = <PersonFields accounts={await freeAccounts(sql)} today={today} />;
  if (!people.length) return (
    <>
      <div className="head"><h1>Staff</h1></div>
      <section className="card"><h2>Add the first person</h2><p>Add everyone who works at the station, also those who don’t sign in. Then you can plan their shifts, mark who came, and work out the salaries.</p><Form action={addPersonAction} submit="Add person">{fields}</Form></section>
    </>
  );
  return (
    <>
      <div className="head"><h1>Staff</h1></div>
      <StaffApprovals ctx={ctx} />
      <section className="card">
        <div className="title"><h2>Attendance, {shortDay(day)}</h2></div>
        <nav className="choices" aria-label="Day"><Link href={`/staff?day=${addDays(day, -1)}`}>Day before</Link>{day < today && <Link href={`/staff?day=${addDays(day, 1)}`}>Day after</Link>}{day < today && <Link href="/staff">Today</Link>}</nav>
        {unmarked.length > 0 && <p>Not marked yet: {unmarked.slice(0, 10).map((d, i) => <span key={d}>{i > 0 && ', '}<Link href={`/staff?day=${d}`}>{plainDay(d)}</Link></span>)}{unmarked.length > 10 && ` and ${unmarked.length - 10} more days`}</p>}
        {!turns.length && <p className="quiet">Nobody is planned for this day.</p>}
        {locked ? <><p className="quiet">The salaries of this month are already sent, so this can’t change any more.</p>
          <Table head={['Name', 'Shift', '', 'Overtime, hours']} numeric={[3]} rows={turns.filter((t) => t.status).map((t) => ({ key: t.key, cells: [t.name, t.what, STATUS_NAMES[t.status!], t.overtime || ''] }))} /></>
          : begun.length > 0 && <Form key={`${day}${JSON.stringify(begun.map((t) => [t.key, t.status, t.overtime]))}`} action={saveAttendanceAction} hidden={{ day }} submit="Save attendance">
            <ul className="list">{begun.map((t) => (
              <li key={t.key}>
                <div className="turn">
                  <span><b>{t.name}</b> {!t.status && <span className="tag">Not saved yet</span>}<br /><span className="quiet">{t.what}</span></span>
                  <Field label="Attendance" name={`status-${t.key}`} value={t.status ?? t.suggest ?? undefined} empty="Choose" options={optionsFor(t)} />
                  {t.overtimePaid && <Field label="Overtime, hours" name={`overtime-${t.key}`} numeric value={t.overtime || undefined} />}
                </div>
                {t.hint && !t.status && <span className="strong">{t.hint}</span>}
              </li>
            ))}</ul>
          </Form>}
        {later.length > 0 && <p className="quiet">Later today: {later.map((t) => `${t.name} from ${clock(t.starts!)}`).join(', ')}.</p>}
        {!locked && <Fold title="Add someone who was not in the plan" look="link"><Form action={addAttendanceAction} hidden={{ day }} submit="Add"><p>When two people swapped, choose “{STATUS_NAMES.present}” here, and “{STATUS_NAMES.swapped}” for the other one. Then nobody’s pay changes.</p><div className="fields">
          <Field label="Name" name="staffId" empty="Choose a person" options={people.filter((p) => p.startedOn <= day && (!p.leftOn || p.leftOn >= day)).map((p) => ({ value: p.id, text: p.name }))} />
          <Field label="Shift" name="time" empty="Choose a shift" options={(await timesOn(sql, day)).map((t) => ({ value: t.value, text: t.text }))} />
          <Field label="Attendance" name="status" empty="Choose" options={options('cover', 'present', 'absent')} />{overtime && <Field label="Overtime, hours" name="overtime" numeric />}
        </div></Form></Fold>}
      </section>

      <section className="card">
        <h2>Shifts this week</h2>
        <Table head={['Shift', ...plan.days.map((d) => shortDay(d))]} rows={[
          ...plan.shifts.map((r) => ({ key: r.key, cells: [<span key="s"><b>{r.pump}</b><br /><span className="quiet" style={{ whiteSpace: 'nowrap' }}>{r.hours}</span></span>, ...r.cells.map((c) => (!c ? '' : c.staffId ? nameOf.get(c.staffId) : <span key={c.day} className="quiet">Nobody</span>))] })),
          ...plan.others.map((r) => ({ key: `p${r.person.id}`, cells: [<span key="n"><b>{r.person.name}</b><br /><span className="quiet">{r.person.job}</span></span>, ...r.cells.map((c) => (c?.on ? 'Works' : ''))] })),
        ]} />
        {plan.empty > 0 && <p className="quiet">{plan.empty === 1 ? 'One shift' : `${plan.empty} shifts`} from today to Sunday {plan.empty === 1 ? 'has' : 'have'} nobody yet.</p>}
        <div className="buttons"><Link className="button primary" href={`/staff/plan?week=${plan.monday}`}>Plan this week</Link><Link className="button secondary" href={`/staff/plan?week=${next.monday}`}>Plan next week{next.empty > 0 && `, ${next.empty} empty`}</Link></div>
      </section>

      <section className="card">
        <h2>Salary advances in {monthName(monthOf(today))}</h2>
        <p>{advanceLimit.days > 0 && `Up to the ${ordinal(advanceLimit.days)}, one person can take up to ${money(advanceLimit.rupees)}. ${advanceLimit.days < 31 ? 'After that, they can take what is left of their salary. ' : ''}`}The owner approves anything above that. Advances come off the next salary.</p>
        <Table head={['Name', 'Taken so far', isOwner ? 'The manager can still give' : 'You can still give']} numeric={[1, 2]} empty="The owner has not set anyone’s pay yet." rows={rooms.map((r) => ({ key: r.staffId, cells: [<Link key="n" href={`/staff/${r.staffId}`}>{r.name}</Link>, r.taken ? money(r.taken) : '0', money(r.alone)] }))} />
        <Fold title="Enter an advance"><Form key={rooms.map((r) => r.taken).join()} action={enterAdvanceAction} submit="Save advance"><div className="fields">
          <Field label="Name" name="staffId" empty="Choose a person" options={people.filter((p) => worksOn(p, today)).map((p) => ({ value: p.id, text: p.name }))} />
          <Field label="Amount, Rs" name="rupees" numeric /><Field label="Given on" name="givenOn" type="date" value={today} max={today} /><Field label="Given by" name="method" value="cash" options={PAID_OUT} /><Field label="Note" name="note" />
        </div></Form></Fold>
      </section>

      <section className="card row">
        <span><b>Salaries</b><br /><span className="quiet">{due ? `The salaries of ${monthName(due)} are not sent yet.` : `${sent ? `${monthName(sent)} is done. ` : ''}This month’s salaries are made when it is over.`}</span></span>
        <Link className="button secondary" href={`/staff/salaries${due ? `?month=${due}` : ''}`}>Open the salaries</Link>
      </section>

      <section className="card">
        <h2>People</h2>
        <Table head={['Name', 'Job', 'Works', 'Pay']} rows={people.map((p) => ({
          key: p.id, cells: [<Link key="n" href={`/staff/${p.id}`}><b>{p.name}</b></Link>, p.job, p.leftOn ? `Until ${longDay(p.leftOn)}` : p.atPumps ? 'In the shifts of the pumps' : 'By the day', terms.has(p.id) ? payText(terms.get(p.id)!) : 'Not set yet'],
        }))} />
        <Fold title="Add a person"><Form action={addPersonAction} submit="Add person">{fields}</Form></Fold>
      </section>
    </>
  );
}
