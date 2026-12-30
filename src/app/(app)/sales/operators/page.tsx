import Link from 'next/link';
import { money } from '@/domain/numbers';
import { shortMonth, plainDay } from '@/domain/time';
import { operatorMonths, whose } from '@/server/reports';
import { Out } from '@/ui/money';
import { Table } from '@/ui/parts';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Money short, by operator' };

/** M7 and M10 */
export default async function Operators({ searchParams }: PageProps<'/sales/operators'>) {
  const ctx = await pageCtx('seeMoney'), r = await operatorMonths(ctx, (await searchParams).month);
  const rupees = (v: number) => (v ? money(v) : '0');
  return (
    <>
      <div className="head"><h1>Money short, by operator</h1></div>
      {!r ? <p className="card">This fills in once a day has been closed with its money.</p> : <>
        <nav className="choices" aria-label="Month">{r.months.map((m) => <Link key={m} href={`/sales/operators?month=${m}`} scroll={false} aria-current={m === r.month || undefined}>{shortMonth(m)}</Link>)}</nav>
        <section className="card">
          <h2>{shortMonth(r.month)}</h2>
          <Table head={['Operator', 'Shifts', 'Times short', 'Short', 'Over']} numeric={[1, 2, 3, 4]} empty="No money was counted in this month." rows={r.operators.map((o) => ({ key: o.id, cells: [o.name, o.shifts, o.times, rupees(o.short), rupees(o.over)] }))} />
          <p className="quiet">Only closed days count. Less than one rupee is left out, because cash comes in whole rupees.</p>
        </section>
        <section className="card">
          <h2>Short in each month</h2>
          <Table head={['Operator', ...r.months.map(shortMonth)]} numeric={r.months.map((_, i) => i + 1)} empty="Nothing yet." rows={r.table.map((o) => ({ key: o.id, cells: [o.name, ...o.short.map(rupees)] }))} />
        </section>
        <section className="card">
          <h2>Every shift that was short in {shortMonth(r.month)}</h2>
          <Table head={['Day', 'Operator', 'Short', 'Shift', 'Note']} numeric={[2]} roomy={[3, 4]} empty="No shift was short." rows={r.shortages.map(({ day, check: c }) => ({
            key: `${day} ${c.keys.join()}`, cells: [<span key="d" style={{ whiteSpace: 'nowrap' }}>{plainDay(day)}</span>, whose(c).id ? whose(c).name : c.handovers.map((h) => h.operator).join(' and '), <Out key="o" v={c.difference} flagged={c.flagged} />, c.name, c.handovers.flatMap((h) => h.note ?? []).join(' ')],
          }))} />
        </section>
      </>}
      <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/sales">Back to Sales and cash</Link>
    </>
  );
}
