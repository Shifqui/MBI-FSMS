import { SUPPLIER } from '@/domain/defaults';
import { litres, money, reading } from '@/domain/numbers';
import { addDays, dayOf, longDay, plainDay } from '@/domain/time';
import { letterhead } from '@/server/accounts';
import { listHolidays } from '@/server/settings';
import { hours, shiftsFrom, type Shift } from '@/server/shifts';
import { listFuels, listNozzles, listTanks, openDay, type Fuel, type Tank } from '@/server/station';
import { openingReadings } from '@/server/readings';
import { hasClosedDay, waitingCorrections } from '@/server/corrections';
import { messageDetails } from '@/server/supplier-message';
import { INVOICE_CODE } from '@/server/tax-invoices';
import { Field, Form } from '@/ui/form';
import { Code, Facts, Fold } from '@/ui/parts';
import { addHolidayAction, addNozzleAction, addPumpAction, askCorrectionAction, correctStartReadingAction, letterheadAction, messageDetailsAction, removeHolidayAction, saveFuelAction, saveTankAction, setShiftsAction, startCostAction, startStationAction, switchOffAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Setup' };

const TankFields = ({ t, fuels, started }: { t?: Tank; fuels: Fuel[]; started: boolean }) => (
  <div className="fields">
    <Field label="Name" name="name" value={t?.name} />
    {!t && <Field label="Fuel" name="fuelId" empty="Choose a fuel" options={fuels.map((f) => ({ value: f.id, text: f.name }))} />}
    <Field label="Holds, litres" name="capacity" numeric value={t?.capacity} />
    <Field label="Safe fill, %" name="safeFillPct" numeric value={t?.safeFillPct ?? 95} />
    <Field label="Dead stock, %" name="deadStockPct" numeric value={t?.deadStockPct ?? 5} />
    {!t && started && <Field label="Litres in it now" name="start" numeric hint="An estimate" />}
  </div>
);
const FuelFields = ({ f }: { f?: Fuel }) => (
  <div className="fields">
    <Field label="Name" name="name" value={f?.name} /><Field label="Short code" name="code" value={f?.code} />
    <Field label="One order, litres" name="orderLitres" numeric value={f?.orderLitres} /><Field label="Sold on a normal day, litres" name="normalDaily" numeric value={f?.normalDaily} />
    <Field label={`Name on the order form of ${SUPPLIER}`} name="supplierCode" value={f?.supplierCode ?? undefined} hint="Such as LP92. For the daily message." />
  </div>
);
const ShiftFields = ({ shifts, from }: { shifts: Shift[]; from: string | null }) => (
  <>
    {from && <div className="fields"><Field label="From" name="from" type="date" value={from} /></div>}
    {[1, 2, 3, 4].map((i) => <div key={i} className="fields"><Field label={`Shift ${i} starts`} name={`starts-${i}`} type="time" value={shifts[i - 1]?.starts} /><Field label="Ends" name={`ends-${i}`} type="time" value={shifts[i - 1]?.ends} /></div>)}
  </>
);
const Switch = ({ kind, id, off }: { kind: 'tank' | 'nozzle'; id: number; off: boolean }) => (
  <Fold title={off ? 'Switch on' : 'Switch off'} look="link">
    <p>{off ? 'It comes back with its last figures.' : 'It is still read and closed for the open day, and left out from the next day. Its records stay.'}</p>
    <Form action={switchOffAction} hidden={{ kind, id, off: off ? 'no' : 'yes' }} submit={off ? 'Switch it on' : 'Switch it off'} look="secondary" />
  </Fold>
);

export default async function Setup() {
  const ctx = await pageCtx('setUp'), { sql, now } = ctx, day = await openDay(sql), today = dayOf(now), started = !!day, isOwner = ctx.user.role === 'owner', top = await letterhead(sql), message = await messageDetails(sql);
  const tanks = await listTanks(sql), nozzles = await listNozzles(sql), fuels = await listFuels(sql), pumps = await sql.query<{ id: number; name: string }>('select id, name from pump order by id'), holidays = await listHolidays(sql, today), shifts = (await shiftsFrom(sql, day?.day ?? today)).sort((a, b) => a.starts.localeCompare(b.starts));
  const newest = (pumpId: number) => shifts.filter((s) => s.pumpId === pumpId && !s.offFrom);
  const closed = await hasClosedDay(sql), starts = started ? await openingReadings(sql, '0001-01-01') : new Map<number, number>(), asked = await waitingCorrections(ctx);
  const startIds = new Map((await sql.query<{ id: number; tankId: number }>('select id, tank_id as "tankId" from tank_start where replaced_by_id is null')).map((r) => [r.tankId, r.id]));
  return (
    <>
      <h1>Setup</h1>
      {!started && <section className="card">
        <h2>Starting figures</h2>
        <p>Check the tanks and pumps below first. Then enter what each tank held and what each meter showed at the end of one day. The next day is the first stock day.</p>
        <Form action={startStationAction} submit="Start the station">
          <div className="fields"><Field label="At the close of" name="asOf" type="date" value={addDays(today, -1)} max={today} /></div>
          <h3>Litres in each tank</h3>
          <p className="quiet">A careful estimate is fine. It is marked as an estimate, because no tank has a correct dip chart yet.</p>
          <div className="fields">{tanks.filter((t) => !t.offFrom).map((t) => <Field key={t.id} label={`${t.name}, ${t.fuel}`} name={`tank-${t.id}`} numeric hint={`Holds ${litres(t.capacity)} L`} />)}</div>
          <h3>Meter readings</h3>
          <div className="fields">{nozzles.filter((n) => !n.offFrom).map((n) => <Field key={n.id} label={`${n.label}, ${n.fuel}`} name={`nozzle-${n.id}`} numeric />)}</div>
        </Form>
      </section>}

      <section className="card">
        <h2>Tanks</h2>
        <ul className="list">{tanks.map((t) => (
          <li key={t.id}>
            <div className="line"><span className="title"><Code>{t.code}</Code><b>{t.name}, {t.fuel}</b></span><span>Holds {litres(t.capacity)} L</span><span className="quiet">Fill to {t.safeFillPct}%, dead stock {t.deadStockPct}%</span>{t.offFrom && <span className="tag agreed">Off from {plainDay(t.offFrom)}</span>}</div>
            {t.startLitres != null && <span className="quiet">Started from {litres(t.startLitres)} L at the close of {longDay(t.startAsOf!)}, an estimate{isOwner && (t.startCost == null ? '. Its cost is not entered, so the profit takes the cost of the first delivery.' : `, at a cost of ${money(t.startCost)} a litre`)}</span>}
            <div className="folds">
              <Fold title="Change" look="link"><Form action={saveTankAction} hidden={{ id: t.id }} submit="Save tank"><TankFields t={t} fuels={fuels} started={started} /></Form></Fold>
              {t.startLitres != null && (asked.some((a) => a.kind === 'starting_figure' && a.subjectId === startIds.get(t.id)) ? <span>Starting figure: correction waiting for the owner</span>
                : <Fold title="Correct the starting figure" look="link">
                  {closed && <p>{isOwner ? 'Every closed day is worked out again.' : 'The owner has to approve this. Then every closed day is worked out again.'}</p>}
                  <Form action={askCorrectionAction} hidden={{ kind: 'starting_figure', id: startIds.get(t.id)! }} submit={closed && !isOwner ? 'Send to the owner' : 'Save correction'}><div className="fields"><Field label="Right figure, litres" name="value" numeric /><Field label="What went wrong" name="reason" /></div></Form>
                </Fold>)}
              {isOwner && t.startLitres != null && <Fold title="Cost of the starting fuel" look="link"><p>For the profit. From the last invoice before the start: what it came to after the discount, divided by its litres.</p><Form action={startCostAction} hidden={{ id: t.id }} submit="Save cost"><div className="fields"><Field label="Cost of one litre, Rs" name="cost" numeric value={t.startCost ?? undefined} /></div></Form></Fold>}
              <Switch kind="tank" id={t.id} off={!!t.offFrom} />
            </div>
          </li>
        ))}</ul>
        <Fold title="Add a tank"><Form action={saveTankAction} submit="Add tank"><TankFields fuels={fuels} started={started} /></Form></Fold>
      </section>

      <section className="card">
        <h2>Pumps and nozzles</h2>
        <ul className="list">{nozzles.map((n) => (
          <li key={n.id}>
            <div className="line"><span className="title"><Code>{n.code}</Code><b>{n.pump}, {n.name.toLowerCase()}</b></span><span>{n.fuel}, from {tanks.find((t) => t.id === n.tankId)?.name}</span>{starts.has(n.id) && <span className="quiet">Started at {reading(starts.get(n.id)!)}</span>}{n.offFrom && <span className="tag agreed">Off from {plainDay(n.offFrom)}</span>}</div>
            <div className="folds">
              {starts.has(n.id) && !closed && <Fold title="Correct the starting reading" look="link"><Form action={correctStartReadingAction} hidden={{ id: n.id }} submit="Save correction"><div className="fields"><Field label="Reading on the meter" name="value" numeric /><Field label="What went wrong" name="reason" /></div></Form></Fold>}
              <Switch kind="nozzle" id={n.id} off={!!n.offFrom} />
            </div>
          </li>
        ))}{pumps.filter((p) => !nozzles.some((n) => n.pumpId === p.id)).map((p) => <li key={`p${p.id}`}><div className="line"><b>{p.name}</b><span className="quiet">No nozzles yet</span></div></li>)}</ul>
        <div className="folds">
          <Fold title="Add a pump"><Form action={addPumpAction} submit="Add pump"><Field label="Name" name="name" /></Form></Fold>
          <Fold title="Add a nozzle"><Form action={addNozzleAction} submit="Add nozzle"><div className="fields">
            <Field label="Pump" name="pumpId" empty="Choose a pump" options={pumps.map((p) => ({ value: p.id, text: p.name }))} /><Field label="Name" name="name" />
            <Field label="Draws from" name="tankId" empty="Choose a tank" options={tanks.filter((t) => !t.offFrom).map((t) => ({ value: t.id, text: `${t.name}, ${t.fuel}` }))} />
            {started && <Field label="Number on its meter now" name="start" numeric />}
          </div></Form></Fold>
        </div>
      </section>

      <section className="card">
        <h2>Shift times</h2>
        <p>The meters of a pump are read when each of its shifts ends. The last reading of the day is its closing reading. A pump without shifts is read once, at the close.</p>
        <ul className="list">{pumps.filter((p) => nozzles.some((n) => n.pumpId === p.id)).map((p) => (
          <li key={p.id}>
            <div className="line"><b>{p.name}</b><span>{shifts.some((s) => s.pumpId === p.id) ? shifts.filter((s) => s.pumpId === p.id).map((s) => <span key={s.id}>{hours(s)}{s.from && day && s.from > day.day && <span className="quiet">, from {plainDay(s.from)}</span>}{s.offFrom && <span className="quiet">, until {plainDay(addDays(s.offFrom, -1))}</span>}<br /></span>) : 'No shifts'}</span></div>
            <Fold title="Change the times" look="link">
              <p>Leave a shift empty to take it out.{day && ' Days that are closed keep their shifts.'}</p>
              <Form action={setShiftsAction} hidden={{ pumpId: p.id }} submit="Save shift times"><ShiftFields shifts={newest(p.id)} from={day ? (day.day > today ? day.day : addDays(today, 1)) : null} /></Form>
            </Fold>
          </li>
        ))}</ul>
      </section>

      <section className="card">
        <h2>Fuels</h2>
        <ul className="list">{fuels.map((f) => (
          <li key={f.id}>
            <div className="line"><span className="title"><Code>{f.code}</Code><b>{f.name}</b></span><span>One order is {litres(f.orderLitres)} L</span><span className="quiet">About {litres(f.normalDaily)} L sold on a normal day</span><span className="quiet">{f.supplierCode ? `${f.supplierCode} at ${SUPPLIER}` : `No name for ${SUPPLIER} yet`}</span></div>
            <Fold title="Change" look="link"><Form action={saveFuelAction} hidden={{ id: f.id }} submit="Save fuel"><FuelFields f={f} /></Form></Fold>
          </li>
        ))}</ul>
        <Fold title="Add a fuel"><Form action={saveFuelAction} submit="Add fuel"><FuelFields /></Form></Fold>
      </section>

      <section className="card">
        <h2>Bills and tax invoices</h2>
        <p>This is printed at the top of the bills for credit customers. A tax invoice also needs the VAT number.</p>
        <Facts wide items={[['Name', top.name], ['Address', top.address ?? 'Not entered yet'], ['Phone', top.phone ?? 'Not entered yet'], ['VAT number', top.vatNo ?? 'Not entered yet'], ['Name on tax invoices', top.vatName ?? top.name], ['Place of supply', top.supplyPlace ?? 'Not entered yet'], ['Code in the invoice numbers', top.invoiceCode ?? INVOICE_CODE], ['Last number used before the system', top.lastInvoice || 'None']]} />
        <Fold title="Change" look="link"><Form action={letterheadAction} submit="Save"><div className="fields"><Field label="Name" name="name" value={top.name} /><Field label="Address" name="address" value={top.address ?? undefined} /><Field label="Phone" name="phone" value={top.phone ?? undefined} /><Field label="VAT number" name="vatNo" value={top.vatNo ?? undefined} hint="9 digits, from the VAT certificate" /><Field label="Name on the VAT certificate" name="vatName" value={top.vatName ?? undefined} hint={`Leave empty if it is ${top.name}.`} /><Field label="Code in the invoice numbers" name="invoiceCode" value={top.invoiceCode ?? undefined} hint={`Letters and numbers. Without one it is ${INVOICE_CODE}.`} /><Field label="Last number before the system" name="lastInvoice" numeric value={top.lastInvoice || undefined} hint="Only the number at the end, such as 14. The system goes on from it." /><Field label="Place of supply" name="supplyPlace" value={top.supplyPlace ?? undefined} hint="The town, for tax invoices" /></div></Form></Fold>
      </section>

      <section className="card">
        <h2>Daily message to {SUPPLIER}</h2>
        <p>The sales, the stock and the order that go to the area manager every morning, on the Reports page. The reminder starts once the dealer number is entered.</p>
        <Facts wide items={[['Dealer account number', message.dealerNo ?? 'Not entered yet'], ['Customer name', message.dealerName ?? top.name], ['WhatsApp number of the area manager', message.phone ?? 'Not entered, so the chat is chosen in WhatsApp']]} />
        <Fold title="Change" look="link"><Form action={messageDetailsAction} submit="Save"><div className="fields"><Field label="Dealer account number" name="dealerNo" value={message.dealerNo ?? undefined} /><Field label="Customer name" name="dealerName" value={message.dealerName ?? undefined} hint={`Leave empty if it is ${top.name}.`} /><Field label="WhatsApp number of the area manager" name="phone" type="tel" value={message.phone ?? undefined} hint="Leave empty to choose the chat in WhatsApp each time, such as for a group." /></div></Form></Fold>
      </section>

      <section className="card">
        <h2>Holidays</h2>
        <p>Days without deliveries, besides Sundays. They decide when to order, and how early a tank counts as low.</p>
        {holidays.length ? <ul className="list">{holidays.map((h) => <li key={h.id}><div className="line"><span><b>{longDay(h.day)}</b>, {h.name}</span><Form action={removeHolidayAction} hidden={{ id: h.id }} submit="Remove" look="link" className="" /></div></li>)}</ul> : <p className="quiet">No holidays entered from today on.</p>}
        <Fold title="Add a holiday"><Form action={addHolidayAction} submit="Add holiday"><div className="fields"><Field label="Date" name="day" type="date" /><Field label="Name" name="name" /></div></Form></Fold>
      </section>
    </>
  );
}
