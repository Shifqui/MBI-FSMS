import Link from 'next/link';
import { money, round2 } from '@/domain/numbers';
import { plainDay } from '@/domain/time';
import { listLenders, loanAccount, owedToLenders } from '@/server/loans';
import { Over } from '@/ui/credit';
import { Field, Form } from '@/ui/form';
import { Facts, Fold, Table } from '@/ui/parts';
import { addLenderAction } from '../../../actions';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Loans' };

/** E13 */
export default async function Loans() {
  const ctx = await pageCtx('manageLoans'), list = await listLenders(ctx), late = round2(list.reduce((a, l) => a + l.late, 0));
  return (
    <>
      <div className="head"><h1>Loans</h1><p className="quiet">In the books: current liabilities, short-term borrowings</p></div>
      <section className="card"><Facts wide items={[[<b key="t">The station owes</b>, money(owedToLenders(list))], ['Past the day it was to be paid back', late ? <Over key="l">{money(late)}</Over> : money(0)]]} /></section>
      <section className="card">
        <h2>Who lent money</h2>
        <Table head={['Account', 'Owed', 'To pay back by']} numeric={[1]} empty="Nobody yet." rows={list.map((l) => ({
          key: l.id, cells: [<Link key="n" href={`/bank/loans/${l.id}`}><b>{loanAccount(l.name)}</b></Link>, money(l.owed), <span key="d" style={{ whiteSpace: 'nowrap' }}>{l.nextDue ? plainDay(l.nextDue) : ''} {l.late > 0 && <Over>Late</Over>}</span>],
        }))} />
        <Fold title="Add a lender"><Form action={addLenderAction} submit="Add lender"><div className="fields"><Field label="Name" name="name" /><Field label="Phone" name="phone" /><Field label="Already owed to them, Rs" name="oldBalance" numeric hint="From before this system. Leave empty if nothing." /></div></Form></Fold>
      </section>
      <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/bank">Back to Cash and bank</Link>
    </>
  );
}
