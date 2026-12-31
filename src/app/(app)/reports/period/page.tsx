import Link from 'next/link';
import { count, difference, litres, money, reading, round2 } from '@/domain/numbers';
import { loads } from '@/domain/report';
import { addMonths, longDay, monthEnd, monthName, plainDay, shortMonth } from '@/domain/time';
import { letterhead } from '@/server/accounts';
import { LONGEST, periodReport, type Forecast, type Line, type PeriodReport } from '@/server/period-report';
import { owes } from '@/ui/credit';
import { Field } from '@/ui/form';
import { Table, Warning } from '@/ui/parts';
import { PrintButton } from '@/ui/print-button';
import { less, ReportHead, row, share } from '@/ui/reports';
import { SalesChart } from '@/ui/sales-chart';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Report for a period' };

const WAYS = [{ key: 'sales', name: 'Sales in rupees' }, { key: 'cash', name: 'Cash' }, { key: 'card', name: 'Card' }, { key: 'credit', name: 'Credit' }] as const;
/** A minus for money that is short, for the narrow columns */
const out = (v: number | null) => (v == null ? '' : `${v > 0 ? '+' : ''}${litres(v)}`);
const names = (list: string[]) => list.map((m) => monthName(m)).join(' and ');

/** B2 to B10 */
export default async function PeriodPage({ searchParams }: PageProps<'/reports/period'>) {
  const ctx = await pageCtx('seeProfit'), query = await searchParams, r = await periodReport(ctx, query.from, query.to);
  if (!r) return <><ReportHead ctx={ctx} on="/reports/period" /><p className="card">This fills in once a day has been closed.</p></>;
  const top = await letterhead(ctx.sql), way = WAYS.find((w) => w.key === query.show), fuel = r.fuels.find((f) => String(f.id) === query.show);
  const of = (l: Line) => (way ? l[way.key] : fuel ? (l.litres[fuel.id] ?? 0) : round2(Object.values(l.litres).reduce((a, v) => a + v, 0)));
  const href = (from: string, to: string, show?: string | number) => `/reports/period?${new URLSearchParams({ from, to, ...(show ? { show: String(show) } : {}) })}`, show = way?.key ?? fuel?.id;
  const whole = (m: string) => ({ from: m < r.first ? r.first : m, to: monthEnd(m) > r.last ? r.last : monthEnd(m) }), moved = (['from', 'to'] as const).some((k) => query[k] && query[k] !== r[k]);
  const month = r.months.find((m) => whole(m).from === r.from && whole(m).to === r.to);
  return (
    <>
      <ReportHead ctx={ctx} on="/reports/period" />
      <nav className="choices noprint" aria-label="Month">{r.months.map((m) => <Link key={m} href={href(whole(m).from, whole(m).to, show)} aria-current={m === month || undefined}>{shortMonth(m.slice(0, 7))}</Link>)}</nav>
      <form className="inline noprint" key={`${r.from} ${r.to}`}><Field label="From" name="from" type="date" value={r.from} max={r.last} /><Field label="To" name="to" type="date" value={r.to} max={r.last} />{show && <input type="hidden" name="show" value={show} />}<button type="submit" className="button secondary">Show these days</button></form>
      {moved && <p className="warn noprint"><Warning /><span>This shows {longDay(r.from)} to {longDay(r.to)}. The closed days run from {longDay(r.first)} to {longDay(r.last)}, and one report covers up to {LONGEST} days.</span></p>}
      <section className="card noprint">
        <div className="line">
          <nav className="choices" aria-label="Litres">{[{ id: undefined, name: 'All fuels' }, ...r.fuels].map((f) => <Link key={f.id ?? 0} href={href(r.from, r.to, f.id)} scroll={false} aria-current={f.id === show || undefined}>{f.name}</Link>)}</nav>
          <nav className="choices" aria-label="Rupees">{WAYS.map((w) => <Link key={w.key} href={href(r.from, r.to, w.key)} scroll={false} aria-current={w.key === show || undefined}>{w.name}</Link>)}</nav>
        </div>
        <SalesChart key={show ?? 'all'} days={r.lines.map((l) => ({ day: l.key, sold: of(l) }))} what={way?.name ?? fuel?.name ?? 'All fuels'} inRupees={!!way} byMonth={r.byMonth} />
      </section>
      <article className="card bill">
        <div className="line"><div><h1>{top.name}</h1></div><div><h2>{month ? monthName(month) : 'Sales and profit'}</h2><p>{longDay(r.from)} to {longDay(r.to)}, {count(r.days, 'days')}</p></div></div>
        <ByFuel r={r} />
        <Paid r={r} />
        <Profits r={r} />
        <Owing r={r} />
        {r.forecast && <Ahead f={r.forecast} />}
        <Days r={r} />
      </article>
      <div className="buttons noprint"><PrintButton>Print or save as PDF</PrintButton></div>
    </>
  );
}

