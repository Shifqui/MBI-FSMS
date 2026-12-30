'use client';

import { startTransition, useActionState, useState } from 'react';
import { saveMessageAction, type FormState } from '@/app/actions';
import { SUPPLIER } from '@/domain/defaults';
import { chatLink, messageText, readOrder } from '@/domain/supplier-message';
import type { Draft } from '@/server/supplier-message';
import { Field } from './form';

type Props = Pick<Draft, 'dayId' | 'products' | 'bowser' | 'deliveryDay' | 'today' | 'phone'> & { facts: NonNullable<Draft['facts']> };

/** B11 and B12: the text changes while the order is typed. One tap opens WhatsApp with it, and marks it as sent. */
export function MessageForm({ dayId, facts, products, bowser, deliveryDay, today, phone }: Props) {
  const [typed, setTyped] = useState<Record<string, string>>({ ...Object.fromEntries(products.map((p) => [`order-${p.code}`, p.litres ? String(p.litres) : ''])), bowser, deliveryDay });
  const [checked, setChecked] = useState(false), [copied, setCopied] = useState(false), [state, save, saving] = useActionState(saveMessageAction, {} as FormState);
  const { order, errors } = readOrder(typed, today), wrong = Object.keys(errors).length > 0, text = messageText(facts, order);
  const set = (key: string) => (value: string) => { setTyped((old) => ({ ...old, [key]: value })); setCopied(false); };
  const shown = (key: string) => (checked ? errors[key] : undefined);
  /** Gives false when something has to be put right first */
  const markSent = () => {
    setChecked(true);
    if (wrong) return false;
    const data = new FormData();
    for (const [key, value] of Object.entries({ ...typed, dayId: String(dayId) })) data.set(key, value);
    startTransition(() => save(data));
    return true;
  };
  return (
    <div className="split">
      <section className="card">
        <h2>Check the order</h2>
        {products.filter((p) => p.fuel).map((p) => <Field key={p.code} label={`${p.fuel} (${p.code}), litres`} name={`order-${p.code}`} numeric value={p.litres ?? undefined} hint={p.note} error={shown(`order-${p.code}`)} onChange={set(`order-${p.code}`)} />)}
        <div className="fields">
          <Field label="Bowser number" name="bowser" value={bowser} hint={bowser ? 'The same as last time. Check it.' : undefined} error={shown('bowser')} onChange={set('bowser')} />
          <Field label="Delivery date" name="deliveryDay" type="date" value={deliveryDay} error={shown('deliveryDay')} onChange={set('deliveryDay')} />
        </div>
        <p className="quiet">Leave the litres empty when nothing is ordered. The bowser and the date then stay empty in the message too.</p>
      </section>
      <section className="card">
        <h2>The message</h2>
        <pre className="message">{text}</pre>
        {checked && wrong && <p role="alert" className="error">Put the order right first.</p>}
        {state.error && <p role="alert" className="error">{state.error}</p>}
        <div className="buttons">
          <a className="button primary large" href={chatLink(phone, text)} target="_blank" rel="noopener noreferrer" onClick={(e) => { if (!markSent()) e.preventDefault(); }}>Send with WhatsApp</a>
          <button type="button" className="button secondary" onClick={async () => { setChecked(true); if (wrong) return; await navigator.clipboard?.writeText(text); setCopied(!!navigator.clipboard); }}>{copied ? 'Copied' : 'Copy the text'}</button>
          <button type="button" className="button secondary" disabled={saving} onClick={markSent}>I sent it another way</button>
        </div>
        <p className="quiet">{phone ? `WhatsApp opens with the text in the chat of the ${SUPPLIER} area manager. Press send there.` : 'WhatsApp opens with the text. Choose the chat, and press send there.'}</p>
      </section>
    </div>
  );
}
