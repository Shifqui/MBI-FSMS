import Link from 'next/link';
import { lasts } from '@/domain/lowstock';
import { litres, rupees } from '@/domain/numbers';
import { dayOf, longDay, plainDay } from '@/domain/time';
import { countDifferences, latestWater } from '@/server/checks';
import { openDeliveries } from '@/server/deliveries';
import { latestCosts, sales, type Period } from '@/server/reports';
import { getSettings } from '@/server/settings';
import { listFuels, openDay } from '@/server/station';
import { openAlerts, tankLevels } from '@/server/stock';
import { Approvals } from '@/ui/approvals';
import { Code, Facts, Gauge, Low, Table, Warning } from '@/ui/parts';
import { SalesChart } from '@/ui/sales-chart';
import { alertLevel, planText, waterText } from '@/ui/tank-card';
import { pageCtx } from '../../session';

export const metadata = { title: 'Overview' };

export default async function Overview({ searchParams }: PageProps<'/overview'>) {
  const ctx = await pageCtx('approve'), day = await openDay(ctx.sql);
  if (!day) return <><h1>Station overview</h1><section className="card row"><span>Enter the litres in each tank and the number on each meter to start.</span><Link className="button primary" href="/setup">Open Setup</Link></section></>;
  const query = await searchParams, period: Period = query.period === 'month' ? 'month' : 'week', fuels = (await listFuels(ctx.sql)).filter((f) => f.active), fuelId = fuels.find((f) => f.id === Number(query.fuel))?.id ?? null;
  const levels = await tankLevels(ctx), alerts = await openAlerts(ctx.sql), costs = await latestCosts(ctx), sold = await sales(ctx, period, fuelId), waiting = (await openDeliveries(ctx)).filter((d) => d.status === 'waiting');
  const { waterLimit } = await getSettings(ctx.sql), water = await latestWater(ctx.sql), wet = levels.flatMap((t) => { const text = waterText(water.find((x) => x.tankId === t.tank.id), waterLimit); return text ? [{ t, text }] : []; }), different = await countDifferences(ctx.sql);
  const low = levels.filter((t) => alertLevel(t, alerts)), odd = levels.filter((t) => t.odd), behind = day.day < dayOf(ctx.now), valued = levels.every((t) => costs.has(t.tank.id));
  const href = (p: Period, f: number | null) => `/overview?period=${p}${f ? `&fuel=${f}` : ''}`;
  return (
    <>
      <div className="head"><h1>Station overview</h1><p className="quiet">{longDay(dayOf(ctx.now))}</p></div>
      <Approvals ctx={ctx} />
      <section className="card">
        <h2>Needs attention</h2>
        {!low.length && !odd.length && !waiting.length && !behind && !wet.length && !different && <p>Nothing right now.</p>}
        <ul className="list">
          {behind && <li><b>{plainDay(day.day)} is not closed yet</b><span>The figures below are only as fresh as the last readings.</span></li>}
          {low.map((t) => <li key={t.tank.id}><div className="title"><Low level={alertLevel(t, alerts)} /><h3>{t.tank.fuel}</h3></div><span>{litres(t.check.usable)} L of usable fuel left, {lasts(t.check.daysLeft)} of sales. {planText(t, alerts)} These are estimates, and the tank may hold less.</span></li>)}
          {odd.map((t) => <li key={`o${t.tank.id}`}><p className="warn"><Warning />The figures for {t.tank.fuel} can’t be right: about {litres(t.now)} L is {t.odd === 'over' ? 'more than the tank may hold' : 'below the dead stock'}.</p></li>)}
          {different > 0 && <li><b>{different === 1 ? 'A meter' : `${different} meters`} did not show the last reading when a shift started</b><span>The manager corrects a typing mistake or writes down the cause. <Link href="/closing">Open Closing</Link></span></li>}
          {wet.map(({ t, text }) => <li key={`w${t.tank.id}`}><p className="warn"><Warning />{t.tank.name}, {t.tank.fuel}: {text}</p></li>)}
          {waiting.map((d) => <li key={`d${d.id}`}><b>Delivery of {d.fuel} is waiting</b><span>{litres(d.litres)} L will count in stock when it is confirmed. <Link href="/deliveries">Open Deliveries</Link></span></li>)}
        </ul>
      </section>

      <div className="grid">
        <section className="card">
          <h2>Stock now</h2>
          <p><b>{litres(levels.reduce((a, t) => a + t.now, 0))} L</b>{valued && <>, worth {rupees(Math.round(levels.reduce((a, t) => a + Math.max(0, t.now) * costs.get(t.tank.id)!, 0)))} at the latest cost</>}<br /><span className="quiet">An estimate, from meters and deliveries</span></p>
          {levels.map((t) => (
            <div key={t.tank.id} className="form" style={{ gap: 6 }}>
              <div className="title"><Code>{t.tank.code}</Code><h3>{t.tank.fuel}</h3><Low level={alertLevel(t, alerts)} /><b>{litres(t.now)} L</b></div>
              <Gauge small pct={t.fullPct} lowPct={(t.check.lowBelow / t.tank.capacity) * 100} low={!!alertLevel(t, alerts)} label={`${t.tank.fuel}: ${Math.round(t.fullPct)}% full`} />
              <span className="quiet">{Math.round(t.fullPct)}% of {litres(t.tank.capacity)} L. Will last {lasts(t.check.daysLeft)}</span>
            </div>
          ))}
        </section>
        <section className="card">
          <h2>Losses</h2>
          <p className="hero">Not measured</p>
          <p>The system knows how much fuel should be in each tank, but not whether any is missing. Loss checks start once both tanks have correct dip charts.</p>
        </section>
      </div>

      <div className="head"><h2>Sales in litres</h2>
        <div className="line">
          <nav className="choices" aria-label="Period">{([['week', 'Last 7 days'], ['month', 'This month']] as const).map(([p, name]) => <Link key={p} href={href(p, fuelId)} scroll={false} aria-current={p === period || undefined}>{name}</Link>)}</nav>
          <nav className="choices" aria-label="Fuel">{[{ id: null, name: 'All fuels' }, ...fuels].map((f) => <Link key={f.id ?? 0} href={href(period, f.id)} scroll={false} aria-current={f.id === fuelId || undefined}>{f.name}</Link>)}</nav>
        </div>
      </div>
      {!sold || !sold.days.length ? <p className="card">This fills in once a day has been closed.</p> : <div className="split">
        <section className="card">
          <div><p className="quiet">Sold, {plainDay(sold.from)} to {plainDay(sold.to)}</p><p className="hero">{litres(sold.sold)} L</p></div>
          <Facts wide items={[['Delivered', `${litres(sold.delivered)} L`], ['Lost', 'Not measured']]} />
          <Table head={['Fuel', 'Sold, L', 'Delivered, L']} numeric={[1, 2]} rows={sold.fuels.map((f) => ({ key: f.id, cells: [f.name, litres(f.sold), litres(f.delivered)] }))} />
        </section>
        <section className="card"><SalesChart days={sold.days} /></section>
      </div>}
    </>
  );
}