const ByFuel = ({ r }: { r: PeriodReport }) => {
  const known = r.profit.fuel != null;
  return (
    <>
      <h2>Sales by fuel</h2>
      <Table head={['Fuel', 'Litres', 'Loads', 'Sales', ...(known ? ['Cost of the fuel', 'Earned', 'A litre'] : [])]} numeric={[1, 2, 3, 4, 5, 6]} rows={[
        ...r.fuels.map((f) => ({ key: f.id, cells: [f.name, reading(f.litres), loads(f.litres, f.orderLitres), money(f.rupees), ...(known ? [money(f.cost!), money(round2(f.rupees - f.cost!)), f.litres ? money(round2((f.rupees - f.cost!) / f.litres)) : ''] : [])] })),
        ...(r.fuels.length > 1 ? [{ key: 'sum', total: true, cells: ['Together', '', '', money(r.total.sales), ...(known ? [money(r.profit.fuel!), money(r.profit.earned!), ''] : [])] }] : []),
      ]} />
    </>
  );
};

const Paid = ({ r }: { r: PeriodReport }) => {
  const t = r.total, all = round2(t.cash + t.card + t.credit + t.later), line = (key: string, name: string, v: number) => ({ key, cells: [name, money(v), share(v, all)] });
  return (
    <>
      <h2>How it was paid</h2>
      <Table head={['', 'Rupees', 'Share']} numeric={[1, 2]} rows={[line('cash', 'Cash', t.cash), line('card', 'Card payments', t.card), line('credit', 'Credit customers', t.credit), ...(t.later ? [line('later', 'Paid to the manager later the same day', t.later)] : [])]} />
      <p>Money short or over at the pumps: <b>{t.difference == null ? 'No money recorded' : difference(t.difference)}</b>. {r.without > 0 && `${count(r.without, 'days')} without any money on record ${r.without === 1 ? 'is' : 'are'} left out.`}</p>
      {r.fuels.some((f) => f.creditLitres > 0) && <p className="quiet">On credit: {r.fuels.filter((f) => f.creditLitres).map((f) => `${reading(f.creditLitres)} L of ${f.name}, ${money(f.creditRupees)}`).join('; ')}. Cash and card can’t be split by fuel, because an operator hands over the money of both fuels together.</p>}
    </>
  );
};

const Profits = ({ r }: { r: PeriodReport }) => {
  const p = r.profit;
  return (
    <>
      <h2>Profit</h2>
      {p.fuel == null && <p className="warn"><Warning /><span>The profit can’t be worked out yet, because no cost of the fuel is known. <Link href="/setup">Enter the cost of the starting fuel in Setup</Link></span></p>}
      <Table head={['', 'Rupees']} numeric={[1]} rows={[
        row('sales', 'Sales', money(r.total.sales)),
        ...(p.fuel != null ? [row('fuel', 'Cost of the fuel that was sold', less(p.fuel)), row('earned', 'Earned on fuel', money(p.earned!), true)] : []),
        ...(p.adjusted ? [row('adjusted', p.adjusted > 0 ? 'Fuel taken out by stock adjustments' : 'Fuel added by stock adjustments', less(p.adjusted))] : []),
        row('salaries', 'Salaries, with the station’s EPF and ETF', less(p.salaries)),
        ...p.costs.map((c) => row(`c ${c.name}`, c.name, less(c.rupees))),
        ...(p.cardCharges ? [row('cards', 'Kept by the banks from the card money', less(p.cardCharges))] : []),
        ...(p.short ? [row('short', p.short < 0 ? 'Money short at the pumps' : 'Money over at the pumps', money(p.short))] : []),
        ...(p.takenOff ? [row('off', 'Money short that comes off salaries', money(p.takenOff))] : []),
        ...(p.cashOut ? [row('cash', p.cashOut < 0 ? 'Cash that was missing at a count' : 'Extra cash found at a count', money(p.cashOut))] : []),
        ...(p.profit != null ? [row('profit', 'Profit', money(p.profit), true)] : []),
        ...p.apart.map((c) => row(`a ${c.name}`, `${c.name}, not a cost`, less(c.rupees))),
        ...(p.apart.length && p.left != null ? [row('left', 'Left after these', money(p.left), true)] : []),
      ]} />
      <p className="quiet">
        The cost of the fuel comes from the invoices, after the discount and with VAT. The oldest fuel in a tank counts as sold first. An expense counts on the day it was paid. Fuel losses are not in it, because they are not measured yet.
        {p.guessed.length > 0 && ` The starting fuel of ${p.guessed.join(' and ')} counts at the cost of the first delivery. You can enter its real cost in Setup.`}
        {p.notSent.length > 0 && ` The salaries of ${names(p.notSent)} are not final, so they are worked out from the attendance so far.`}
      </p>
    </>
  );
};

