import Link from 'next/link';
import { exactLitres, money } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { shortDay } from '@/domain/time';
import { customerChoices } from '@/server/accounts';
import { latePlaces, ownSlips, slipPlaces, takingPlaces, unpaidSameDay } from '@/server/slips';
import { Over, slipFacts, SlipFields, Unpaid, UnpaidList } from '@/ui/credit';
import { Field, Form } from '@/ui/form';
import { Fold } from '@/ui/parts';
import { enterSlipAction, lateSlipAction, removeSlipAction, sameDayAction } from '../../../actions';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Fuel on credit' };

/** K2 and K13. Also an operator’s screen: it gets the names of the customers and whether to ask first, never what they owe (K11). */
export default async function CreditSlip() {
  const ctx = await pageCtx('enterCredit'), manages = can(ctx.user.role, 'manageCredit'), isOwner = can(ctx.user.role, 'approve');
  const customers = await customerChoices(ctx), places = await slipPlaces(ctx), slips = await ownSlips(ctx), late = manages ? await latePlaces(ctx) : [], unpaid = await unpaidSameDay(ctx.sql), into = await takingPlaces(ctx), mine = places.filter((p) => p.mine);
  const ask = customers.filter((c) => c.askFirst), free = customers.filter((c) => !c.askFirst), named = customers.map((c) => ({ id: c.id, name: c.askFirst ? `${c.name} (ask the manager first)` : c.name }));
  const place = <Field label="Pump and fuel" name="place" empty="Choose the pump and the fuel" value={mine.length === 1 ? mine[0].value : undefined} options={places.map((p) => ({ value: p.value, text: p.text }))} />;
  return (
    <>
      <div className="head"><h1>Fuel on credit</h1></div>
      {!customers.length ? <p className="card">No customer can have fuel on credit yet. {manages ? <Link href="/credit">Add the first one</Link> : 'The manager adds them.'}</p> : <>
        <section className="card">
          <h2>Who can have fuel on credit</h2>
          <p>{free.length ? `Only ${free.map((c) => c.name).join(', ')}.` : 'Nobody without asking the manager.'}</p>
          {ask.length > 0 && <div className="form" style={{ gap: 6 }}><div><Over>Ask the manager first</Over></div><p>{ask.map((c) => c.name).join(', ')}</p></div>}
        </section>
        <section className="card">
          <h2>Enter a credit slip</h2>
          {!places.length ? <p>No shift is running now. A slip is entered during its shift, before the money is handed over.</p> : <Form action={enterSlipAction} submit="Save slip"><SlipFields customers={named} place={place} /></Form>}
          {!manages && <p className="quiet">Enter every slip before you hand over the money, and give the slips to the manager with it.</p>}
        </section>
      </>}
      <section className="card">
        <h2>Pays later today</h2>
        <p>For three-wheelers, bikes, buses and vans that come back to pay on the same day. They don’t need a slip from the book.</p>
        {unpaid.length > 0 && <><h3>Still have to pay</h3><UnpaidList slips={unpaid} places={into} customers={manages ? customers : null} /></>}
        {places.length > 0 ? <Fold title="Enter fuel to be paid later today"><Form action={sameDayAction} submit="Save"><SlipFields sameDay place={place} /></Form></Fold> : <p className="quiet">No shift is running now.</p>}
      </section>
      {slips.length > 0 && <section className="card">
        <h2>What you entered</h2>
        <ul className="list">{slips.map((s) => (
          <li key={s.id}>
            <div className="line"><span><b>{s.customer}</b><br /><span className="quiet">{slipFacts(s)}. {shortDay(s.day)}, {s.shift}</span></span><span>{exactLitres(s.litres)} of {s.fuel}</span>{s.rupees != null && <b>{money(s.rupees)}</b>}</div>
            {s.paid ? <div className="folds"><span className="quiet">Paid to {s.paid.by}</span>{(manages || (s.fixable && s.paid.byId === ctx.user.id)) && <Unpaid id={s.id} />}</div>
              : s.billId != null ? <span className="quiet">On a bill already.</span>
              : s.fixable ? <Fold title="It is wrong" look="link"><Form action={removeSlipAction} hidden={{ id: s.id }} submit="Take it out" look="danger"><p>It stays on record. Then enter it again.</p><Field label="What went wrong" name="reason" /></Form></Fold> : <span className="quiet">Handed over. If it is wrong, tell the manager.</span>}
          </li>
        ))}</ul>
      </section>}
      {late.length > 0 && customers.length > 0 && <section className="card">
        <h2>A slip of a closed day</h2>
        <p>For a slip that was found after its day was closed. The money of that shift is worked out again{isOwner ? '.' : ', and the owner sees the slip.'}</p>
        <Fold title="Enter it"><Form action={lateSlipAction} submit="Save slip"><div className="fields">
          <SlipFields customers={customers} place={<Field label="Day, pump and fuel" name="place" empty="Choose" options={late.map((p) => ({ value: p.value, text: p.text }))} />} /><Field label="Why it is late" name="reason" />
        </div></Form></Fold>
      </section>}
      {manages ? <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/credit">Back to Credit customers</Link> : <Link className="button secondary" href="/readings">Back to the meter readings</Link>}
    </>
  );
}
