import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PAY_METHODS } from '@/domain/credit';
import { count, money, round2 } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { longDay, monthName } from '@/domain/time';
import { letterhead } from '@/server/accounts';
import { findSalarySlip } from '@/server/salaries';
import { Facts } from '@/ui/parts';
import { PrintButton } from '@/ui/print-button';
import { baseText, workText } from '@/ui/staff';
import { pageCtx } from '../../../../../session';

export const metadata = { title: 'Salary slip' };

/** W13. The buttons and the bars above it are left out when it is printed. */
export default async function SlipPage({ params }: PageProps<'/staff/salaries/slip/[id]'>) {
  const ctx = await pageCtx('seeOwnWork'), id = Number((await params).id), l = Number.isInteger(id) && id > 0 && id < 2 ** 31 ? await findSalarySlip(ctx, id) : null;
  if (!l) notFound();
  const top = await letterhead(ctx.sql), manages = can(ctx.user.role, 'manageStaff');
  const line = (name: string, v: number): [string, string] => [name, money(v)];
  return (
    <>
      <div className="buttons noprint"><PrintButton>Print or save as PDF</PrintButton><Link className="button secondary" href={manages ? `/staff/salaries?month=${l.month}` : '/my'}>Back</Link></div>
      {!l.approved && <p className="warn noprint">The owner has not approved this salary yet.</p>}
      <article className="card bill">
        <div className="line"><div><h1>{top.name}</h1>{top.address && <p>{top.address}</p>}{top.phone && <p>{top.phone}</p>}</div><div><h2>Salary slip</h2><p>{monthName(l.month)}</p></div></div>
        <div className="rule"><p><b>{l.name}</b></p><p>{l.job}</p>{l.epfNo && <p>EPF number {l.epfNo}</p>}<p>{workText(l, l.kind === 'shift')}</p></div>
        <Facts wide items={[
          line(baseText(l), l.base), ...(l.allowance ? [line('Allowance', l.allowance)] : []), ...(l.cover ? [line(`Covered ${count(l.coverDays, 'days')} for someone`, l.cover)] : []), ...(l.dayAllowance ? [line(`Refreshments, ${count(l.presentDays, 'days')} at ${money(l.dayRate)}`, l.dayAllowance)] : []), ...(l.overtime ? [line(`Overtime, ${count(l.overtimeHours, 'hours')} at ${money(l.overtimeRate)}`, l.overtime)] : []),
          ...l.extras.map((x) => line(x.reason, x.rupees)), ...(l.epfStaff ? [line('EPF, taken off', -l.epfStaff)] : []), ...(l.short ? [line(l.short > 0 ? 'Money short at the pumps, taken off' : 'Money short at the pumps, given back', -l.short)] : []), ...(l.advance ? [line('Salary advance, taken off', -l.advance)] : []),
          [<b key="p">{l.payment ? 'Paid' : 'To pay'}</b>, <b key="v">{money(l.net)}</b>],
        ]} />
        {l.payment && <p>{PAY_METHODS[l.payment.method]}{l.payment.reference && ` ${l.payment.reference}`}, {longDay(l.payment.paidOn)}</p>}
        {l.dayRate > 0 && !l.dayAllowance && l.presentDays > 0 && <p className="quiet">Refreshments for {count(l.presentDays, 'days')}, {money(round2(l.dayRate * l.presentDays))}, were given in cash on the day.</p>}
        {l.epfBase > 0 && <p className="quiet">On top of this, the station pays {money(l.epfStation)} to EPF and {money(l.etf)} to ETF for {l.name}.</p>}
      </article>
    </>
  );
}
