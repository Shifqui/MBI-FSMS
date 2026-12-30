import type { ReactNode } from 'react';
import { PAY_METHODS } from '@/domain/credit';
import { exactLitres, money } from '@/domain/numbers';
import { shortDay } from '@/domain/time';
import { TO_MANAGER, vehicleOf, type Place, type Slip } from '@/server/slips';
import { askCorrectionAction, correctSlipAction, moveToAccountAction, removeSlipAction, sameDayPaidAction, sameDayUnpaidAction } from '@/app/actions';
import { Field, Form, Tick } from './form';
import { Fold, Warning } from './parts';

/** Rs 5,000, or Rs 5,000 paid ahead */
export const owes = (v: number) => (v < 0 ? `${money(-v)} paid ahead` : money(v));
export const Over = ({ children }: { children: ReactNode }) => <span className="low"><Warning />{children}</span>;

type Choices = { id: number; name: string }[];
const named = (customers: Choices) => customers.map((c) => ({ value: c.id, text: c.name }));
/** K2: in the order of the paper slip. place: where the fuel came from. With sameDay, K13: a name instead of the customer and the slip. */
export const SlipFields = ({ customers = [], slip, sameDay, place }: { customers?: Choices; slip?: Slip; sameDay?: boolean; place?: ReactNode }) => (
  <>
    {!sameDay && <Field label="Slip number" name="slipNo" value={slip?.slipNo ?? undefined} hint="The red number. A slip with two fuels is entered once for each fuel." />}
    {sameDay ? <Field label="Name" name="person" value={slip?.customer} /> : <Field label="Customer" name="customerId" empty="Choose a customer" value={slip?.customerId ?? undefined} options={named(customers)} />}
    <div className="form" style={{ gap: 8 }}><Field label="Vehicle number" name="vehicle" value={slip?.vehicle ?? undefined} /><Tick name="noPlate" on={!!slip && !slip.vehicle}>It has no number plate yet</Tick></div>
    {place}
    <Field label="Litres" name="litres" numeric value={slip?.litres} />
    <Field label="Amount, Rs" name="rupees" numeric value={slip?.fixed ?? undefined} hint="Enter the litres, the amount or both. The system works out the other one." />
    {!sameDay && <Field label="Receiver’s name" name="receiver" value={slip?.receiver ?? undefined} />}
  </>
);

/** Slip 503, WP 1234, received by Nimal */
export const slipFacts = (s: Slip) => [s.slipNo ? `Slip ${s.slipNo}` : 'Pays the same day', vehicleOf(s), ...(s.receiver ? [`received by ${s.receiver}`] : [])].join(', ');
const paidText = (s: Slip) => (s.paid ? `Paid by ${PAY_METHODS[s.paid.method].toLowerCase()} to ${s.paid.by}` : 'Not paid yet');

/** K3 and K4: the slips of a shift, next to its money */
export function SlipList({ slips, customers, closed }: { slips: Slip[]; customers: Choices; closed: boolean }) {
  return (
    <ul className="list">{slips.map((s) => (
      <li key={s.id}>
        <div className="line"><span><b>{s.customer}</b><br /><span className="quiet">{slipFacts(s)}</span></span><span>{exactLitres(s.litres)} of {s.fuel}</span><b>{s.rupees == null ? 'No price' : money(s.rupees)}</b></div>
        {s.customerId == null && <span className="quiet">{paidText(s)}</span>}
        {s.billId != null ? <span className="quiet">On bill {s.billId}. Take that bill out first if this slip is wrong.</span> : !s.paid && <div className="folds">
          {closed ? <Fold title="Correct" look="link">
            <Form action={askCorrectionAction} hidden={{ id: s.id, kind: 'credit_litres' }} submit="Save correction"><div className="fields"><Field label="Right litres" name="value" numeric /><Field label="What went wrong" name="reason" /></div></Form>
            <Form action={askCorrectionAction} hidden={{ id: s.id, kind: 'credit_cancel' }} submit="Take the slip out" look="danger"><p>If the customer or the vehicle is wrong, take the slip out and enter it again for the closed day.</p><Field label="What went wrong" name="reason" /></Form>
          </Fold> : <>
            <Fold title="Correct" look="link"><Form action={correctSlipAction} hidden={{ id: s.id }} submit="Save correction"><div className="fields"><SlipFields sameDay={s.customerId == null} customers={s.customerId == null || customers.some((c) => c.id === s.customerId) ? customers : [{ id: s.customerId, name: s.customer }, ...customers]} slip={s} /><Field label="What went wrong" name="reason" /></div></Form></Fold>
            <Fold title="Take it out" look="link"><Form action={removeSlipAction} hidden={{ id: s.id }} submit="Take it out" look="danger"><p>For a slip of the wrong pump, or one that was entered twice. It stays on record.</p><Field label="What went wrong" name="reason" /></Form></Fold>
          </>}
        </div>}
      </li>
    ))}</ul>
  );
}

/** K13: who still has to pay today. Operators see it too, because the driver pays whoever is at the pumps. customers is given to a manager, who can put it on an account. */
export function UnpaidList({ slips, places, customers }: { slips: Slip[]; places: Place[]; customers: Choices | null }) {
  const into = [...(customers ? [{ value: TO_MANAGER, text: 'Me. It is not part of the money of a shift' }] : []), ...places.map((p) => ({ value: p.value, text: customers ? `The operator of ${p.text}` : p.text }))], methods = customers ? (['cash', 'card', 'bank'] as const) : (['cash', 'card'] as const);
  return (
    <ul className="list">{slips.map((s) => (
      <li key={s.id}>
        <div className="line"><span><b>{s.customer}</b><br /><span className="quiet">{s.vehicle ?? 'No number plate'}. {shortDay(s.day)}, {s.shift}</span></span><span>{exactLitres(s.litres)} of {s.fuel}</span><b>{s.rupees == null ? 'No price' : money(s.rupees)}</b></div>
        <div className="folds">
          {into.length > 0 ? <Fold title="Paid"><Form action={sameDayPaidAction} hidden={{ id: s.id }} submit={s.rupees == null ? 'Save' : `${money(s.rupees)} is paid`}><div className="fields">
            <Field label="Paid by" name="method" value="cash" options={methods.map((m) => ({ value: m, text: PAY_METHODS[m] }))} />
            <Field label={customers ? 'Who took the money' : 'Put it with the money of'} name="into" value={customers ? TO_MANAGER : places.filter((p) => p.mine).length === 1 ? places.find((p) => p.mine)!.value : undefined} empty={customers ? undefined : 'Choose your shift'} options={into} />
          </div></Form></Fold> : <span className="quiet">No shift is running now, so the manager takes the money.</span>}
          {customers && <Fold title="Put it on an account" look="link">{customers.length ? <Form action={moveToAccountAction} hidden={{ id: s.id }} submit="Put it on the account"><p>For someone who did not pay after all. It becomes a credit slip of the customer you choose.</p><div className="fields"><Field label="Slip number" name="slipNo" hint="The red number" /><Field label="Customer" name="customerId" empty="Choose a customer" options={named(customers)} /><Field label="Receiver’s name" name="receiver" value={s.customer} /></div></Form> : <p>Add the credit customer first.</p>}</Fold>}
        </div>
      </li>
    ))}</ul>
  );
}

/** Takes back a payment of someone who pays the same day */
export const Unpaid = ({ id }: { id: number }) => <Fold title="They did not pay" look="link"><Form action={sameDayUnpaidAction} hidden={{ id }} submit="Take the payment back" look="danger"><Field label="What went wrong" name="reason" /></Form></Fold>;
