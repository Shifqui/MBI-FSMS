import { COST_HINT } from '@/domain/defaults';
import { litres } from '@/domain/numbers';
import { moment, plainDay, toLocalInput } from '@/domain/time';
import { arrivalNozzles, listDeliveries, openDeliveries, type Delivery } from '@/server/deliveries';
import { waitingCorrections } from '@/server/corrections';
import { lastClosedDay, listFuels, openDay } from '@/server/station';
import { DeliveryForm } from '@/ui/delivery-form';
import { Field, Form } from '@/ui/form';
import { Code, Facts, Fold, Table } from '@/ui/parts';
import { askCorrectionAction, cancelDeliveryAction, confirmDeliveryAction, correctDeliveryAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Deliveries' };

const CorrectForm = ({ d }: { d: Delivery }) => (
  <Fold title="Correct it">
    <Form action={correctDeliveryAction} hidden={{ id: d.id }} submit="Save correction">
      <div className="fields">
        <Field label="Litres on the invoice" name="litres" numeric value={d.litres} />
        {d.status === 'confirmed' && <Field label="Cost per litre, Rs" name="cost" numeric value={d.cost ?? ''} />}
        <Field label="Supplier" name="supplier" value={d.supplier} />
        <Field label="Invoice number" name="invoiceNo" value={d.invoiceNo} />
        <Field label="Tanker number" name="tankerNo" value={d.tankerNo} />
        <Field label="Driver" name="driver" value={d.driver} />
        <Field label="What went wrong" name="reason" />
      </div>
    </Form>
  </Fold>
);
const CancelForm = ({ d }: { d: Delivery }) => (
  <Fold title="Take it out">
    <p>For a delivery that did not happen or was entered twice. Its meter readings are taken out too, and both stay on record.</p>
    <Form action={cancelDeliveryAction} hidden={{ id: d.id }} submit="Take out this delivery" look="danger"><Field label="Why it is wrong" name="reason" /></Form>
  </Fold>
);

export default async function Deliveries({ searchParams }: PageProps<'/deliveries'>) {
  const ctx = await pageCtx('confirmDelivery'), day = await openDay(ctx.sql);
  if (!day) return <><h1>Deliveries</h1><p className="card">Enter the starting figures on the Setup page first.</p></>;
  const open = await openDeliveries(ctx), waiting = open.filter((d) => d.status === 'waiting'), counted = open.filter((d) => d.status === 'confirmed');
  const recent = await listDeliveries(ctx, 30), asked = await waitingCorrections(ctx), tankId = Number((await searchParams).tank) || undefined;
  const last = await lastClosedDay(ctx.sql), isOwner = ctx.user.role === 'owner';
  return (
    <>
      <h1>Deliveries</h1>
      {waiting.map((d) => (
        <section key={d.id} className="card">
          <div className="title"><Code>{d.code}</Code><h2>Delivery to confirm: {d.fuel}, {litres(d.litres)} L</h2></div>
          <Facts items={[
            ['Tank', d.tank], ['Supplier', d.supplier], ['Invoice', d.invoiceNo], ['Tanker and driver', `${d.tankerNo}, ${d.driver}`], ['Truck arrived', moment(d.arrivedAt)], ['Entered by', d.enteredBy],
            ['Sold that day before unloading', `${litres(d.soldBefore ?? 0)} L`], ['Received', 'Not measured'],
          ]} />
          <Form action={confirmDeliveryAction} hidden={{ id: d.id }} submit="Confirm delivery"><Field label="Cost per litre, Rs" name="cost" numeric hint={`${COST_HINT}. The delivery counts in stock once you confirm it.`} /></Form>
          <div className="folds"><CorrectForm d={d} /><CancelForm d={d} /></div>
        </section>
      ))}

      <section className="card">
        <h2>Record a delivery</h2>
        <DeliveryForm key={tankId ?? 0} tankId={tankId} tanks={await arrivalNozzles(ctx)} fuels={(await listFuels(ctx.sql)).map((f) => ({ id: f.id, name: f.name }))} now={toLocalInput(ctx.now)} lastClose={last ? toLocalInput(last.closedAt!) : null} withCost />
      </section>

      {counted.length > 0 && <section className="card">
        <h2>Since the last close</h2>
        <ul className="list">{counted.map((d) => (
          <li key={d.id}>
            <div className="line"><span><b>{d.fuel}, {litres(d.litres)} L</b><br /><span className="quiet">{moment(d.arrivedAt)}, invoice {d.invoiceNo}, Rs {d.cost} a litre</span></span></div>
            <div className="folds"><CorrectForm d={d} /><CancelForm d={d} /></div>
          </li>
        ))}</ul>
      </section>}

      <section className="card">
        <h2>Recent deliveries</h2>
        <p className="quiet">Received litres are not measured until the tanks have correct dip charts.</p>
        <Table head={['Stock day', 'Fuel', 'Litres', 'Cost, Rs', 'Invoice', 'Supplier', '']} numeric={[2, 3]} empty="No deliveries yet." rows={recent.map((d) => ({
          key: d.id,
          cells: [
            plainDay(d.day), d.fuel, litres(d.litres), d.cost ?? '', d.invoiceNo, d.supplier,
            d.status === 'cancelled' ? 'Taken out' : d.status === 'waiting' ? 'Waiting' : !d.dayClosed ? '' : asked.some((a) => a.kind.startsWith('delivery') && a.subjectId === d.id) ? 'Correction waiting for the owner'
              : <Fold title={isOwner ? 'Correct' : 'Ask for a correction'} look="link">
                <p>{plainDay(d.day)} is closed. {isOwner ? 'The figures of that day and every day after it are worked out again.' : 'The owner has to approve this. Then the figures of that day and every day after it are worked out again.'}</p>
                <Form action={askCorrectionAction} hidden={{ id: d.id }} submit={isOwner ? 'Save correction' : 'Send to the owner'}>
                  <Field label="What is wrong" name="kind" options={[{ value: 'delivery_litres', text: 'The litres' }, { value: 'delivery_cost', text: 'The cost per litre' }, { value: 'delivery_cancel', text: 'This delivery did not happen' }]} />
                  <Field label="Right figure" name="value" numeric hint="Leave this empty if the delivery did not happen." />
                  <Field label="What went wrong" name="reason" />
                </Form>
              </Fold>,
          ],
        }))} />
      </section>
    </>
  );
}
