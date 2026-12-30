import Link from 'next/link';
import { notFound } from 'next/navigation';
import { exactLitres } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { dayOf } from '@/domain/time';
import { taxInvoiceOf } from '@/server/tax-invoices';
import { Field, Form } from '@/ui/form';
import { Facts, Fold, Table } from '@/ui/parts';
import { PrintButton } from '@/ui/print-button';
import { cancelTaxInvoiceAction } from '../../../../../actions';
import { pageCtx } from '../../../../../session';

export const metadata = { title: 'Tax invoice' };

// The form of the tax office: dates as MM/DD/YYYY, and rupees with 2 decimals
const date = (day: string) => `${day.slice(5, 7)}/${day.slice(8)}/${day.slice(0, 4)}`;
const cents = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** K15 */
export default async function TaxInvoicePage({ params }: PageProps<'/credit/bill/[id]/tax-invoice'>) {
  const ctx = await pageCtx('manageCredit'), id = Number((await params).id), t = Number.isInteger(id) && id > 0 && id < 2 ** 31 ? await taxInvoiceOf(ctx, id) : null;
  if (!t) notFound();
  return (
    <>
      <div className="buttons noprint">{!t.cancelled && <PrintButton>Print or save as PDF</PrintButton>}<Link className="button secondary" href={t.cancelled ? `/credit/${t.customerId}` : `/credit/bill/${t.billId}`}>{t.cancelled ? 'Back to the customer' : `Back to bill ${t.billId}`}</Link></div>
      {t.cancelled && <p className="card warn">Cancelled by {t.cancelled.by}: {t.cancelled.reason}</p>}
      <article className="card bill">
        <h1 style={{ textAlign: 'center' }}>TAX INVOICE{t.cancelled && ' (CANCELLED)'}</h1>
        <div className="grid">
          <div><p className="quiet">Supplier</p><p><b>{t.seller.name}</b></p><p>{t.seller.address}</p>{t.seller.phone && <p>{t.seller.phone}</p>}<p>TIN: {t.seller.vatNo}</p></div>
          <div><p className="quiet">Purchaser</p><p><b>{t.buyer.name}</b></p><p>{t.buyer.address}</p><p>TIN: {t.buyer.vatNo}</p></div>
        </div>
        <Facts wide items={[['Tax invoice no.', <b key="n">{t.number}</b>], ['Date of invoice', date(dayOf(t.madeAt))], ['Date of supply', t.from === t.to ? date(t.to) : `${date(t.from)} to ${date(t.to)}`]]} />
        <Table head={['Description', 'Quantity', 'Unit price without VAT, Rs', 'Amount without VAT, Rs']} numeric={[1, 2, 3]} rows={t.sums.lines.map((l, i) => ({ key: i, cells: [l.fuel, exactLitres(l.litres), cents(l.price), cents(l.rupees)] }))} />
        <Facts wide items={[['Total value of supply', `Rs ${cents(t.sums.net)}`], [`VAT, ${t.vatPercent}%`, `Rs ${cents(t.sums.vat)}`], [<b key="t">Total amount including VAT</b>, <b key="v">Rs {cents(t.sums.total)}</b>]]} />
        <p className="quiet">For the fuel on bill {t.billId}</p>
      </article>
      {!t.cancelled && (can(ctx.user.role, 'approve')
        ? <div className="noprint"><Fold title="This tax invoice is wrong" look="link"><Form action={cancelTaxInvoiceAction} hidden={{ id: t.id }} submit="Cancel the tax invoice" look="danger"><p>It stays on record as cancelled, and its number is not used again. If the customer has it already, ask your accountant what to give them.</p><Field label="What went wrong" name="reason" /></Form></Fold></div>
        : <p className="quiet noprint">Only the owner can cancel a tax invoice.</p>)}
    </>
  );
}
