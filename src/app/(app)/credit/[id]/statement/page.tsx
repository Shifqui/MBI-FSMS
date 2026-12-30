import Link from 'next/link';
import { notFound } from 'next/navigation';
import { money } from '@/domain/numbers';
import { dayOf, longDay, plainDay } from '@/domain/time';
import { letterhead, statement } from '@/server/accounts';
import { owes } from '@/ui/credit';
import { Field } from '@/ui/form';
import { Facts, Table } from '@/ui/parts';
import { PrintButton } from '@/ui/print-button';
import { pageCtx } from '../../../../session';

export const metadata = { title: 'Account statement' };

/** K16 */
export default async function StatementPage({ params, searchParams }: PageProps<'/credit/[id]/statement'>) {
  const ctx = await pageCtx('manageCredit'), id = Number((await params).id), q = await searchParams, s = Number.isInteger(id) && id > 0 && id < 2 ** 31 ? await statement(ctx, id, q.from, q.to) : null, today = dayOf(ctx.now);
  if (!s) notFound();
  const top = await letterhead(ctx.sql), { customer } = s;
  return (
    <>
      <div className="buttons noprint"><PrintButton>Print or save as PDF</PrintButton><Link className="button secondary" href={`/credit/${customer.id}`}>Back to {customer.name}</Link></div>
      <form className="card form noprint" key={`${s.from} ${s.to}`}><div className="fields"><Field label="From" name="from" type="date" value={s.from} max={today} /><Field label="Up to the end of" name="to" type="date" value={s.to} max={today} /></div><div className="buttons"><button type="submit" className="button secondary">Show this period</button></div></form>
      <article className="card bill">
        <div className="line"><div><h1>{top.name}</h1>{top.address && <p>{top.address}</p>}{top.phone && <p>{top.phone}</p>}</div><div><h2>Account statement</h2><p>{longDay(today)}</p></div></div>
        <div className="rule"><p className="quiet">For</p><p><b>{customer.name}</b></p>{customer.person && <p>{customer.person}</p>}{customer.address && <p>{customer.address}</p>}</div>
        <p>From {longDay(s.from)} to {longDay(s.to)}</p>
        <Table head={['Day', 'What', 'Fuel', 'Paid', 'Owed after it']} numeric={[2, 3, 4]} roomy={[1]} rows={[
          { key: 'opening', cells: ['', <b key="o">Owed before {plainDay(s.from)}</b>, '', '', owes(s.opening)] },
          ...s.entries.map((e) => ({ key: e.key, cells: [<span key="d" style={{ whiteSpace: 'nowrap' }}>{plainDay(e.day)}</span>, e.what, e.charged == null ? '' : money(e.charged), e.paid == null ? '' : money(e.paid), owes(e.balance)] })),
          { key: 'sum', total: true, cells: ['Total', '', money(s.charged), money(s.paid), owes(s.closing)] },
        ]} />
        <Facts wide items={[[<b key="c">{s.closing < 0 ? 'Paid ahead' : 'Owed'} on {longDay(s.to)}</b>, <b key="v">{money(Math.abs(s.closing))}</b>]]} />
      </article>
    </>
  );
}
