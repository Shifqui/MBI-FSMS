import Link from 'next/link';
import { can } from '@/domain/roles';
import { exactLitres, litres, money } from '@/domain/numbers';
import { clock, dayOf, plainDay, shortDay, timeOf } from '@/domain/time';
import { customerChoices } from '@/server/accounts';
import { startTurns } from '@/server/checks';
import { openDeliveries } from '@/server/deliveries';
import { ownHandovers, shiftsToHandOver } from '@/server/handovers';
import { dayDips } from '@/server/readings';
import { getSettings } from '@/server/settings';
import { ownSlips } from '@/server/slips';
import { hours } from '@/server/shifts';
import { entryDay, turnsOf, type Turn } from '@/server/shift-readings';
import { listTanks, needOpenDay, tankInUse } from '@/server/station';
import { Done, ToDo } from '@/ui/parts';
import { pageCtx } from '../../session';

export const metadata = { title: 'Meter readings' };

export default async function Readings() {
  const ctx = await pageCtx('enterReadings'), entry = await entryDay(ctx.sql, ctx.now);
  if (!entry) return <><h1>Meter readings</h1><p className="card">The station has not started yet. The manager enters the starting figures first.</p></>;
  const { day, states } = entry, { closingTime } = await getSettings(ctx.sql), dips = await dayDips(ctx.sql, (await needOpenDay(ctx.sql)).id), turns = turnsOf(day, states, ctx.now, closingTime), starts = await startTurns(ctx.sql, day, turns, ctx.now);
  const tanks = (await listTanks(ctx.sql)).filter((t) => tankInUse(t, day.day)), deliveries = (await openDeliveries(ctx)).filter((d) => d.status !== 'cancelled');
  const today = dayOf(ctx.now), settled = turns.filter((t) => t.status === 'read' || t.status === 'marked').length, next = turns.find((t) => t.status === 'open' && t.due), first = starts.find((s) => s.due);
  const toHandOver = await shiftsToHandOver(ctx), handed = await ownHandovers(ctx), mine = toHandOver.some((d) => d.shifts.some((s) => s.mine));
  const onCredit = (await customerChoices(ctx)).length > 0, slips = await ownSlips(ctx);
  const href = (t: Turn) => (t.shift ? `/readings/shift/${t.shift.id}` : `/readings/pump/${t.pumpId}`), when = (t: Turn) => (t.shift ? hours(t.shift) : `Read at ${clock(closingTime)}`);
  return (
    <>
      <div className="head">
        <h1>Meter readings</h1>
        <div className="line"><span className="quiet">{shortDay(day.day)}</span><span className="strong">{settled} of {turns.length} done</span></div>
      </div>
      <div className="progress" aria-hidden="true"><div style={{ width: `${(settled / Math.max(1, turns.length)) * 100}%` }} /></div>
      {day.day > today ? <p className="card">Today is closed. The next readings are for {shortDay(day.day)}.</p>
        : settled === turns.length ? <p className="card strong">All readings are in. The manager can check them and close the day.</p>
        : <>
          {day.day < today && <p className="warn">These readings are for {shortDay(day.day)}, which is not closed yet.</p>}
          {next ? <Link className="button primary large" href={href(next)}>Enter {next.pump}{next.shift && `, shift to ${clock(next.shift.ends)}`}</Link>
            : first && <Link className="button primary large" href={`/readings/start/${first.turn.shift!.id}`}>Check {first.turn.pump} before the {clock(first.turn.shift!.starts)} shift</Link>}
        </>}
      {mine && <Link className={next ? 'button secondary large' : 'button primary large'} href="/readings/money">Hand over the money</Link>}

      <section className="card">
        <h2>When a shift ends</h2>
        <p>Stop pumping and read every meter of the pump. A reading can’t be changed after you save it.</p>
        <div>{turns.map((t) => {
          const about = <span className="grow"><span className="strong">{t.pump}, {t.fuels}</span><span className="quiet">{when(t)}</span></span>;
          return t.status === 'open' && day.day <= today
            ? <Link key={`${t.pumpId}-${t.shift?.id}`} className="item" href={href(t)}><ToDo />{about}<span className="go">Enter</span></Link>
            : <div key={`${t.pumpId}-${t.shift?.id}`} className="item">{t.status === 'read' || t.status === 'marked' ? <Done /> : <ToDo />}{about}<span className="quiet">{t.status === 'read' ? `Saved ${clock(timeOf(t.read!.at))}` : t.status === 'marked' ? 'No readings' : t.status === 'missed' ? 'Missing. Tell the manager' : ''}</span></div>;
        })}</div>
      </section>

      {onCredit && <section className="card">
        <h2>Fuel on credit</h2>
        <p>See who can have fuel on credit, and enter each slip before you hand over the money.</p>
        {slips.length > 0 && <div>{slips.map((s) => <div key={s.id} className="item"><Done /><span className="grow"><span className="strong">{s.customer}</span><span className="quiet">Slip {s.slipNo}, {exactLitres(s.litres)} of {s.fuel}</span></span></div>)}</div>}
        <Link className="button secondary" href="/readings/credit">Enter a credit slip</Link>
      </section>}

      {(toHandOver.length > 0 || handed.length > 0) && <section className="card">
        <h2>Money of the shift</h2>
        <p>After the meters are read, count the cash, add up the card slips and hand both to the manager.</p>
        <div>
          {toHandOver.flatMap((d) => d.shifts.map((s) => <Link key={`${d.day.id}-${s.key}`} className="item" href="/readings/money"><ToDo /><span className="grow"><span className="strong">{s.name}</span>{d.day.day !== day.day && <span className="quiet">{shortDay(d.day.day)}</span>}</span><span className="go">Hand over</span></Link>))}
          {handed.map((h) => <div key={h.id} className="item"><Done /><span className="grow"><span className="strong">{h.name}</span><span className="quiet">{money(h.cash)} cash, {money(h.card)} card</span></span><span className="quiet">{h.counted ? 'Counted' : 'Handed over'}</span></div>)}
        </div>
      </section>}

      {starts.length > 0 && <section className="card">
        <h2>Before a shift starts</h2>
        <p>Read the meters of your pump before pumping, and enter them here. The manager is told if a meter has moved since its last reading.</p>
        <div>{starts.map(({ turn: t, checked, open }) => {
          const about = <span className="grow"><span className="strong">{t.pump}</span><span className="quiet">{hours(t.shift!)}</span></span>;
          return open ? <Link key={t.shift!.id} className="item" href={`/readings/start/${t.shift!.id}`}><ToDo />{about}<span className="go">Check</span></Link>
            : <div key={t.shift!.id} className="item">{checked ? <Done /> : <ToDo />}{about}<span className="quiet">{checked ? `Checked ${clock(timeOf(checked.at))}` : t.status === 'marked' ? 'No readings' : t.due ? 'Not checked' : ''}</span></div>;
        })}</div>
      </section>}

      <section className="card">
        <h2>Deliveries</h2>
        {deliveries.length > 0 && <div>{deliveries.map((d) => (
          <div key={d.id} className="item">{d.status === 'confirmed' ? <Done /> : <ToDo />}<span className="grow"><span className="strong">{d.fuel}, {litres(d.litres)} L</span><span className="quiet">{plainDay(dayOf(d.arrivedAt))}, {clock(timeOf(d.arrivedAt))}. {d.status === 'confirmed' ? 'Confirmed by the manager' : 'Waiting for the manager'}</span></span></div>
        ))}</div>}
        <Link className="button secondary" href={can(ctx.user.role, 'confirmDelivery') ? '/deliveries' : '/readings/delivery'}>Enter a delivery</Link>
      </section>

      <section className="card">
        <h2>Tank dips</h2>
        <p className="quiet">You can leave these out until the tanks have correct dip charts.</p>
        <div>{tanks.map((t) => {
          const dip = dips.find((d) => d.tankId === t.id);
          return <Link key={t.id} className="item" href={`/readings/tank/${t.id}`}>{dip ? <Done /> : <ToDo />}<span className="grow"><span className="strong">{t.name}</span><span className="quiet">{t.fuel}{dip && `, ${dip.depth} on the dipstick`}</span></span><span className="go">{dip ? 'Dip again' : 'Enter'}</span></Link>;
        })}</div>
      </section>
    </>
  );
}
