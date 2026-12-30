import Link from 'next/link';
import { addDays, dayOf, isDay, mondayOf, plainDay, shortDay } from '@/domain/time';
import { REPEAT_WEEKS, weekPlan } from '@/server/roster';
import { worksOn } from '@/server/staff';
import { Choice, Field, Form } from '@/ui/form';
import { Fold } from '@/ui/parts';
import { copyWeekAction, repeatWeekAction, savePlanAction } from '../../../actions';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Plan the shifts' };

/** W3 */
export default async function Plan({ searchParams }: PageProps<'/staff/plan'>) {
  const ctx = await pageCtx('manageStaff'), today = dayOf(ctx.now), asked = (await searchParams).week, plan = await weekPlan(ctx, isDay(asked) ? asked : today), { days, open } = plan;
  const week = (monday: string) => `/staff/plan?week=${monday}`, some = open.some(Boolean), full = plan.shifts.every((r) => r.cells.every((c) => !c || c.staffId));
  return (
    <>
      <div className="head"><h1>Plan the shifts</h1><p className="quiet">{plainDay(days[0])} to {plainDay(days[6])}</p></div>
      <nav className="choices" aria-label="Week"><Link href={week(addDays(days[0], -7))}>Week before</Link>{days[0] !== mondayOf(today) && <Link href={week(mondayOf(today))}>This week</Link>}<Link href={week(addDays(days[0], 7))}>Week after</Link></nav>
      <section className="card">
        {!plan.people.length ? <p>Nobody on the staff list works here in this week. <Link href="/staff">Open Staff</Link></p> : <>
          {!some ? <p className="quiet">The salaries of these days are already sent, so the plan can’t change any more.</p> : <p>Choose who works each shift. One person can take two pumps at the same time, and that counts as one shift.</p>}
          {some && !full && <Form action={copyWeekAction} hidden={{ monday: plan.monday }} submit="Fill the empty shifts from the week before" look="secondary" className="" />}
          <Form key={JSON.stringify([plan.shifts, plan.others.map((o) => o.cells)])} action={savePlanAction} hidden={{ monday: plan.monday }} submit="Save the plan">
            <div className="scroll plan"><table>
              <thead><tr><th scope="col">Shift</th>{days.map((d) => <th key={d} scope="col" className={d === today ? 'today' : undefined}>{shortDay(d)}</th>)}</tr></thead>
              <tbody>
                {plan.shifts.map((r) => <tr key={r.key}><td><b>{r.pump}</b><br /><span className="quiet" style={{ whiteSpace: 'nowrap' }}>{r.hours}</span></td>{r.cells.map((c, i) => <td key={days[i]}>{!c ? '' : !open[i] ? plan.people.find((p) => p.id === c.staffId)?.name : (
                  <Choice label={`${r.pump}, ${r.hours}, ${shortDay(c.day)}`} name={c.field} value={c.staffId ?? undefined} empty="Nobody" options={plan.people.filter((p) => worksOn(p, c.day)).map((p) => ({ value: p.id, text: p.name }))} />
                )}</td>)}</tr>)}
                {plan.others.map((r) => <tr key={`p${r.person.id}`}><td><b>{r.person.name}</b><br /><span className="quiet">{r.person.job}</span></td>{r.cells.map((c, i) => <td key={days[i]}>{!c ? '' : !open[i] ? (c.on ? 'Works' : '') : (
                  <label><input type="checkbox" name={c.field} defaultChecked={c.on} aria-label={`${r.person.name} works on ${shortDay(c.day)}`} /></label>
                )}</td>)}</tr>)}
              </tbody>
            </table></div>
          </Form>
          <Fold title="Use this plan for the next weeks too" look="link"><Form action={repeatWeekAction} hidden={{ monday: plan.monday }} submit="Fill the next weeks"><p>Save this week first. Shifts that already have someone stay as they are, and you can still change any day later.</p><Field label="For how long" name="weeks" value={4} options={REPEAT_WEEKS.map((n) => ({ value: n, text: n === 1 ? 'The next week' : `The next ${n} weeks` }))} /></Form></Fold>
        </>}
      </section>
      <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/staff">Back to Staff</Link>
    </>
  );
}
