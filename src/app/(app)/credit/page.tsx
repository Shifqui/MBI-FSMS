import Link from 'next/link';
import { count, money, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { plainDay } from '@/domain/time';
import { accounts } from '@/server/accounts';
import { takingPlaces, unpaidSameDay } from '@/server/slips';
import { Over, owes, UnpaidList } from '@/ui/credit';
import { Field, Form } from '@/ui/form';
import { Facts, Fold, Table } from '@/ui/parts';
import { addCustomerAction, makeBillsAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Credit customers' };

export default async function Credit() {
  const ctx = await pageCtx('manageCredit'), list = await accounts(ctx), setsLimit = can(ctx.user.role, 'setCreditLimit'), unpaid = await unpaidSameDay(ctx.sql), into = unpaid.length ? await takingPlaces(ctx) : [];
  const total = (of: (a: (typeof list)[number]) => number) => round2(list.reduce((a, x) => a + of(x), 0)), due = list.filter((a) => a.billUpTo);
  const bills = list.flatMap((a) => a.bills.filter((b) => b.left > 0).map((b) => ({ ...b, customer: a.name }))).sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id - b.id);
  return (
    <>
      <div className="head"><h1>Credit customers</h1></div>
      <section className="card">
        <Facts wide items={[[<b key="t">Owed to the station</b>, money(total((a) => Math.max(0, a.owed)))], ['Late, on bills past their date', total((a) => a.late) ? <Over key="l">{money(total((a) => a.late))}</Over> : money(0)], ['Not on a bill yet', money(total((a) => a.notBilled))]]} />
        <div className="buttons"><Link className="button secondary" href="/readings/credit">Enter fuel on credit</Link></div>
      </section>

      {unpaid.length > 0 && <section className="card">
        <h2>Still have to pay today</h2>
        <p>They are not on an account. The day can’t be closed until they have paid, or are put on one.</p>
        <UnpaidList slips={unpaid} places={into} customers={list.filter((a) => a.active).map((a) => ({ id: a.id, name: a.name }))} />
      </section>}

      <section className="card">
        <h2>Customers</h2>
        <Table head={['Customer', 'Owes', 'Credit limit', 'Late', 'Days to pay']} numeric={[1, 2, 3, 4]} empty="No customers yet. Add the first one below." rows={list.map((a) => ({
          key: a.id, cells: [<span key="n"><Link href={`/credit/${a.id}`}><b>{a.name}</b></Link>{!a.active && <> <span className="tag agreed">Credit stopped</span></>}{a.over && <> <Over>Over the limit</Over></>}</span>, owes(a.owed), a.limit == null ? 'Not set yet' : money(a.limit), a.late ? money(a.late) : '', a.payDays],
        }))} />
        {list.some((a) => a.active && a.limit == null) && <p className="quiet">{setsLimit ? 'Open a customer to set the credit limit.' : 'The owner sets the credit limit.'} Until then, operators see “Ask the manager first”.</p>}
        <Fold title="Add a customer"><Form action={addCustomerAction} submit="Add customer"><div className="fields">
          <Field label="Name" name="name" hint="The company, office or person" /><Field label="Who to talk to" name="person" /><Field label="Phone" name="phone" /><Field label="Address for the bill" name="address" />
          <Field label="Days to pay" name="payDays" numeric value={30} hint="Usually 7, 15 or 30" /><Field label="VAT number" name="vatNo" hint="Only for customers who want a tax invoice" />
          <Field label="Already owes, Rs" name="oldBalance" numeric hint="From before this system. Leave empty if nothing." />{setsLimit && <Field label="Credit limit, Rs" name="limit" numeric hint="The most they may owe" />}
        </div></Form></Fold>
      </section>

      <section className="card">
        <h2>Time for a bill</h2>
        {!due.length ? <p className="quiet">No customer needs a bill now. To make one earlier, open the customer.</p> : <>
          <Table head={['Customer', 'Up to', 'Amount', 'Days to pay']} numeric={[2, 3]} rows={due.map((a) => ({ key: a.id, cells: [<Link key="n" href={`/credit/${a.id}`}>{a.name}</Link>, plainDay(a.billUpTo!), money(round2(a.open.filter((s) => s.day <= a.billUpTo!).reduce((x, s) => x + s.left, 0))), a.payDays] }))} />
          <Form action={makeBillsAction} submit={due.length === 1 ? 'Make the bill' : `Make ${count(due.length, 'bills')}`} />
        </>}
        <p className="quiet">A customer with 7 or 15 days gets a bill after that many days. Customers with a month get theirs when the month is over.</p>
      </section>

      <section className="card">
        <h2>Bills to be paid</h2>
        <Table head={['Bill', 'Customer', 'To pay by', 'Amount', 'Left']} numeric={[3, 4]} empty="No bill is waiting for its money." rows={bills.map((b) => ({
          key: b.id, cells: [<Link key="b" href={`/credit/bill/${b.id}`}>Bill {b.id}</Link>, <Link key="c" href={`/credit/${b.customerId}`}>{b.customer}</Link>, <span key="d" style={{ whiteSpace: 'nowrap' }}>{plainDay(b.dueOn)} {b.late && <Over>Late</Over>}</span>, money(b.rupees), money(b.left)],
        }))} />
      </section>
    </>
  );
}
