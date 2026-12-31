import Link from 'next/link';
import { SUPPLIER } from '@/domain/defaults';
import { longDay, moment, plainDay } from '@/domain/time';
import { messageDraft, sentMessages } from '@/server/supplier-message';
import { Form } from '@/ui/form';
import { MessageForm } from '@/ui/message-form';
import { Fold, Warning } from '@/ui/parts';
import { ReportHead } from '@/ui/reports';
import { takeBackMessageAction } from '../../../actions';
import { pageCtx } from '../../../session';

export const metadata = { title: `Message to ${SUPPLIER}` };

/** B11 to B13 */
export default async function MessagePage() {
  const ctx = await pageCtx('sendMessage'), d = await messageDraft(ctx), earlier = (await sentMessages(ctx)).filter((m) => m.id !== d?.sent?.id);
  const form = d?.facts && <MessageForm key={`${d.dayId} ${d.sent?.id ?? 0}`} dayId={d.dayId} facts={d.facts} products={d.products} bowser={d.bowser} deliveryDay={d.deliveryDay} today={d.today} phone={d.phone} />;
  return (
    <>
      <ReportHead ctx={ctx} on="/reports/message" />
      {!d ? <p className="card">This fills in once a day has been closed.</p> : <>
        <p>The sales and the stock of {longDay(d.day)}, and the order. It goes to the area manager every morning before 9:30.</p>
        {d.behind && <p className="warn"><Warning /><span>{plainDay(d.behind)} is not closed yet, so this is still the message of the day before it. <Link href="/closing">Open Closing</Link></span></p>}
        {d.unnamed.length > 0 && <p className="warn"><Warning /><span>{d.unnamed.join(' and ')} {d.unnamed.length === 1 ? 'is' : 'are'} not in the message, because the name on the order form is missing. <Link href="/setup">Open Setup</Link></span></p>}
        {!d.facts && <section className="card row"><span>Enter the dealer account number first, on the Setup page under “Daily message to {SUPPLIER}”.</span><Link className="button primary" href="/setup">Open Setup</Link></section>}
        {d.sent ? <>
          <section className="card">
            <h2>Sent for {plainDay(d.day)}</h2>
            <p>{d.sent.by} opened it for sending, {moment(d.sent.at)}. The system can’t see whether it was sent in WhatsApp.</p>
            <pre className="message">{d.sent.text}</pre>
            <Form action={takeBackMessageAction} hidden={{ id: d.sent.id }} submit="It was not sent" look="secondary" />
          </section>
          {form && <Fold title="Send it again">{form}</Fold>}
        </> : form}
      </>}
      {earlier.length > 0 && <Fold title="Messages of the last 2 weeks" look="link"><ul className="list">{earlier.map((m) => <li key={m.id}><div className="line"><b>{longDay(m.day)}</b><span className="quiet">{m.by}, {moment(m.at)}</span></div><pre className="message">{m.text}</pre></li>)}</ul></Fold>}
    </>
  );
}
