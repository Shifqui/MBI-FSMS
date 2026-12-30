import Link from 'next/link';
import { lasts } from '@/domain/lowstock';
import { difference, litres, money, round2, rupees } from '@/domain/numbers';
import { dayOf, longDay, moment, monthName, monthOf, plainDay } from '@/domain/time';
import { accounts } from '@/server/accounts';
import { cardsNow, cashNow, countsToSee } from '@/server/cash';
import { countDifferences, latestWater } from '@/server/checks';
import { openDeliveries } from '@/server/deliveries';
import { expenseMonth, expensesToSee } from '@/server/expenses';
import { listLenders, owedToLenders } from '@/server/loans';
import { openMoney, type Checked } from '@/server/money';
import { correctionsToSee } from '@/server/corrections';
import { latestCosts, moneyReport, sales, shortagesToSee, whose, type Period } from '@/server/reports';
import { getSettings } from '@/server/settings';
import { withoutPay } from '@/server/staff';
import { listFuels, openDay } from '@/server/station';
import { openAlerts, tankLevels } from '@/server/stock';
import { correctionsSeenAction, countsSeenAction, expensesSeenAction, shortagesSeenAction } from '../../actions';
import { Approvals } from '@/ui/approvals';
import { Over, owes } from '@/ui/credit';
import { Form } from '@/ui/form';
import { Out } from '@/ui/money';
import { Code, Facts, Fold, Gauge, Low, Table, Warning } from '@/ui/parts';
import { SalesChart } from '@/ui/sales-chart';
import { StaffApprovals } from '@/ui/staff';
import { alertLevel, planText, waterText } from '@/ui/tank-card';
import { pageCtx } from '../../session';

export const metadata = { title: 'Overview' };

/** Why the money is out, when the manager wrote it down */
const notes = (c: Checked) => c.handovers.flatMap((h) => (h.note ? [h.note.replace(/[.\s]*$/, '. ')] : [])).join('');

