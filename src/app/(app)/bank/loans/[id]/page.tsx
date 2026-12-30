import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PAY_METHODS } from '@/domain/credit';
import { money } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { longDay, plainDay } from '@/domain/time';
import { howPaid, listBanks } from '@/server/banks';
import { findLender, loanAccount } from '@/server/loans';
import { AmountAndDay, BankField, TakeOut } from '@/ui/bank';
import { Over } from '@/ui/credit';
import { Field, Form } from '@/ui/form';
import { Facts, Fold } from '@/ui/parts';
import { cancelLoanMoveAction, changeLenderAction, loanMoveAction } from '../../../../actions';
import { pageCtx } from '../../../../session';

export const metadata = { title: 'Loan' };

export default async function LenderPage({ params }: PageProps<'/bank/loans/[id]'>) {
  const ctx = await pageCtx('manageLoans'), id = Number((await params).id), l = Number.isInteger(id) && id > 0 && id < 2 ** 31 ? await findLender(ctx, id) : null;
  if (!l) notFound();
  const banks = await listBanks(ctx.sql), isOwner = can(ctx.user.role, 'approve'), moves = [...l.moves].reverse();
  return (
    <>
      <div className="head"><h1>{loanAccount(l.name)}</h1><p className="quiet">{l.phone ?? 'No phone number yet'}</p></div>
      <div className="grid">
        <section className="card">
          <div><p className="quiet">The station owes</p><p className="hero">{money(l.owed)}</p></div>
          {l.late > 0 && <div><Over>{money(l.late)} is late</Over></div>}
          <Facts wide items={[...(l.oldBalance ? [['Left from before the system', money(l.oldLeft)] as [string, string]] : []), ['Next to pay back by', l.nextDue ? longDay(l.nextDue) : 'No date'],]} />
        </section>
        <section className="card">
          <h2>Borrowed or paid back</h2>
          <Form action={loanMoveAction} hidden={{ lenderId: l.id }} submit="Save"><div className="fields">
            <Field label="What happened" name="kind" empty="Choose" options={[{ value: 'borrowed', text: 'The station borrowed money' }, { value: 'repaid', text: 'The station paid money back' }]} /><AmountAndDay ctx={ctx} />
            <Field label="Paid by" name="method" empty="Choose" options={(['cash', 'cheque', 'bank'] as const).map((value) => ({ value, text: PAY_METHODS[value] }))} /><BankField banks={banks} hint="Not needed for cash" /><Field label="Cheque or transfer number" name="reference" />
            <Field label="To pay back by" name="dueOn" type="date" hint="Only for borrowed money, if a day is agreed" /><Field label="Note" name="note" />
          </div></Form>
          <p className="quiet">Cash counts in the cash in hand by itself.</p>
        </section>
      </div>
      <section className="card">
        <h2>Everything on this account</h2>
        {!moves.length && !l.oldBalance && <p className="quiet">Nothing yet.</p>}
        <ul className="list">
          {moves.map((m) => (
            <li key={m.id}>
              <div className="line"><span><b>{longDay(m.day)}, {m.kind === 'borrowed' ? 'borrowed' : 'paid back'}</b>{m.note && <><br />{m.note}</>}<br /><span className="quiet">{howPaid(m)}. Entered by {m.enteredBy}</span></span>
                {m.kind === 'borrowed' && <span>{m.left ? `${money(m.left)} left` : 'Paid back'}{m.left > 0 && m.dueOn && `, by ${plainDay(m.dueOn)}`} {m.late && <Over>Late</Over>}</span>}<span className="quiet">Owed after it: {money(m.balance)}</span><b>{money(m.kind === 'borrowed' ? m.rupees : -m.rupees)}</b></div>
              <TakeOut ctx={ctx} entry={m} action={cancelLoanMoveAction} />
            </li>
          ))}
          {l.oldBalance > 0 && <li><div className="line"><span><b>From before the system</b></span><b>{money(l.oldBalance)}</b></div></li>}
        </ul>
        <p className="quiet">What is paid back comes off the oldest loan first.</p>
      </section>
      <section className="card"><Fold title="Change the details" look="link"><Form action={changeLenderAction} hidden={{ id: l.id }} submit="Save details"><div className="fields"><Field label="Name" name="name" value={l.name} /><Field label="Phone" name="phone" value={l.phone ?? undefined} />{isOwner && <Field label="Owed from before the system, Rs" name="oldBalance" numeric value={l.oldBalance || undefined} />}</div></Form></Fold></section>
      <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/bank/loans">Back to the loans</Link>
    </>
  );
}
