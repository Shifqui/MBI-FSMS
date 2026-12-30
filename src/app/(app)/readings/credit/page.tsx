import Link from 'next/link';
import { exactLitres, money } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { shortDay } from '@/domain/time';
import { customerChoices } from '@/server/accounts';
import { latePlaces, ownSlips, slipPlaces } from '@/server/slips';
import { Over, SlipFields } from '@/ui/credit';
import { Field, Form } from '@/ui/form';
import { Fold } from '@/ui/parts';
import { enterSlipAction, lateSlipAction, removeSlipAction } from '../../../actions';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Fuel on credit' };

/** K2. Also an operator’s screen: it gets the names of the customers and whether to ask first, never what they owe (K11). */
export default async function CreditSlip() {
  const ctx = await pageCtx('enterCredit'), manages = can(ctx.user.role, 'manageCredit'), isOwner = can(ctx.user.role, 'approve');
  const customers = await customerChoices(ctx), places = await slipPlaces(ctx), slips = await ownSlips(ctx), late = manages ? await latePlaces(ctx) : [], mine = places.filter((p) => p.mine), ask = customers.filter((c) => c.askFirst), free = customers.filter((c) => !c.askFirst), named = customers.map((c) => ({ id: c.id, name: c.askFirst ? `${c.name} (ask the manager first)` : c.name }));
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
          <h2>Enter a slip</h2>
          {!places.length ? <p>No shift is running now. A slip is entered during its shift, before the money is handed over.</p> : <Form action={enterSlipAction} submit="Save slip">
            <Field label="Pump and fuel" name="place" empty="Choose the pump and the fuel" value={mine.length === 1 ? mine[0].value : undefined} options={places.map((p) => ({ value: p.value, text: p.text }))} />
            <SlipFields customers={named} />
          </Form>}
          {!manages && <p className="quiet">Enter every slip before you hand over the money, and give the slips to the manager with it.</p>}
        </section>
      </>}
      {slips.length > 0 && <section className="card">
        <h2>Slips you entered</h2>
        <ul className="list">{slips.map((s) => (
          <li key={s.id}>
            <div className="line"><span><b>{s.customer}</b><br /><span className="quiet">Slip {s.slipNo}, {s.vehicle}. {shortDay(s.day)}, {s.shift}</span></span><span>{exactLitres(s.litres)} of {s.fuel}</span>{s.rupees != null && <b>{money(s.rupees)}</b>}</div>
            {s.fixable ? <Fold title="It is wrong" look="link"><Form action={removeSlipAction} hidden={{ id: s.id }} submit="Take it out" look="danger"><p>It stays on record. Then enter the slip again.</p><Field label="What went wrong" name="reason" /></Form></Fold> : <span className="quiet">Handed over. If it is wrong, tell the manager.</span>}
          </li>
        ))}</ul>
      </section>}
      {late.length > 0 && customers.length > 0 && <section className="card">
        <h2>A slip of a closed day</h2>
        <p>For a slip that was found after its day was closed. {isOwner ? 'The money of that shift is worked out again.' : 'The owner has to approve it.'}</p>
        <Fold title="Enter it"><Form action={lateSlipAction} submit={isOwner ? 'Save slip' : 'Send to the owner'}><div className="fields">
          <Field label="Day, pump and fuel" name="place" empty="Choose" options={late.map((p) => ({ value: p.value, text: p.text }))} /><SlipFields customers={customers} /><Field label="Why it is late" name="reason" />
        </div></Form></Fold>
      </section>}
      {manages ? <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/credit">Back to Credit customers</Link> : <Link className="button secondary" href="/readings">Back to the meter readings</Link>}
    </>
  );
}
