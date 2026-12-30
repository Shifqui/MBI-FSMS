import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PAY_METHODS } from '@/domain/credit';
import { exactLitres, money, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { dayOf, longDay, plainDay } from '@/domain/time';
import { account, payments } from '@/server/accounts';
import { unbilledSlips } from '@/server/slips';
import { Over, owes } from '@/ui/credit';
import { Field, Form } from '@/ui/form';
import { Facts, Fold, Table } from '@/ui/parts';
import { cancelPaymentAction, changeCustomerAction, creditLimitAction, customerActiveAction, enterPaymentAction, oldBalanceAction } from '../../../actions';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Credit customer' };

export default async function CustomerPage({ params }: PageProps<'/credit/[id]'>) {
  const ctx = await pageCtx('manageCredit'), id = Number((await params).id), a = Number.isInteger(id) && id > 0 && id < 2 ** 31 ? await account(ctx, id) : null;
  if (!a) notFound();
  const paid = await payments(ctx, a.id), slips = await unbilledSlips(ctx.sql, a.id), today = dayOf(ctx.now), setsLimit = can(ctx.user.role, 'setCreditLimit'), isOwner = can(ctx.user.role, 'approve');
  return (
    <>
      <div className="head"><h1>{a.name}</h1><p className="quiet">{[a.person, a.phone, a.address].filter(Boolean).join(', ') || 'No contact details yet'}</p></div>
      {!a.active && <p className="warn">Credit is stopped. Operators don’t see this customer.</p>}
      <div className="grid">
        <section className="card">
          <div><p className="quiet">{a.owed < 0 ? 'Paid ahead' : 'Owes now'}</p><p className="hero">{money(Math.abs(a.owed))}</p></div>
          {a.over && <div><Over>{money(a.owed - a.limit!)} over the limit</Over></div>}
          <Facts wide items={[
            ['Credit limit', a.limit == null ? 'Not set yet' : money(a.limit)],
            ...(a.oldBalance ? [['Left of the old balance', money(a.oldLeft)] as [string, string]] : []),
            ['Left on bills', money(round2(a.bills.reduce((x, b) => x + b.left, 0)))], ['Late', a.late ? <Over key="l">{money(a.late)}</Over> : money(0)], ['Not on a bill yet', money(a.notBilled)],
          ]} />
          {setsLimit ? <Fold title={a.limit == null ? 'Set the credit limit' : 'Change the credit limit'} look={a.limit == null ? 'secondary' : 'link'}><Form action={creditLimitAction} hidden={{ id: a.id }} submit="Save limit"><Field label="The most they may owe, Rs" name="limit" numeric value={a.limit ?? undefined} /></Form></Fold> : a.limit == null && <p className="quiet">The owner sets the credit limit. Until then, operators see “Ask the manager first”.</p>}
        </section>
        <section className="card">
          <h2>Enter a payment</h2>
          <p>The oldest bill is paid off first. This money is not part of the money of a shift.</p>
          <Form action={enterPaymentAction} hidden={{ id: a.id }} submit="Save payment"><div className="fields">
            <Field label="Amount, Rs" name="rupees" numeric /><Field label="Paid by" name="method" empty="Choose" options={Object.entries(PAY_METHODS).map(([value, text]) => ({ value, text }))} />
            <Field label="Cheque or transfer number" name="reference" /><Field label="Paid on" name="paidOn" type="date" value={today} max={today} />
          </div></Form>
        </section>
      </div>

      <section className="card">
        <h2>Bills</h2>
        <Table head={['Bill', 'Up to', 'To pay by', 'Amount', 'Left']} numeric={[3, 4]} empty="No bill has been made yet." rows={[...a.bills].reverse().map((b) => ({
          key: b.id, cells: [<Link key="b" href={`/credit/bill/${b.id}`}>Bill {b.id}</Link>, plainDay(b.upTo), <span key="d" style={{ whiteSpace: 'nowrap' }}>{plainDay(b.dueOn)} {b.late && <Over>Late</Over>}</span>, money(b.rupees), b.left ? money(b.left) : 'Paid'],
        }))} />
      </section>

      <section className="card">
        <h2>Fuel that is not on a bill yet</h2>
        <Table head={['Day', 'Vehicle', 'Slip', 'Fuel', 'Litres', 'Amount']} numeric={[4, 5]} empty="Nothing right now." rows={slips.map((s) => ({ key: s.id, cells: [<span key="d" style={{ whiteSpace: 'nowrap' }}>{plainDay(s.day)}</span>, s.vehicle, s.slipNo, s.fuel, exactLitres(s.litres), s.rupees == null ? 'No price' : money(s.rupees)] }))} />
        {slips.length > 0 && <p className="quiet">A wrong slip is corrected on the <Link href="/sales">Sales and cash</Link> page, with the shift it belongs to. Bills are made on the <Link href="/credit">Credit customers</Link> page.</p>}
      </section>

      <section className="card">
        <h2>Payments</h2>
        {!paid.length ? <p className="quiet">No payments yet.</p> : <ul className="list">{paid.map((p) => (
          <li key={p.id}>
            <div className="line"><span><b>{longDay(p.paidOn)}</b><br /><span className="quiet">Entered by {p.enteredBy}</span></span><span>{PAY_METHODS[p.method]}{p.reference && ` ${p.reference}`}</span><b>{money(p.rupees)}</b></div>
            {(isOwner || dayOf(p.enteredAt) === today) && <Fold title="Take it out" look="link"><Form action={cancelPaymentAction} hidden={{ id: p.id }} submit="Take it out" look="danger"><p>For a payment that was entered wrong, or a cheque that came back. It stays on record.</p><Field label="What went wrong" name="reason" /></Form></Fold>}
          </li>
        ))}</ul>}
      </section>

      <section className="card">
        <h2>Details</h2>
        <div className="folds">
          <Fold title="Change the details" look="link"><Form action={changeCustomerAction} hidden={{ id: a.id }} submit="Save details"><div className="fields"><Field label="Name" name="name" value={a.name} /><Field label="Who to talk to" name="person" value={a.person ?? undefined} /><Field label="Phone" name="phone" value={a.phone ?? undefined} /><Field label="Address for the bill" name="address" value={a.address ?? undefined} /></div></Form></Fold>
          {setsLimit && <Fold title="Change the old balance" look="link"><Form action={oldBalanceAction} hidden={{ id: a.id }} submit="Save old balance"><p>What they owed before this system: {owes(a.oldBalance)}.</p><div className="fields"><Field label="Right amount, Rs" name="oldBalance" numeric /><Field label="What went wrong" name="reason" /></div></Form></Fold>}
          <Form action={customerActiveAction} hidden={{ id: a.id, active: a.active ? 'no' : 'yes' }} submit={a.active ? 'Stop credit' : 'Allow credit again'} look="link" className="" />
        </div>
      </section>
    </>
  );
}
