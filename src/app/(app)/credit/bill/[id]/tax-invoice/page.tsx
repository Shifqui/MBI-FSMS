import Link from 'next/link';
import { notFound } from 'next/navigation';
import { inWords } from '@/domain/credit';
import { exactLitres } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { taxInvoiceOf } from '@/server/tax-invoices';
import { Field, Form } from '@/ui/form';
import { Facts, Fold, Table } from '@/ui/parts';
import { PrintButton } from '@/ui/print-button';
import { cancelTaxInvoiceAction } from '../../../../../actions';
import { pageCtx } from '../../../../../session';

export const metadata = { title: 'Tax invoice' };

// The form of the tax office, in the order of the station's own tax invoices: dates as MM/DD/YYYY, and rupees with 2 decimals
const date = (day: string) => `${day.slice(5, 7)}/${day.slice(8)}/${day.slice(0, 4)}`;
const cents = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const Party = ({ who, name, address, phone, vatNo }: { who: string; name: string; address: string; phone: string | null; vatNo: string }) => (
  <div><p><b>{who}’s TIN:</b> {vatNo}</p><p><b>{who}’s Name:</b> {name}</p><p><b>Address:</b> {address}</p>{phone && <p><b>Telephone No.:</b> {phone}</p>}</div>
);

/** K15 */
export default async function TaxInvoicePage({ params }: PageProps<'/credit/bill/[id]/tax-invoice'>) {
  const ctx = await pageCtx('manageCredit'), id = Number((await params).id), t = Number.isInteger(id) && id > 0 && id < 2 ** 31 ? await taxInvoiceOf(ctx, id) : null;
  if (!t) notFound();
  return (
    <>
      <div className="buttons noprint">{!t.cancelled && <PrintButton>Print or save as PDF</PrintButton>}<Link className="button secondary" href={t.cancelled ? `/credit/${t.customerId}` : `/credit/bill/${t.billId}`}>{t.cancelled ? 'Back to the customer' : `Back to bill ${t.billId}`}</Link></div>
      {t.cancelled && <p className="card warn">Cancelled by {t.cancelled.by}: {t.cancelled.reason}</p>}
      <article className="card bill tax">
        <h1>TAX INVOICE{t.cancelled && ' (CANCELLED)'}</h1>
        <div className="sides"><p><b>Date of Invoice:</b> {date(t.day)}</p><p><b>Tax Invoice No.:</b> {t.number}</p></div>
        <div className="sides"><Party who="Supplier" {...t.seller} /><Party who="Purchaser" {...t.buyer} /></div>
        <div className="sides"><p><b>Date of Supply:</b> {t.from === t.to ? date(t.to) : `${date(t.from)} - ${date(t.to)}`}</p><p>{t.place && <><b>Place of Supply:</b> {t.place}</>}</p></div>
        <Table head={['Reference', 'Description of Goods or Services', 'Quantity', 'Unit Price', 'Amount Excluding VAT (Rs.)']} numeric={[2, 3, 4]} rows={t.sums.lines.map((l, i) => ({ key: i, cells: [`Bill ${t.billId}`, l.fuel, exactLitres(l.litres), cents(l.price), cents(l.rupees)] }))} />
        <Facts wide items={[
          ['Total Value of Supply', cents(t.sums.net)], ['VAT Rate', `${t.vatPercent}%`], ['VAT Amount (Total Value of Supply @ VAT Rate)', cents(t.sums.vat)],
          [<b key="t">Total Amount including VAT (Rs.)</b>, <b key="v">{cents(t.sums.total)}</b>],
        ]} />
        <p><b>Total Amount in Words:</b> {inWords(t.sums.total)}</p>
        <p className="sign">Authorized Signatory</p>
      </article>
      {!t.cancelled && (can(ctx.user.role, 'approve')
        ? <div className="noprint"><Fold title="This tax invoice is wrong" look="link"><Form action={cancelTaxInvoiceAction} hidden={{ id: t.id }} submit="Cancel the tax invoice" look="danger"><p>It stays on record as cancelled, and its number is not used again. If the customer has it already, ask your accountant what to give them.</p><Field label="What went wrong" name="reason" /></Form></Fold></div>
        : <p className="quiet noprint">Only the owner can cancel a tax invoice.</p>)}
    </>
  );
}