const Owing = ({ r }: { r: PeriodReport }) => {
  const list = [...r.owed].sort((a, b) => b.owed - a.owed);
  return (
    <>
      <h2>Owed by credit customers at the end of {plainDay(r.to)}</h2>
      <Table head={['Customer', 'Owes']} numeric={[1]} empty="Nobody owed anything." rows={!list.length ? [] : [...list.map((c) => ({ key: c.id, cells: [c.name, owes(c.owed)] })), { key: 'sum', total: true, cells: ['Together', owes(round2(list.reduce((a, c) => a + c.owed, 0)))] }]} />
    </>
  );
};

const Ahead = ({ f }: { f: Forecast }) => {
  const last = f.before && addMonths(f.month, -1);
  return (
    <>
      <h2>Expected for the whole of {monthName(f.month)}</h2>
      <Table head={['Fuel', 'So far, L', 'A usual day, L', 'Whole month, L', 'Loads', 'Sales', ...(last ? [`${shortMonth(last.slice(0, 7))}, loads`] : [])]} numeric={[1, 2, 3, 4, 5, 6]} rows={[
        ...f.fuels.map((x) => ({ key: x.id, cells: [x.name, litres(x.soFar), litres(x.perDay), litres(x.litres), loads(x.litres, x.orderLitres), money(Math.round(x.rupees)), ...(last ? [loads(x.before, x.orderLitres)] : [])] })),
        ...(f.fuels.length > 1 ? [{ key: 'sum', total: true, cells: ['Together', '', '', '', '', money(Math.round(f.rupees)), ...(last ? [''] : [])] }] : []),
      ]} />
      <p className="quiet">A guess: what is sold so far, and a usual day for {f.daysLeft === 1 ? 'the day that is' : `each of the ${f.daysLeft} days that are`} left. A usual day is the average of the last {count(f.days, 'days')}.{last && f.before! > last && ` The records of ${monthName(last)} start on ${plainDay(f.before!)}.`}</p>
    </>
  );
};

const Days = ({ r }: { r: PeriodReport }) => {
  const cells = (l: Line) => [...r.fuels.map((f) => litres(l.litres[f.id] ?? 0)), litres(l.sales), litres(l.cash), litres(l.card), litres(l.credit), ...(r.total.later ? [litres(l.later)] : []), out(l.difference)];
  const head = [r.byMonth ? 'Month' : 'Day', ...r.fuels.map((f) => `${f.name}, L`), 'Sales', 'Cash', 'Card', 'Credit', ...(r.total.later ? ['Paid later'] : []), 'Short or over'];
  return (
    <>
      <h2>{r.byMonth ? 'Month by month' : 'Day by day'}</h2>
      <Table head={head} numeric={head.map((_, i) => i).slice(1)} rows={[...r.lines.map((l) => ({ key: l.key, cells: [r.byMonth ? shortMonth(l.key.slice(0, 7)) : plainDay(l.key), ...cells(l)] })), ...(r.lines.length > 1 ? [{ key: 'sum', total: true, cells: ['Together', ...cells(r.total)] }] : [])]} />
      <p className="quiet">Rounded to whole litres and rupees.</p>
    </>
  );
};
