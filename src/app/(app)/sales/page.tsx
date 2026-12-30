import Link from 'next/link';
import { money, reading } from '@/domain/numbers';
import { addDays, dayOf, longDay, plainDay, shortDay } from '@/domain/time';
import { customerChoices } from '@/server/accounts';
import { closedMoney, listPrices, openMoney, type DayMoney } from '@/server/money';
import { getSettings } from '@/server/settings';
import { closedDays, listFuels, openDay } from '@/server/station';
import { Approvals } from '@/ui/approvals';
import { Field, Form } from '@/ui/form';
import { CountCard, CountedList, Out } from '@/ui/money';
import { Facts, Fold, Table, Warning } from '@/ui/parts';
import { cancelPriceAction, setPriceAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Sales and cash' };

const RECENT_DAYS = 7;
const namesOf = (m: DayMoney) => new Map(m.missing.map((x) => [x.key, x.name]));

export default async function Sales() {
  const ctx = await pageCtx('seeMoney'), { sql, now } = ctx, day = await openDay(sql), today = dayOf(now), isOwner = ctx.user.role === 'owner', { moneyLimit } = await getSettings(sql);
  const m = day && (await openMoney(sql, day, now)), recent = (await closedMoney(ctx, await closedDays(sql, RECENT_DAYS))).filter((d) => d.fuels.length), withMoney = recent.filter((d) => d.checks.some((c) => c.handovers.length));
  const customers = (await customerChoices(ctx)).map(({ id, name }) => ({ id, name }));
  const fuels = (await listFuels(sql)).filter((f) => f.active), prices = await listPrices(sql), on = day?.day ?? today, names = m ? namesOf(m) : new Map<string, string>();
  const waiting = m?.checks.filter((c) => c.handovers.some((h) => !h.confirmedAt)) ?? [], counted = m?.checks.filter((c) => c.handovers.length && c.handovers.every((h) => h.confirmedAt)) ?? [];
  const ofFuel = (id: number) => { const mine = prices.filter((p) => p.fuelId === id); return { now: mine.find((p) => p.from <= on), next: mine.filter((p) => p.from > on).reverse(), old: mine.filter((p) => p.from <= on).slice(1) }; };
  const unpriced = fuels.filter((f) => !ofFuel(f.id).now), older = fuels.flatMap((f) => ofFuel(f.id).old).sort((a, b) => b.from.localeCompare(a.from));
  return (
    <>
      <div className="head"><h1>Sales and cash</h1>{day && <p className="quiet">{shortDay(day.day)}, not closed yet</p>}</div>
      <Approvals ctx={ctx} />
      {unpriced.length > 0 && <p className="warn"><Warning />There is no price yet for {unpriced.map((f) => f.name).join(' and ')}. Enter it below, so that sales can be worked out in rupees.</p>}

      {waiting.length > 0 && <><h2>Money to count</h2><div className="grid">{waiting.map((c) => <CountCard key={c.keys.join()} check={c} names={names} limit={moneyLimit} customers={customers} />)}</div></>}

      {m && <section className="card">
        <h2>{plainDay(m.day.day)} so far</h2>
        {m.ready.length > 0 && <div className="form" style={{ gap: 8 }}>
          <p><b>Money not in yet:</b> {m.ready.map((r) => r.name).join('; ')}</p>
          <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/readings/money">Enter the money</Link>
        </div>}
        {!m.fuels.length ? <p className="quiet">Sales show up here once the meters are read at the end of a shift.</p> : <>
          <Facts wide items={[
            ...m.fuels.map((f) => [`${f.fuel}, ${reading(f.litres)} L${f.price == null ? '' : ` at ${money(f.price)}`}`, f.rupees == null ? 'No price' : money(f.rupees)] as [string, string]),
            ...(m.sales == null ? [] : [[<b key="s">Sales, from the pump meters</b>, money(m.sales)] as [React.ReactNode, string]]),
            ['Cash handed over', money(m.cash)], ['Card payments', money(m.card)], ...(m.credit ? [['Fuel on credit', money(m.credit)] as [string, string]] : []),
          ]} />
          {m.after !== 0 && <p className="quiet">{money(m.after)} of the sales came after the last reading of a shift, so no operator’s money is checked against it yet.</p>}
        </>}
      </section>}

      {counted.length > 0 && <section className="card"><h2>Counted</h2><CountedList checks={counted} names={names} closed={false} customers={customers} /></section>}

      <section className="card">
        <h2>Fuel prices</h2>
        <p>A new price counts from the start of the day you choose, so you can enter it the evening before.</p>
        <ul className="list">{fuels.map((f) => {
          const p = ofFuel(f.id);
          return (
            <li key={f.id}>
              <div className="line"><b>{f.name}</b><span>{p.now ? <><b>{money(p.now.rupees)}</b> a litre <span className="quiet">since {longDay(p.now.from)}</span></> : 'No price yet'}</span></div>
              {p.next.map((x) => <div key={x.id} className="line"><span>From {longDay(x.from)}: <b>{money(x.rupees)}</b> <span className="quiet">entered by {x.setBy}</span></span>{x.from > today && <Form action={cancelPriceAction} hidden={{ id: x.id }} submit="Take it out" look="link" className="" />}</div>)}
            </li>
          );
        })}</ul>
        <Fold title="Enter a new price"><Form action={setPriceAction} submit="Save price"><div className="fields">
          <Field label="Fuel" name="fuelId" empty="Choose a fuel" options={fuels.map((f) => ({ value: f.id, text: f.name }))} />
          <Field label="Price of one litre, Rs" name="rupees" numeric />
          <Field label="From the start of" name="from" type="date" value={unpriced.length ? on : addDays(today, 1)} />
        </div>{isOwner && <p className="quiet">A date on a closed day works out the sales of that day and later days again.</p>}</Form></Fold>
        {older.length > 0 && <Fold title="Older prices" look="link"><Table head={['Fuel', 'From', 'Price', 'Entered by']} numeric={[2]} rows={older.map((p) => ({ key: p.id, cells: [p.fuel, longDay(p.from), money(p.rupees), p.setBy] }))} /></Fold>}
      </section>

      <section className="card">
        <h2>Closed days</h2>
        <p>A mistake in the money or a credit slip of a closed day is corrected here, shift by shift. {isOwner ? 'You see what the manager corrects on your Overview.' : 'The owner sees each correction.'}</p>
        <Table head={['Day', 'Difference', 'Sales', 'Cash', 'Card', 'On credit']} numeric={[2, 3, 4, 5]} empty="No day has been closed with its money yet." rows={recent.map((d) => ({
          key: d.day.id, cells: [<span key="d" style={{ whiteSpace: 'nowrap' }}>{plainDay(d.day.day)}</span>, d.difference == null ? 'No money recorded' : <Out key="o" v={d.difference} flagged={d.checks.some((c) => c.flagged)} />, d.sales == null ? '' : money(d.sales), money(d.cash), money(d.card), money(d.credit)],
        }))} />
        {withMoney.length > 0 && <div className="folds"><span>Shift by shift:</span>{withMoney.map((d) => (
          <Fold key={d.day.id} title={plainDay(d.day.day)} look="link"><CountedList checks={d.checks.filter((c) => c.handovers.length)} names={namesOf(d)} closed customers={customers} />{d.after !== 0 && <p className="quiet">{money(d.after)} was sold after the last reading of a shift, so it belongs to no operator.</p>}</Fold>
        ))}</div>}
        <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/sales/operators">Money short, by operator</Link>
      </section>
    </>
  );
}
