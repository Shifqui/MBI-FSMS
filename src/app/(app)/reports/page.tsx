import Link from 'next/link';
import { howPaid } from '@/server/banks';
import { dailyReport } from '@/server/daily-report';
import { letterhead } from '@/server/accounts';
import { litres, money, reading, signedLitres } from '@/domain/numbers';
import { longDay, moment, plainDay, shortDay } from '@/domain/time';
import { Field } from '@/ui/form';
import { Out } from '@/ui/money';
import { Facts, Table } from '@/ui/parts';
import { PrintButton } from '@/ui/print-button';
import { ReportHead } from '@/ui/reports';
import { pageCtx } from '../../session';

export const metadata = { title: 'Daily report' };

/** B1 */
export default async function DailyReportPage({ searchParams }: PageProps<'/reports'>) {
  const ctx = await pageCtx('seeDailyReport'), wanted = (await searchParams).day, r = await dailyReport(ctx, wanted);
  if (!r) return <><ReportHead ctx={ctx} on="/reports" /><p className="card">This fills in once a day has been closed.</p></>;
  const top = await letterhead(ctx.sql), { money: m, spent } = r, checks = m.checks.filter((c) => c.handovers.length), adjusted = r.tanks.some((t) => t.adjusted);
  return (
    <>
      <ReportHead ctx={ctx} on="/reports" />
      <div className="line noprint">
        <form className="inline" key={r.day}><Field label="Day" name="day" type="date" value={r.day} max={r.last} /><button type="submit" className="button secondary">Show this day</button></form>
        <nav className="choices" aria-label="Day">{r.before && <Link href={`/reports?day=${r.before}`}>{shortDay(r.before)}</Link>}{r.after && <Link href={`/reports?day=${r.after}`}>{shortDay(r.after)}</Link>}</nav>
      </div>
      {typeof wanted === 'string' && wanted && wanted !== r.day && <p className="warn noprint">That day is not closed, so this is the last closed day.</p>}
      <article className="card bill">
        <div className="line"><div><h1>{top.name}</h1></div><div><h2>Daily report</h2><p>{longDay(r.day)}</p></div></div>

        <h2>Sales</h2>
        <Table head={['Fuel', 'Litres', 'Price', 'Sales']} numeric={[1, 2, 3]} rows={[
          ...m.fuels.map((f) => ({ key: f.fuelId, cells: [f.fuel, reading(f.litres), f.price == null ? '' : money(f.price), f.rupees == null ? '' : money(f.rupees)] })),
          { key: 'sum', total: true, cells: ['Together', '', '', m.sales == null ? '' : money(m.sales)] },
        ]} />

        <h2>How it was paid</h2>
        <Facts wide items={[['Cash', money(m.cash)], ['Card payments', money(m.card)], ['Fuel on credit', money(m.credit)], [<b key="d">Money short or over</b>, m.difference == null ? 'No money recorded' : <Out key="o" v={m.difference} />]]} />
        {checks.length > 0 && <Table head={['Shift', 'Operator', 'Short or over', 'Note']} roomy={[0, 3]} rows={checks.map((c) => ({ key: c.keys.join(), cells: [c.name, c.handovers.map((h) => h.operator).filter((x, i, all) => all.indexOf(x) === i).join(' and '), <Out key="o" v={c.difference} flagged={c.flagged} />, c.handovers.flatMap((h) => h.note ?? []).join(' ')] }))} />}

        <h2>Expenses</h2>
        <Table head={['Type', 'For', 'Paid by', 'Amount']} numeric={[3]} roomy={[1]} empty="Nothing was paid on this day." rows={!spent.rupees ? [] : [
          ...[...spent.list].reverse().map((e) => ({ key: e.id, cells: [e.type, [e.paidTo, e.billNo && `bill ${e.billNo}`, e.note].filter(Boolean).join(', '), howPaid(e), money(e.rupees)] })),
          ...(spent.cardCharges ? [{ key: 'cards', cells: ['Kept by the banks', 'From the card money', '', money(spent.cardCharges)] }] : []),
          { key: 'sum', total: true, cells: ['Together', '', '', money(spent.rupees)] },
        ]} />

        <h2>Fuel in the tanks</h2>
        <Table head={['Tank', 'At the start, L', 'Delivered, L', 'Sold, L', ...(adjusted ? ['Adjusted'] : []), 'Left, L', 'Full']} numeric={adjusted ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]} rows={r.tanks.map((t) => ({
          key: t.tankId, cells: [`${t.fuel}, ${t.tank}`, litres(t.opening), t.delivered ? litres(t.delivered) : '', litres(t.sold), ...(adjusted ? [t.adjusted ? signedLitres(t.adjusted) : ''] : []), <b key="l">{litres(t.book)}</b>, `${Math.round((t.book / t.capacity) * 100)}%`],
        }))} />
        {r.deliveries.length > 0 && <p>Delivered: {r.deliveries.map((d) => `${litres(d.litres)} L of ${d.fuel} into ${d.tank}, invoice ${d.invoiceNo}`).join('; ')}.</p>}
        <p className="quiet">The fuel left is an estimate from meters and deliveries. {plainDay(r.day)} was closed by {r.closedBy}, {moment(r.closedAt)}. Later corrections are in these figures.</p>
      </article>
      <div className="buttons noprint"><PrintButton>Print or save as PDF</PrintButton></div>
    </>
  );
}
