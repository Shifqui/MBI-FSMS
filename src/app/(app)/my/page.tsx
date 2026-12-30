import { money } from '@/domain/numbers';
import { dayOf, monthName, shortDay } from '@/domain/time';
import { ownWork } from '@/server/roster';
import { advanceLeft, ownSalaries } from '@/server/salaries';
import { Facts } from '@/ui/parts';
import { SlipTable, workText } from '@/ui/staff';
import { pageCtx } from '../../session';

export const metadata = { title: 'My work' };

/** W13: a person’s own shifts, attendance and salaries, and nobody else’s */
export default async function MyWork() {
  const ctx = await pageCtx('seeOwnWork'), own = await ownWork(ctx), today = dayOf(ctx.now);
  if (!own) return <><h1>My work</h1><p className="card">Your account is not in the staff list yet. Ask the manager to add you.</p></>;
  const left = await advanceLeft(ctx.sql, own.person.id, today), days = [...Map.groupBy(own.shifts, (s) => s.day)];
  return (
    <>
      <div className="head"><h1>My work</h1><p className="quiet">{own.person.name}, {own.person.job.toLowerCase()}</p></div>
      <section className="card">
        <h2>My shifts</h2>
        {!days.length ? <p className="quiet">You are not in the plan for the next two weeks yet.</p> : <ul className="list">{days.map(([day, list]) => <li key={day}><b>{day === today ? 'Today' : shortDay(day)}</b>{list.map((s) => <span key={s.what}>{s.what}</span>)}</li>)}</ul>}
      </section>
      <section className="card">
        <h2>{monthName(`${today.slice(0, 7)}-01`)} so far</h2>
        <p>{workText(own.month, own.person.atPumps)}</p>
        <Facts wide items={[...(own.leave.used || own.leave.left ? [['Paid leave used this year', `${own.leave.used}`] as [string, string]] : []), ...(own.leave.left ? [['Paid leave left', `${own.leave.left}`] as [string, string]] : []), ...(left ? [['Advance to be taken off', money(left)] as [string, string]] : [])]} />
        <p className="quiet">If this is wrong, tell the manager before the month is over.</p>
      </section>
      <section className="card"><h2>My salaries</h2><SlipTable rows={await ownSalaries(ctx)} /></section>
    </>
  );
}
