import Link from 'next/link';
import { notFound } from 'next/navigation';
import { withoutVat } from '@/domain/credit';
import { exactLitres, money, round2 } from '@/domain/numbers';
import { dayOf, longDay, plainDay } from '@/domain/time';
import { findBill, letterhead } from '@/server/accounts';
import { taxInvoiceNeeds } from '@/server/tax-invoices';
import { Field, Form } from '@/ui/form';
import { cents, Invoice } from '@/ui/invoice';
import { Facts, Fold, Table } from '@/ui/parts';
import { PrintButton } from '@/ui/print-button';
import { cancelBillAction, taxInvoiceAction } from '../../../../actions';
import { pageCtx } from '../../../../session';

export const metadata = { title: 'Bill' };

/** K6. The buttons and the bars above it are left out when it is printed. */
export default async function BillPage({ params }: PageProps<'/credit/bill/[id]'>) {
  const ctx = await pageCtx('manageCredit'), id = Number((await params).id), found = Number.isInteger(id) && id > 0 && id < 2 ** 31 ? await findBill(ctx, id) : null;
  if (!found) notFound();
  const { bill, customer, slips } = found, needs = await taxInvoiceNeeds(ctx, customer), top = await letterhead(ctx.sql),
    lines = withoutVat(slips.map((s) => ({ ...s, price: s.price!, rupees: s.rupees! })), 0).lines;
  return (
    <>
      <div className="buttons noprint"><PrintButton>Print or save as PDF</PrintButton><Link className="button secondary" href={`/credit/${customer.id}`}>Back to {customer.name}</Link></div>
      {!top.address && <p className="card noprint">The bill has no address or phone number of the station yet. <span><Link href="/setup">Enter them in Setup</Link></span></p>}
      <article className="card bill tax">
        <Invoice title="BILL" facts={[['Date of Bill', longDay(dayOf(bill.madeAt))], ['Bill No.', String(bill.id)]]} seller={{ name: top.name, address: top.address, phone: top.phone }} buyer={{ name: customer.name, person: customer.person, address: customer.address, phone: customer.phone }} supplied={bill.from === bill.upTo ? longDay(bill.upTo) : `${longDay(bill.from)} to ${longDay(bill.upTo)}`} place={top.supplyPlace} total={bill.rupees}>
          <Table head={['Description of Goods or Services', 'Quantity', 'Unit Price', 'Amount (Rs.)']} numeric={[1, 2, 3]} rows={lines.map((l, i) => ({ key: i, cells: [l.fuel, exactLitres(l.litres), cents(l.price), cents(l.rupees)] }))} />
          <Facts wide items={[
            [<b key="t">Total Amount (Rs.)</b>, <b key="s">{cents(bill.rupees)}</b>],
            ...(bill.left !== bill.rupees ? [[`Paid by ${longDay(dayOf(ctx.now))}`, cents(round2(bill.rupees - bill.left))], ['Left to pay', cents(bill.left)]] as [string, string][] : []),
            ...(bill.left ? [['Please pay by', longDay(bill.dueOn)] as [string, string]] : []),
          ]} />
        </Invoice>
        <h2>Slips on this bill</h2>
        <Table head={['Day', 'Slip', 'Vehicle and receiver', 'Fuel', 'Litres', 'Amount']} numeric={[4, 5]} rows={slips.map((s) => ({
          key: s.id, cells: [<span key="d" style={{ whiteSpace: 'nowrap' }}>{plainDay(s.day)}</span>, s.slipNo, <span key="v">{s.vehicle ?? 'No number plate'}{s.receiver && <><br /><span className="quiet">{s.receiver}</span></>}</span>, s.fuel, exactLitres(s.litres), money(s.rupees!)],
        }))} />
      </article>
      <section className="card noprint">
        <h2>Tax invoice</h2>
        {bill.taxNumber ? <div className="buttons"><Link className="button secondary" href={`/credit/bill/${bill.id}/tax-invoice`}>Open tax invoice {bill.taxNumber}</Link></div> : needs.station.length || needs.customer.length ? <>
          <p>This bill is not a tax invoice. For one, enter these first:</p>
          <ul>{needs.station.length > 0 && <li>The {needs.station.join(' and the ')} of the station, <Link href="/setup">in Setup</Link></li>}{needs.customer.length > 0 && <li>The {needs.customer.join(' and the ')} of {customer.name}, <Link href={`/credit/${customer.id}`}>under Details</Link></li>}</ul>
        </> : <><p>This bill is not a tax invoice. Make one when {customer.name} asks for it. It shows the VAT that is already in the price.</p><Form action={taxInvoiceAction} hidden={{ id: bill.id }} submit="Make a tax invoice" look="secondary"><Field label="Date of invoice" name="day" type="date" value={bill.upTo} /></Form></>}
      </section>
      <div className="noprint"><Fold title="This bill is wrong" look="link"><Form action={cancelBillAction} hidden={{ id: bill.id }} submit="Take the bill out" look="danger"><p>A bill can’t be changed. Take it out, correct what is wrong, and make a new one. Payments of the customer stay as they are.</p><Field label="What went wrong" name="reason" /></Form></Fold></div>
    </>
  );
}
