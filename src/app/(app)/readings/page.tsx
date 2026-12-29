import Link from 'next/link';
import { can } from '@/domain/roles';
import { litres } from '@/domain/numbers';
import { clock, dayOf, plainDay, shortDay, timeOf } from '@/domain/time';
import { openDeliveries } from '@/server/deliveries';
import { dayDips, nozzleStates } from '@/server/readings';
import { getSettings } from '@/server/settings';
import { listTanks, openDay, tankInUse } from '@/server/station';
import { Done, ToDo } from '@/ui/parts';
import { pageCtx } from '../../session';

export const metadata = { title: 'Closing readings' };

export default async function Readings() {
  const ctx = await pageCtx('enterReadings'), day = await openDay(ctx.sql);
  if (!day) return <><h1>Closing readings</h1><p className="card">The station has not started yet. The manager enters the starting figures first.</p></>;
  const states = await nozzleStates(ctx.sql, day), { closingTime } = await getSettings(ctx.sql), dips = await dayDips(ctx.sql, day.id);
  const tanks = (await listTanks(ctx.sql)).filter((t) => tankInUse(t, day.day)), deliveries = (await openDeliveries(ctx)).filter((d) => d.status !== 'cancelled');
  const today = dayOf(ctx.now), future = day.day > today, early = day.day === today && timeOf(ctx.now) < closingTime;
  const pumps = [...new Set(states.map((s) => s.nozzle.pumpId))].map((id) => {
    const mine = states.filter((s) => s.nozzle.pumpId === id);
    return { id, name: mine[0].nozzle.pump, fuels: mine.map((s) => s.nozzle.fuel).join(' and '), done: mine.every((s) => s.closing) };
  });
  const done = pumps.filter((p) => p.done).length, next = pumps.find((p) => !p.done);
  return (
    <>
      <div className="head">
        <h1>Closing readings</h1>
        <div className="line"><span className="quiet">{shortDay(day.day)}, {clock(closingTime)}</span><span className="strong">{done} of {pumps.length} pumps</span></div>
      </div>
      <div className="progress" aria-hidden="true"><div style={{ width: `${(done / Math.max(1, pumps.length)) * 100}%` }} /></div>
      {future ? <p className="card">The last day is closed. Closing readings for {shortDay(day.day)} open on that day.</p>
        : !next ? <p className="card strong">All readings are in. The manager can check them and close the day.</p>
        : <>
          {early && <p className="card">Read the meters at {clock(closingTime)}, with pumping stopped. A reading can’t be changed after you save it.</p>}
          {day.day < today && <p className="warn">These readings are for {shortDay(day.day)}, which is not closed yet.</p>}
          <Link className="button primary large" href={`/readings/pump/${next.id}`}>Enter {next.name}</Link>
        </>}

      <section className="card">
        <h2>Pump meters</h2>
        <div>{pumps.map((p) => p.done || future
          ? <div key={p.id} className="item">{p.done ? <Done /> : <ToDo />}<span className="grow"><span className="strong">{p.name}</span><span className="quiet">{p.fuels}</span></span>{p.done && <span className="quiet">Saved</span>}</div>
          : <Link key={p.id} className="item" href={`/readings/pump/${p.id}`}><ToDo /><span className="grow"><span className="strong">{p.name}</span><span className="quiet">{p.fuels}</span></span><span className="go">Enter</span></Link>)}</div>
      </section>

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
