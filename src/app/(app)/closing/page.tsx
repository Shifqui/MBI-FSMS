import Link from 'next/link';
import { exactLitres, litres, reading, signedLitres } from '@/domain/numbers';
import { runMeter } from '@/domain/meters';
import { clock, dayOf, moment, plainDay, shortDay, timeOf } from '@/domain/time';
import { closingBlockers, dailyResults } from '@/server/closing';
import { dayDips, METER_EVENTS, nozzleStates, type NozzleState } from '@/server/readings';
import { getSettings } from '@/server/settings';
import { closedDays, openDay } from '@/server/station';
import { currentStock } from '@/server/stock';
import { Approvals } from '@/ui/approvals';
import { Field, Form } from '@/ui/form';
import { Code, Facts, Fold, Table } from '@/ui/parts';
import { askCorrectionAction, cancelMeterEventAction, closeDayAction, correctReadingAction, meterEventAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Closing' };

/** How many closed days are offered for a meter correction (C11). A mistake usually shows at the next morning's check. */
const CORRECTION_DAYS = 7;

function ClosedReadings({ states, isOwner }: { states: NozzleState[]; isOwner: boolean }) {
  return (
    <ul className="list">{states.filter((s) => s.closing).map((s) => (
      <li key={s.nozzle.id}><div className="line"><span><b>{s.nozzle.label}</b><br /><span className="quiet">{s.nozzle.fuel}</span></span><b>{reading(s.closing!.reading!)}</b></div>
        <Fold title={isOwner ? 'Correct' : 'Ask for a correction'} look="link"><Form action={askCorrectionAction} hidden={{ id: s.closing!.id, kind: 'closing_reading' }} submit={isOwner ? 'Save correction' : 'Send to the owner'}><div className="fields"><Field label="Reading on the meter" name="value" numeric /><Field label="What went wrong" name="reason" /></div></Form></Fold>
      </li>
    ))}</ul>
  );
}

export default async function Closing() {
  const ctx = await pageCtx('closeDay'), day = await openDay(ctx.sql);
  if (!day) return <><h1>Closing</h1><p className="card">Enter the starting figures on the Setup page first.</p></>;
  const settings = await getSettings(ctx.sql), states = await nozzleStates(ctx.sql, day), blockers = await closingBlockers(ctx, day), stock = await currentStock(ctx.sql), dips = await dayDips(ctx.sql, day.id);
  const today = dayOf(ctx.now), closed = await closedDays(ctx.sql, CORRECTION_DAYS), missing = states.some((s) => !s.closing), isOwner = ctx.user.role === 'owner';
  const early = day.day === today && timeOf(ctx.now) < settings.closingTime, results = closed.length ? await dailyResults(ctx, 14) : [];
  const correctable: { day: string; states: NozzleState[] }[] = [];
  if (settings.closedMeterCorrections) for (const d of closed) correctable.push({ day: d.day, states: await nozzleStates(ctx.sql, d) });
  return (
    <>
      <h1>Close {shortDay(day.day)}</h1>
      <Approvals ctx={ctx} />
      <section className="card">
        {blockers.length ? <>
          <h2>Not ready to close</h2>
          <ul>{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          {missing && day.day <= today && <Link className="button secondary" href="/readings">Enter closing readings</Link>}
        </> : <>
          <h2>{plainDay(day.day)} is ready to close</h2>
          <p>Check the meter readings first. {settings.closedMeterCorrections ? 'After the day is closed, only the owner can approve a correction.' : 'They can’t be corrected after the day is closed.'}</p>
          {early && <p className="warn">It is {clock(timeOf(ctx.now))}. The day normally closes at {clock(settings.closingTime)}, and anything sold after this close counts for the next day.</p>}
          <Form action={closeDayAction} hidden={{ id: day.id }} submit={`Close ${plainDay(day.day)}`} />
        </>}
      </section>

      <div className="grid">{stock.map((s) => {
        const b = s.days[0], dip = dips.find((d) => d.tankId === s.tank.id);
        return (
          <section key={s.tank.id} className="card">
            <div className="title"><Code>{s.tank.code}</Code><h2>{s.tank.fuel}, {s.tank.name}</h2></div>
            <Facts wide items={[
              ['Opening stock, from the last close', exactLitres(b.opening)], ['Plus deliveries, from invoices', exactLitres(b.delivered)], [b.complete ? 'Minus sold, from pump meters' : 'Minus sold, from readings so far', exactLitres(b.sold)],
              ...(b.adjusted ? [['Stock adjustments', signedLitres(b.adjusted)] as [string, string]] : []),
              [<b key="b">Book stock: what the tank should hold</b>, exactLitres(b.book)], ['Dip', dip ? `${dip.depth} on the dipstick` : 'Not entered'], ['Loss or gain', 'Not measured'],
            ]} />
          </section>
        );
      })}</div>

      <section className="card">
        <h2>Meter readings, {plainDay(day.day)}</h2>
        <ul className="list">{states.map((s) => (
          <li key={s.nozzle.id}>
            <div className="line"><span><b>{s.nozzle.label}</b><br /><span className="quiet">{s.nozzle.fuel}</span></span><span className="quiet">Last close {reading(s.opening)}</span><b>{s.closing ? reading(s.closing.reading!) : 'Not in yet'}</b><span>{s.closing ? `${exactLitres(runMeter(s.opening, s.entries).sold)} sold` : ''}</span></div>
            {s.entries.map((e) => {
              const fixable = e.kind === 'closing' || e.kind === 'delivery';
              return (
                <div key={e.id} className="folds">
                  {e.kind !== 'closing' && <span>{e.kind === 'delivery' ? `At the delivery, ${moment(e.readAt)}: ${reading(e.reading!)}` : e.kind === 'test' ? `Meter test: ${litres(e.testLitres!)} L poured back` : `${METER_EVENTS[e.kind as keyof typeof METER_EVENTS]}: stopped at ${reading(e.reading!)}, starts from ${reading(e.newReading!)}`}{e.note && `. ${e.note}`}</span>}
                  {e.changeReason && <span className="quiet">Corrected: {e.changeReason}</span>}
                  <Fold title={fixable ? 'Correct a typing mistake' : 'Take it out'} look="link">
                    {fixable
                      ? <Form action={correctReadingAction} hidden={{ id: e.id }} submit="Save correction"><p>The reading entered was {reading(e.reading!)}, by {e.enteredBy}. It stays on record.</p><div className="fields"><Field label="Reading on the meter" name="value" numeric /><Field label="What went wrong" name="reason" /></div></Form>
                      : <Form action={cancelMeterEventAction} hidden={{ id: e.id }} submit="Take it out" look="danger"><Field label="What went wrong" name="reason" /></Form>}
                  </Fold>
                </div>
              );
            })}
          </li>
        ))}</ul>
        <div className="folds">
          <Fold title="Record a meter test">
            <p>Fuel that was pumped for a test and poured back into the tank does not count as sold.</p>
            <Form action={meterEventAction} hidden={{ kind: 'test' }} submit="Save test litres"><div className="fields"><Field label="Nozzle" name="nozzleId" empty="Choose a nozzle" options={states.map((s) => ({ value: s.nozzle.id, text: `${s.nozzle.label}, ${s.nozzle.fuel}` }))} /><Field label="Litres poured back" name="testLitres" numeric /><Field label="Note" name="note" /></div></Form>
          </Fold>
          <Fold title="Record a replaced or reset meter">
            <Form action={meterEventAction} submit="Save"><div className="fields">
              <Field label="What happened" name="kind" options={(['replaced', 'reset', 'rolled_over'] as const).map((k) => ({ value: k, text: METER_EVENTS[k] }))} />
              <Field label="Nozzle" name="nozzleId" empty="Choose a nozzle" options={states.map((s) => ({ value: s.nozzle.id, text: `${s.nozzle.label}, ${s.nozzle.fuel}` }))} />
              <Field label="Last number it showed" name="oldReading" numeric /><Field label="Number it starts from now" name="newReading" numeric /><Field label="Note" name="note" />
            </div></Form>
          </Fold>
        </div>
      </section>

      {correctable.length > 0 && <section className="card">
        <h2>Closed readings, {plainDay(correctable[0].day)}</h2>
        <p className="quiet">{isOwner ? 'A correction here changes the stock of that day and every day after it.' : 'Found a typing mistake? Ask here, and the owner approves it.'} The old reading stays on record.</p>
        <ClosedReadings states={correctable[0].states} isOwner={isOwner} />
        {correctable.length > 1 && <div className="folds">{correctable.slice(1).map((d) => (
          <Fold key={d.day} title={plainDay(d.day)} look="link"><ClosedReadings states={d.states} isOwner={isOwner} /></Fold>
        ))}</div>}
      </section>}

      <section className="card">
        <h2>Daily results</h2>
        <Table head={['Day', 'Fuel', 'Opening, L', 'Delivered, L', 'Sold, L', 'Adjusted, L', 'Book stock, L', 'Loss']} numeric={[2, 3, 4, 5, 6]} empty="No day has been closed yet." rows={results.map((r) => ({
          key: `${r.dayId}-${r.tankId}`, cells: [plainDay(r.day), r.fuel, reading(r.opening), reading(r.delivered), reading(r.sold), r.adjusted ? signedLitres(r.adjusted).replace(' L', '') : '0', <b key="b">{reading(r.book)}{r.corrected && <span className="quiet"> corrected</span>}</b>, 'Not measured'],
        }))} />
      </section>
    </>
  );
}
