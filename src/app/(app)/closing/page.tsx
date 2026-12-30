import Link from 'next/link';
import { exactLitres, litres, reading, signedLitres } from '@/domain/numbers';
import { runMeter } from '@/domain/meters';
import { clock, dayOf, moment, plainDay, shortDay, timeOf } from '@/domain/time';
import { latestWater } from '@/server/checks';
import { closingBlockers, dailyResults } from '@/server/closing';
import { moneyBlockers } from '@/server/money';
import { dayDips, METER_EVENTS, nozzleStates, type EntryRow, type NozzleState } from '@/server/readings';
import { getSettings } from '@/server/settings';
import { unpaidSameDay } from '@/server/slips';
import { NO_READINGS, shiftSales, turnsOf, type ShiftSales } from '@/server/shift-readings';
import { hours, type DayShift } from '@/server/shifts';
import { closedDays, listFuels, openDay, type Fuel } from '@/server/station';
import { currentStock } from '@/server/stock';
import { Approvals } from '@/ui/approvals';
import { Differences } from '@/ui/differences';
import { waterText } from '@/ui/tank-card';
import { Field, Form } from '@/ui/form';
import { Code, Facts, Fold, Table, Warning } from '@/ui/parts';
import { askCorrectionAction, cancelMeterEventAction, cancelShiftAction, closeDayAction, correctReadingAction, markShiftAction, meterEventAction, saveWaterAction, unmarkShiftAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Closing' };

/** How many closed days are offered for a meter correction (C11) and shown shift by shift. A mistake usually shows at the next morning's check. */
const RECENT_DAYS = 7;

const shiftOf = (e: EntryRow, shifts: DayShift[]) => { const s = shifts.find((x) => x.id === e.pumpShiftId); return s ? hours(s) : ''; };

function ClosedReadings({ states, isOwner }: { states: NozzleState[]; isOwner: boolean }) {
  return (
    <ul className="list">{states.map((s) => ({ s, read: s.entries.filter((e) => e.kind === 'closing' || e.kind === 'shift') })).filter((x) => x.read.length).map(({ s, read }) => (
      <li key={s.nozzle.id}><span><b>{s.nozzle.label}</b>, {s.nozzle.fuel}</span>
        {read.map((e) => (
          <div key={e.id} className="folds"><span>{e.kind === 'shift' ? shiftOf(e, s.shifts) : 'At the close'}: <b>{reading(e.reading!)}</b></span>
            <Fold title={isOwner ? 'Correct' : 'Ask for a correction'} look="link"><Form action={askCorrectionAction} hidden={{ id: e.id, kind: 'closing_reading' }} submit={isOwner ? 'Save correction' : 'Send to the owner'}><div className="fields"><Field label="Reading on the meter" name="value" numeric /><Field label="What went wrong" name="reason" /></div></Form></Fold>
          </div>
        ))}
      </li>
    ))}</ul>
  );
}

function ShiftTable({ sales, fuels }: { sales: ShiftSales[]; fuels: Fuel[] }) {
  const status = (s: ShiftSales) => (s.fuels ? s.turn?.read?.by ?? '' : s.turn?.shift?.mark ? NO_READINGS[s.turn.shift.mark.why] : s.turn?.status === 'missed' ? 'Missing' : 'Not in yet');
  return (
    <Table head={['Shift', 'Read by', ...fuels.map((f) => `${f.name}, L`)]} numeric={fuels.map((_, i) => i + 2)} rows={sales.map((s, i) => ({
      key: i, cells: [<span key="s" style={{ whiteSpace: 'nowrap' }}><b>{s.pump}</b><br />{s.name}{s.joined && <span className="quiet"><br />and the shift before</span>}</span>, status(s), ...fuels.map((f) => (s.fuels && f.id in s.fuels ? reading(s.fuels[f.id]) : ''))],
    }))} />
  );
}

export default async function Closing() {
  const ctx = await pageCtx('closeDay'), day = await openDay(ctx.sql);
  if (!day) return <><h1>Closing</h1><p className="card">Enter the starting figures on the Setup page first.</p></>;
  const settings = await getSettings(ctx.sql), states = await nozzleStates(ctx.sql, day), blockers = await closingBlockers(ctx, day), unpaid = (await unpaidSameDay(ctx.sql)).some((s) => s.dayId === day.id), moneyLeft = blockers.length > 0 && (await moneyBlockers(ctx, day)).length > Number(unpaid), stock = await currentStock(ctx.sql), dips = await dayDips(ctx.sql, day.id);
  const today = dayOf(ctx.now), closed = await closedDays(ctx.sql, RECENT_DAYS), turns = turnsOf(day, states, ctx.now, settings.closingTime), missing = turns.some((t) => t.status === 'open'), isOwner = ctx.user.role === 'owner';
  const early = day.day === today && timeOf(ctx.now) < settings.closingTime, results = closed.length ? await dailyResults(ctx, 14) : [];
  const recent: { day: string; states: NozzleState[]; sales: ShiftSales[] }[] = [], fuels = await listFuels(ctx.sql), sales = await shiftSales(ctx, turns);
  for (const d of closed) {
    const then = await nozzleStates(ctx.sql, d);
    recent.push({ day: d.day, states: then, sales: await shiftSales(ctx, turnsOf(d, then, ctx.now, settings.closingTime)) });
  }
  const correctable = settings.closedMeterCorrections ? recent : [], shared = fuels.filter((f) => [sales, ...recent.map((r) => r.sales)].flat().some((s) => s.fuels && f.id in s.fuels));
  const water = await latestWater(ctx.sql), waterToday = stock.map((s) => ({ tank: s.tank, last: water.find((x) => x.tankId === s.tank.id) })), dry = waterToday.every((x) => x.last?.dayId === day.id);
  const unread = turns.filter((t) => t.shift && (t.status === 'missed' || (t.status === 'open' && t.due))), marked = turns.filter((t) => t.status === 'marked'), taken = turns.filter((t) => t.shift && t.status === 'read');
  return (
    <>
      <h1>Close {shortDay(day.day)}</h1>
      <Approvals ctx={ctx} />
      <Differences ctx={ctx} />
      <section className="card">
        {blockers.length ? <>
          <h2>Not ready to close</h2>
          <ul>{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          {missing && day.day <= today && <Link className="button secondary" href="/readings">Enter readings</Link>}
          {moneyLeft && <Link className="button secondary" href="/sales">Open Sales and cash</Link>}
          {unpaid && <Link className="button secondary" href="/credit">Open Credit customers</Link>}
          {unread.length > 0 && <div className="folds">{unread.map((t) => (
            <Fold key={t.shift!.id} title={`No readings for ${t.name}?`} look="link">
              <p>Then this shift no longer holds up the close. Anything it sold counts in the next readings of {t.pump}.</p>
              <Form action={markShiftAction} hidden={{ id: t.shift!.id }} submit="Save"><div className="fields"><Field label="What happened" name="why" empty="Choose" options={Object.entries(NO_READINGS).map(([value, text]) => ({ value, text }))} /><Field label="Note" name="note" /></div></Form>
            </Fold>
          ))}</div>}
        </> : <>
          <h2>{plainDay(day.day)} is ready to close</h2>
          <p>Check the meter readings and the money first. {settings.closedMeterCorrections ? 'After the day is closed, the owner has to approve a correction of a meter reading.' : 'They can’t be corrected after the day is closed.'}</p>
          {!dry && <p className="warn"><Warning />The water check for {plainDay(day.day)} is not in yet. Save it below before you close.</p>}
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
        <h2>Water check</h2>
        <p>Check the bottom of each tank with water-finding paste every night, at the close. Enter 0 when there is no water.</p>
        {waterToday.map(({ tank, last }) => last && <p key={tank.id} className={waterText(last, settings.waterLimit) ? 'warn' : 'quiet'}>{waterText(last, settings.waterLimit) ? <><Warning />{tank.name}: {waterText(last, settings.waterLimit)}</> : `${tank.name}: ${last.depth} cm on ${plainDay(last.day)}, by ${last.by}`}</p>)}
        {day.day <= today && <Fold title={dry ? 'Enter it again' : 'Enter the water depth'}><Form action={saveWaterAction} submit="Save water depth"><div className="fields">{waterToday.map(({ tank }) => <Field key={tank.id} label={`${tank.name}, ${tank.fuel}, cm`} name={`water-${tank.id}`} numeric />)}</div></Form></Fold>}
      </section>

      <section className="card">
        <h2>Meter readings, {plainDay(day.day)}</h2>
        <ul className="list">{states.map((s) => (
          <li key={s.nozzle.id}>
            <div className="line"><span><b>{s.nozzle.label}</b><br /><span className="quiet">{s.nozzle.fuel}</span></span><span className="quiet">Last close {reading(s.opening)}</span><b>{s.complete ? reading(s.last) : s.entries.length ? `${reading(s.last)} so far` : 'Not in yet'}</b><span>{s.entries.length ? `${exactLitres(runMeter(s.opening, s.entries).sold)} sold` : ''}</span></div>
            {s.entries.map((e) => {
              const fixable = e.kind === 'closing' || e.kind === 'delivery' || e.kind === 'shift';
              return (
                <div key={e.id} className="folds">
                  {e.kind !== 'closing' && <span>{e.kind === 'delivery' ? `At the delivery, ${moment(e.readAt)}: ${reading(e.reading!)}` : e.kind === 'shift' ? `${shiftOf(e, s.shifts)}: ${reading(e.reading!)}` : e.kind === 'test' ? `Meter test: ${litres(e.testLitres!)} L poured back` : `${METER_EVENTS[e.kind as keyof typeof METER_EVENTS]}: stopped at ${reading(e.reading!)}, starts from ${reading(e.newReading!)}`}{e.note && `. ${e.note}`}</span>}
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

      {(sales.length > 0 || recent.some((r) => r.sales.length > 0)) && <section className="card">
        <h2>Sold in each shift</h2>
        {sales.length > 0 && <><h3>{plainDay(day.day)}</h3><ShiftTable sales={sales} fuels={shared} /></>}
        <div className="folds">
          {taken.length > 0 && <Fold title="Take out the readings of a shift" look="link"><Form action={cancelShiftAction} submit="Take the readings out" look="danger"><p>For readings that were entered for the wrong shift. They stay on record.</p><div className="fields"><Field label="Shift" name="id" empty="Choose a shift" options={taken.map((t) => ({ value: t.shift!.id, text: t.name }))} /><Field label="What went wrong" name="reason" /></div></Form></Fold>}
          {marked.map((t) => <Form key={`m${t.shift!.id}`} action={unmarkShiftAction} hidden={{ id: t.shift!.id }} submit={`Ask for the readings of ${t.name} again`} look="link" className="" />)}
        </div>
        {recent.some((r) => r.sales.length > 0) && <div className="folds">{recent.filter((r) => r.sales.length > 0).map((r) => <Fold key={r.day} title={plainDay(r.day)} look="link"><ShiftTable sales={r.sales} fuels={shared} /></Fold>)}</div>}
      </section>}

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
