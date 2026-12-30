import Link from 'next/link';
import { count, money, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { addDays, longDay, plainDay } from '@/domain/time';
import { accounts } from '@/server/accounts';
import { getSettings } from '@/server/settings';
import { unbilledSlips } from '@/server/slips';
import { lastClosedDay } from '@/server/station';
import { Approvals } from '@/ui/approvals';
import { Over, owes } from '@/ui/credit';
import { Field, Form } from '@/ui/form';
import { Facts, Fold, Table } from '@/ui/parts';
import { addCustomerAction, makeBillsAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Credit customers' };

export default async function Credit() {
  const ctx = await pageCtx('manageCredit'), list = await accounts(ctx), last = await lastClosedDay(ctx.sql), { billDueDays } = await getSettings(ctx.sql), setsLimit = can(ctx.user.role, 'setCreditLimit');
  const total = (of: (a: (typeof list)[number]) => number) => round2(list.reduce((a, x) => a + of(x), 0)), waiting = list.filter((a) => a.notBilled > 0);
  const bills = list.flatMap((a) => a.bills.filter((b) => b.left > 0).map((b) => ({ ...b, customer: a.name }))).sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id - b.id);
  // K6: bills are asked for when the last month that is closed to its end still has slips without one
  const ended = last && (addDays(last.day, 1).endsWith('-01') ? last.day : addDays(`${last.day.slice(0, 7)}-01`, -1)), oldest = (await unbilledSlips(ctx.sql))[0]?.day, due = !!ended && !!oldest && oldest <= ended;
  const form = last && <Form action={makeBillsAction} submit="Make bills"><div className="fields">
    <Field label="Customer" name="customerId" empty="All customers" options={waiting.map((a) => ({ value: a.id, text: `${a.name}, ${money(a.notBilled)}` }))} /><Field label="Up to the end of" name="upTo" type="date" value={due ? ended : last.day} max={last.day} hint={`${longDay(last.day)} is the last closed day.`} />
  </div></Form>;
  return (
    <>
      <div className="head"><h1>Credit customers</h1></div>
      <Approvals ctx={ctx} />
      <section className="card">
        <Facts wide items={[[<b key="t">Owed to the station</b>, money(total((a) => Math.max(0, a.owed)))], ['Late, on bills past their date', total((a) => a.late) ? <Over key="l">{money(total((a) => a.late))}</Over> : money(0)], ['Not on a bill yet', money(total((a) => a.notBilled))]]} />
        <div className="buttons"><Link className="button secondary" href="/readings/credit">Enter a credit slip</Link></div>
      </section>

      <section className="card">
        <h2>Customers</h2>
        <Table head={['Customer', 'Owes', 'Credit limit', 'Late']} numeric={[1, 2, 3]} empty="No customers yet. Add the first one below." rows={list.map((a) => ({
          key: a.id, cells: [<span key="n"><Link href={`/credit/${a.id}`}><b>{a.name}</b></Link>{!a.active && <> <span className="tag agreed">Credit stopped</span></>}{a.over && <> <Over>Over the limit</Over></>}</span>, owes(a.owed), a.limit == null ? 'Not set yet' : money(a.limit), a.late ? money(a.late) : ''],
        }))} />
        {list.some((a) => a.active && a.limit == null) && <p className="quiet">{setsLimit ? 'Open a customer to set the credit limit.' : 'The owner sets the credit limit.'} Until then, operators see “Ask the manager first”.</p>}
        <Fold title="Add a customer"><Form action={addCustomerAction} submit="Add customer"><div className="fields">
          <Field label="Name" name="name" hint="The company, office or person" /><Field label="Who to talk to" name="person" /><Field label="Phone" name="phone" /><Field label="Address for the bill" name="address" />
          <Field label="Already owes, Rs" name="oldBalance" numeric hint="From before this system. Leave empty if nothing." />{setsLimit && <Field label="Credit limit, Rs" name="limit" numeric hint="The most they may owe" />}
        </div></Form></Fold>
      </section>

      <section className="card">
        <h2>Make bills</h2>
        {!waiting.length ? <p className="quiet">All fuel given on credit is on a bill already.</p> : !last ? <p className="quiet">Bills can be made once a day is closed.</p> : <>
          <p>Each customer gets one bill with every slip that is not on a bill yet, up to the day you choose. It is to be paid within {count(billDueDays, 'days')}.</p>
          {due ? form : <><p className="quiet">This month’s bills are made once its last day is closed.</p><Fold title="Make bills before the month ends" look="link">{form}</Fold></>}
        </>}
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