export default async function Overview({ searchParams }: PageProps<'/overview'>) {
  const ctx = await pageCtx('approve'), day = await openDay(ctx.sql);
  if (!day) return <><h1>Station overview</h1><section className="card row"><span>Enter the litres in each tank and the number on each meter to start.</span><Link className="button primary" href="/setup">Open Setup</Link></section></>;
  const query = await searchParams, period: Period = query.period === 'month' ? 'month' : 'week', fuels = (await listFuels(ctx.sql)).filter((f) => f.active), fuelId = fuels.find((f) => f.id === Number(query.fuel))?.id ?? null;
  const levels = await tankLevels(ctx), alerts = await openAlerts(ctx.sql), costs = await latestCosts(ctx), sold = await sales(ctx, period, fuelId), waiting = (await openDeliveries(ctx)).filter((d) => d.status === 'waiting');
  const { waterLimit } = await getSettings(ctx.sql), water = await latestWater(ctx.sql), wet = levels.flatMap((t) => { const text = waterText(water.find((x) => x.tankId === t.tank.id), waterLimit); return text ? [{ t, text }] : []; }), different = await countDifferences(ctx.sql);
  const low = levels.filter((t) => alertLevel(t, alerts)), odd = levels.filter((t) => t.odd), behind = day.day < dayOf(ctx.now), valued = levels.every((t) => costs.has(t.tank.id));
  const report = await moneyReport(ctx, period), last = report?.to, { moneyLimit: limit, shortFromSalary } = await getSettings(ctx.sql), soFar = await openMoney(ctx.sql, day, ctx.now);
  // Money short on closed days stays until the owner ticks it off (M7). The open day shows what is counted so far, and money that is over by a lot shows until the next close.
  const short = await shortagesToSee(ctx), alone = await correctionsToSee(ctx);
  const out = [...soFar.checks.filter((c) => (c.short || c.flagged) && c.handovers.length && c.handovers.every((h) => h.confirmedAt)).map((check) => ({ day: day.day, check })), ...(report?.flagged.filter((x) => x.day === last && !x.check.short) ?? [])];
  const credit = await accounts(ctx), owing = credit.filter((a) => a.owed !== 0).sort((a, b) => b.owed - a.owed), watch = credit.filter((a) => a.over || a.late), noLimit = credit.filter((a) => a.active && a.limit == null), noPay = await withoutPay(ctx.sql, ctx.now);
  const spent = await expensesToSee(ctx), month = await expenseMonth(ctx, monthOf(dayOf(ctx.now))), cash = await cashNow(ctx), cards = await cardsNow(ctx), counts = await countsToSee(ctx, cash), lenders = await listLenders(ctx), lateLoans = lenders.filter((l) => l.late);
  const unpriced = soFar.fuels.filter((f) => f.price == null).map((f) => f.fuel);
  const href = (p: Period, f: number | null) => `/overview?period=${p}${f ? `&fuel=${f}` : ''}`;
  return (
    <>
      <div className="head"><h1>Station overview</h1><p className="quiet">{longDay(dayOf(ctx.now))}</p></div>
      <Approvals ctx={ctx} />
      <StaffApprovals ctx={ctx} />
      <section className="card">
        <h2>Needs attention</h2>
        {!low.length && !odd.length && !waiting.length && !behind && !wet.length && !different && !out.length && !short && !alone.length && !unpriced.length && !watch.length && !noLimit.length && !noPay.length && !spent && !counts.length && !cash?.late && !cards?.late && !lateLoans.length && <p>Nothing right now.</p>}
        <ul className="list">
          {behind && <li><b>{plainDay(day.day)} is not closed yet</b><span>The figures below are only as fresh as the last readings.</span></li>}
          {low.map((t) => <li key={t.tank.id}><div className="title"><Low level={alertLevel(t, alerts)} /><h3>{t.tank.fuel}</h3></div><span>{litres(t.check.usable)} L of usable fuel left, {lasts(t.check.daysLeft)} of sales. {planText(t, alerts)} These are estimates, and the tank may hold less.</span></li>)}
          {odd.map((t) => <li key={`o${t.tank.id}`}><p className="warn"><Warning />The figures for {t.tank.fuel} can’t be right: about {litres(t.now)} L is {t.odd === 'over' ? 'more than the tank may hold' : 'below the dead stock'}.</p></li>)}
          {unpriced.length > 0 && <li><b>There is no price for {unpriced.join(' and ')}</b><span>Sales can’t be worked out in rupees without it. <Link href="/sales">Open Sales and cash</Link></span></li>}
          {out.map(({ day: d, check: c }) => <li key={`m${d}${c.keys.join()}`}><div className="title"><Out v={c.difference} flagged={c.flagged} /><h3>{c.handovers.map((h) => h.operator).filter((x, i, all) => all.indexOf(x) === i).join(' and ')}</h3></div><span>{plainDay(d)}, {c.name}. {notes(c)}<Link href="/sales">Open Sales and cash</Link></span></li>)}
          {short && <li>
            <div className="title"><Over>{money(round2(short.list.reduce((a, x) => a - x.check.difference!, 0)))} short</Over><h3>{short.list.length === 1 ? 'One shift' : `${short.list.length} shifts`}, up to {plainDay(short.upTo)}</h3></div>
            <span>{short.list.slice(0, 3).map(({ day: d, check: c }) => `${plainDay(d)}, ${whose(c).name}: ${money(-c.difference!)}. ${notes(c)}`).join('')}{short.list.length > 3 && `And ${short.list.length - 3} more.`}</span>
            <div className="folds">
              {short.list.length > 3 && <Fold title="Show all" look="link"><Table head={['Day', 'Operator', 'Shift', 'Short']} numeric={[3]} rows={short.list.map(({ day: d, check: c }) => ({ key: `${d} ${c.keys.join()}`, cells: [plainDay(d), whose(c).name, c.name, <Out key="o" v={c.difference} flagged={c.flagged} />] }))} /></Fold>}
              <Link href="/sales/operators">Money short, by operator</Link><Form action={shortagesSeenAction} hidden={{ upTo: short.upTo }} submit="I have seen this" look="secondary" className="" />
            </div>
          </li>}
          {alone.length > 0 && <li>
            <h3>{alone.length === 1 ? 'The manager corrected a closed day' : `The manager made ${alone.length} corrections on closed days`}</h3>
            {alone.map((c) => <span key={c.id}>{c.summary.replace(/[.\s]*$/, '.')} {c.reason.replace(/[.\s]*$/, '.')} <span className="quiet">{c.by}, {moment(c.at)}</span></span>)}
            <Form action={correctionsSeenAction} hidden={{ upTo: alone[0].id }} submit="I have seen this" look="secondary" className="" />
          </li>}
          {spent && <li>
            <h3>{spent.days.length === 1 ? `Expenses of ${plainDay(spent.days[0].day)}` : `Expenses of ${spent.days.length} days`}</h3>
            {spent.days.slice(0, 3).map((d) => <span key={d.day}><b>{plainDay(d.day)}</b>, {d.reasons.join('. ')}. <span className="quiet">{d.list.map((e) => `${e.type}${e.paidTo ? `, ${e.paidTo}` : ''}: ${money(e.rupees)}`).join('. ')}</span></span>)}
            {spent.days.length > 3 && <span>And {spent.days.length - 3} more days.</span>}
            <div className="folds"><Link href="/expenses">Open Expenses</Link><Form action={expensesSeenAction} hidden={{ upTo: spent.upTo }} submit="I have seen this" look="secondary" className="" /></div>
          </li>}
          {counts.length > 0 && <li>
            <h3>The cash in hand was not right when it was counted</h3>
            {counts.slice(0, 5).map((c) => <span key={c.id}><Out v={c.difference} flagged={Math.abs(c.difference!) > limit} /> at the end of {plainDay(c.day)}. {c.note && `${c.note.replace(/[.\s]*$/, '.')} `}<span className="quiet">Counted by {c.enteredBy}</span></span>)}
            {counts.length > 5 && <span>And {counts.length - 5} more.</span>}
            <div className="folds"><Link href="/bank">Open Cash and bank</Link><Form action={countsSeenAction} hidden={{ upTo: Math.max(...counts.map((c) => c.id)) }} submit="I have seen this" look="secondary" className="" /></div>
          </li>}
          {cash?.late && <li><b>{money(cash.late.rupees)} in cash is not at the bank yet</b><span>It is at the station since {plainDay(cash.late.from)} or before. <Link href="/bank">Open Cash and bank</Link></span></li>}
          {!!cards?.late && <li><b>{money(cards.late)} of card money is late</b><span>It should be at the bank by now. <Link href="/bank">Open Cash and bank</Link></span></li>}
          {lateLoans.map((l) => <li key={`l${l.id}`}><div className="title"><Over>Late</Over><h3>{money(l.late)} to {l.name}</h3></div><span>This loan was to be paid back by {plainDay(l.nextDue!)}. <Link href={`/bank/loans/${l.id}`}>Open the loan</Link></span></li>)}
          {watch.map((a) => <li key={`k${a.id}`}><div className="title">{a.over && <Over>Over the limit</Over>}{a.late > 0 && <Over>Late bill</Over>}<h3>{a.name}</h3></div><span>Owes {money(a.owed)}{a.limit != null && `, and the limit is ${money(a.limit)}`}. {a.late > 0 && `${money(a.late)} was to be paid by ${plainDay(a.bills.find((b) => b.late)!.dueOn)}. `}<Link href={`/credit/${a.id}`}>Open the customer</Link></span></li>)}
          {noLimit.length > 0 && <li><b>{noLimit.length === 1 ? 'A credit customer has' : `${noLimit.length} credit customers have`} no limit yet: {noLimit.map((a) => a.name).join(', ')}</b><span>Operators have to ask the manager first until you set it. <Link href={noLimit.length === 1 ? `/credit/${noLimit[0].id}` : '/credit'}>Set the limit</Link></span></li>}
          {noPay.length > 0 && <li><b>The pay is not set yet for {noPay.map((p) => p.name).join(', ')}</b><span>Salaries can’t be worked out without it. <Link href={noPay.length === 1 ? `/staff/${noPay[0].id}` : '/staff'}>Set the pay</Link></span></li>}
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

      <h2>Sales in rupees, all fuels</h2>
      {!report ? <p className="card">This fills in once a day has been closed with its prices and its money.</p> : <div className="grid">
        <section className="card">
          <div><p className="quiet">Sales, {plainDay(report.from)} to {plainDay(report.to)}</p><p className="hero">{money(Math.round(report.sales))}</p></div>
          <Facts wide items={[...report.fuels.map((f) => [f.fuel, money(f.rupees!)] as [string, string]), ['Cash', money(report.cash)], ['Card payments', money(report.card)], ...(report.credit ? [['Fuel on credit', money(report.credit)] as [string, string]] : []), [<b key="d">Money short or over</b>, report.difference == null ? 'Not checked' : difference(report.difference)]]} />
          {report.without > 0 && report.difference != null && <p className="quiet">{report.without === 1 ? 'One day has' : `${report.without} days have`} no money on record and {report.without === 1 ? 'is' : 'are'} left out of the last line.</p>}
          <Link className="button secondary" href="/reports/period">Open the report with the profit</Link>
        </section>
        <section className="card">
          <h3>Money short and over, by operator</h3>
          <Table head={['Operator', 'Shifts', 'Short', 'Over']} numeric={[1, 2, 3]} empty="No money has been counted on these days." rows={report.operators.map((o) => ({ key: o.id, cells: [o.name, o.shifts, o.short ? money(o.short) : '0', o.over ? money(o.over) : '0'] }))} />
          <p className="quiet">One shift is marked when it is out by more than {money(limit)}. {shortFromSalary ? 'When it is short by more than that, all of it comes off the salary.' : 'This only shows the differences. Nothing is taken from anyone’s salary.'} <Link href="/sales/operators">Compare the months</Link></p>
        </section>
      </div>}

      <h2>Money at the station</h2>
      <div className="grid">
        <section className="card">
          <div><p className="quiet">Cash in hand</p><p className="hero">{cash ? money(cash.inHand) : 'Not counted yet'}</p></div>
          <Facts wide items={[...(cards ? [['Card money on its way', money(Math.max(0, cards.waiting))] as [string, string]] : []), ...(lenders.length ? [['Owed to lenders', money(owedToLenders(lenders))] as [string, string]] : [])]} />
          <Link className="button secondary" href="/bank">Open Cash and bank</Link>
        </section>
        <section className="card">
          <div><p className="quiet">Expenses in {monthName(month.month)}</p><p className="hero">{money(month.rupees)}</p></div>
          <Facts wide items={[...month.types.slice(0, 4).map((t) => [t.name, money(t.rupees)] as [string, string]), ...(month.types.length > 4 ? [['Other types', money(round2(month.types.slice(4).reduce((a, t) => a + t.rupees, 0)))] as [string, string]] : []), ...(month.cardCharges ? [['Kept by the banks from the card money', money(month.cardCharges)] as [string, string]] : [])]} />
          <Link className="button secondary" href="/expenses">Open Expenses</Link>
        </section>
      </div>

      {credit.length > 0 && <>
        <h2>Credit customers</h2>
        <section className="card">
          <div><p className="quiet">Owed to the station now</p><p className="hero">{money(Math.round(credit.reduce((a, x) => a + Math.max(0, x.owed), 0)))}</p></div>
          <Table head={['Customer', 'Owes', 'Late']} numeric={[1, 2]} empty="Nobody owes anything." rows={owing.slice(0, 5).map((a) => ({ key: a.id, cells: [<Link key="n" href={`/credit/${a.id}`}>{a.name}</Link>, owes(a.owed), a.late ? money(a.late) : ''] }))} />
          {owing.length > 5 && <p className="quiet">And {owing.length - 5} more, {money(round2(owing.slice(5).reduce((a, x) => a + x.owed, 0)))} together.</p>}
          <Link className="button secondary" href="/credit">Open Credit customers</Link>
        </section>
      </>}
    </>
  );
}
