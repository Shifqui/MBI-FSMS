import Link from 'next/link';
import { notFound } from 'next/navigation';
import { exactLitres } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { taxInvoiceOf } from '@/server/tax-invoices';
import { Field, Form } from '@/ui/form';
import { cents, Invoice } from '@/ui/invoice';
import { Facts, Fold, Table } from '@/ui/parts';
import { PrintButton } from '@/ui/print-button';
import { cancelTaxInvoiceAction } from '../../../../../actions';
import { pageCtx } from '../../../../../session';

export const metadata = { title: 'Tax invoice' };

// The tax office asks for dates as MM/DD/YYYY
const date = (day: string) => `${day.slice(5, 7)}/${day.slice(8)}/${day.slice(0, 4)}`;

/** K15 */
export default async function TaxInvoicePage({ params }: PageProps<'/credit/bill/[id]/tax-invoice'>) {
  const ctx = await pageCtx('manageCredit'), id = Number((await params).id), t = Number.isInteger(id) && id > 0 && id < 2 ** 31 ? await taxInvoiceOf(ctx, id) : null;
  if (!t) notFound();
  return (
    <>
      <div className="buttons noprint">{!t.cancelled && <PrintButton>Print or save as PDF</PrintButton>}<Link className="button secondary" href={t.cancelled ? `/credit/${t.customerId}` : `/credit/bill/${t.billId}`}>{t.cancelled ? 'Back to the customer' : `Back to bill ${t.billId}`}</Link></div>
      {t.cancelled && <p className="card warn">Cancelled by {t.cancelled.by}: {t.cancelled.reason}</p>}
      <article className="card bill tax">
        <Invoice title={`TAX INVOICE${t.cancelled ? ' (CANCELLED)' : ''}`} facts={[['Date of Invoice', date(t.day)], ['Tax Invoice No.', t.number]]} seller={t.seller} buyer={t.buyer}
          supplied={t.from === t.to ? date(t.to) : `${date(t.from)} - ${date(t.to)}`} place={t.place} total={t.sums.total}>
          <Table head={['Reference', 'Description of Goods or Services', 'Quantity', 'Unit Price', 'Amount Excluding VAT (Rs.)']} numeric={[2, 3, 4]} rows={t.sums.lines.map((l, i) => ({ key: i, cells: [`Bill ${t.billId}`, l.fuel, exactLitres(l.litres), cents(l.price), cents(l.rupees)] }))} />
          <Facts wide items={[
            ['Total Value of Supply', cents(t.sums.net)], ['VAT Rate', `${t.vatPercent}%`], ['VAT Amount (Total Value of Supply @ VAT Rate)', cents(t.sums.vat)],
            [<b key="t">Total Amount including VAT (Rs.)</b>, <b key="v">{cents(t.sums.total)}</b>],
          ]} />
        </Invoice>
      </article>
      {!t.cancelled && (can(ctx.user.role, 'approve')
        ? <div className="noprint"><Fold title="This tax invoice is wrong" look="link"><Form action={cancelTaxInvoiceAction} hidden={{ id: t.id }} submit="Cancel the tax invoice" look="danger"><p>It stays on record as cancelled, and its number is not used again. If the customer has it already, ask your accountant what to give them.</p><Field label="What went wrong" name="reason" /></Form></Fold></div>
        : <p className="quiet noprint">Only the owner can cancel a tax invoice.</p>)}
    </>
  );
}
