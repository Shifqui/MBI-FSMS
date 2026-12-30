import type { ReactNode } from 'react';
import { inWords } from '@/domain/credit';

/** Rupees with 2 decimals, as on the station's own invoices */
export const cents = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Party = { name: string; person?: string | null; address: string | null; phone: string | null; vatNo?: string };
const Side = ({ who, name, person, address, phone, vatNo }: Party & { who: string }) => (
  <div>{vatNo && <p><b>{who}’s TIN:</b> {vatNo}</p>}<p><b>{who}’s Name:</b> {name}</p>{person && <p><b>Contact:</b> {person}</p>}{address && <p><b>Address:</b> {address}</p>}{phone && <p><b>Telephone No.:</b> {phone}</p>}</div>
);

/** The layout of the station's own tax invoices, for a tax invoice (K15) and for a bill (K12). facts: the date and the number. children: the lines and the sums. */
export function Invoice({ title, facts, seller, buyer, supplied, place, total, children }: { title: string; facts: [[string, string], [string, string]]; seller: Party; buyer: Party; supplied: string; place: string | null; total: number; children: ReactNode }) {
  return (
    <>
      <h1>{title}</h1>
      <div className="sides">{facts.map(([k, v]) => <p key={k}><b>{k}:</b> {v}</p>)}</div>
      <div className="sides"><Side who="Supplier" {...seller} /><Side who="Purchaser" {...buyer} /></div>
      <div className="sides"><p><b>Date of Supply:</b> {supplied}</p><p>{place && <><b>Place of Supply:</b> {place}</>}</p></div>
      {children}
      <p><b>Total Amount in Words:</b> {inWords(total)}</p>
      <p className="sign">Authorized Signatory</p>
    </>
  );
}
