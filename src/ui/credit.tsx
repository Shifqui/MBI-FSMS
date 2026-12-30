import type { ReactNode } from 'react';
import { exactLitres, money } from '@/domain/numbers';
import type { Slip } from '@/server/slips';
import { askCorrectionAction, correctSlipAction, removeSlipAction } from '@/app/actions';
import { Field, Form } from './form';
import { Fold, Warning } from './parts';

/** Rs 5,000, or Rs 5,000 paid ahead */
export const owes = (v: number) => (v < 0 ? `${money(-v)} paid ahead` : money(v));
export const Over = ({ children }: { children: ReactNode }) => <span className="low"><Warning />{children}</span>;

type Choices = { id: number; name: string }[];
export const SlipFields = ({ customers, slip }: { customers: Choices; slip?: Slip }) => (
  <>
    <Field label="Customer" name="customerId" empty="Choose a customer" value={slip?.customerId} options={customers.map((c) => ({ value: c.id, text: c.name }))} />
    <Field label="Vehicle number" name="vehicle" value={slip?.vehicle} />
    <Field label="Slip number" name="slipNo" value={slip?.slipNo} />
    <Field label="Litres" name="litres" numeric value={slip?.litres} />
  </>
);

/** K3 and K4: the slips of a shift, next to its money. customers is empty where a slip can't be changed. */
export function SlipList({ slips, customers, closed, isOwner }: { slips: Slip[]; customers: Choices; closed: boolean; isOwner: boolean }) {
  return (
    <ul className="list">{slips.map((s) => (
      <li key={s.id}>
        <div className="line"><span><b>{s.customer}</b><br /><span className="quiet">Slip {s.slipNo}, {s.vehicle}</span></span><span>{exactLitres(s.litres)} of {s.fuel}</span><b>{s.rupees == null ? 'No price' : money(s.rupees)}</b></div>
        {s.billId != null ? <span className="quiet">On bill {s.billId}. Take that bill out first if this slip is wrong.</span> : <div className="folds">
          {closed ? <Fold title={isOwner ? 'Correct' : 'Ask for a correction'} look="link">
            <Form action={askCorrectionAction} hidden={{ id: s.id, kind: 'credit_litres' }} submit={isOwner ? 'Save correction' : 'Send to the owner'}><div className="fields"><Field label="Right litres" name="value" numeric /><Field label="What went wrong" name="reason" /></div></Form>
            <Form action={askCorrectionAction} hidden={{ id: s.id, kind: 'credit_cancel' }} submit={isOwner ? 'Take the slip out' : 'Ask to take the slip out'} look="danger"><p>If the customer or the vehicle is wrong, take the slip out and enter it again for the closed day.</p><Field label="What went wrong" name="reason" /></Form>
          </Fold> : <>
            <Fold title="Correct" look="link"><Form action={correctSlipAction} hidden={{ id: s.id }} submit="Save correction"><div className="fields"><SlipFields customers={customers.some((c) => c.id === s.customerId) ? customers : [{ id: s.customerId, name: s.customer }, ...customers]} slip={s} /><Field label="What went wrong" name="reason" /></div></Form></Fold>
            <Fold title="Take it out" look="link"><Form action={removeSlipAction} hidden={{ id: s.id }} submit="Take it out" look="danger"><p>For a slip of the wrong pump, or one that was entered twice. It stays on record.</p><Field label="What went wrong" name="reason" /></Form></Fold>
          </>}
        </div>}
      </li>
    ))}</ul>
  );
}
