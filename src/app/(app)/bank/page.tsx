import Link from 'next/link';
import { CASH_KINDS, goesOut, type CashDay } from '@/domain/cash';
import { SUPPLIER } from '@/domain/defaults';
import { count, difference, money } from '@/domain/numbers';
import { dayOf, longDay, plainDay } from '@/domain/time';
import { listBanks } from '@/server/banks';
import { cardsNow, cashMoves, cashNow, countDays, fuelAccount, LOOK_BACK, WAYS } from '@/server/cash';
import { listLenders, owedToLenders } from '@/server/loans';
import { getSettings } from '@/server/settings';
import { AmountAndDay, BankField, TakeOut } from '@/ui/bank';
import { Over } from '@/ui/credit';
import { Field, Form, Tick } from '@/ui/form';
import { Out } from '@/ui/money';
import { Facts, Fold, Table, Warning } from '@/ui/parts';
import { addBankAction, cancelCardReceiptAction, cancelCountAction, cancelMoveAction, cancelSupplierPaymentAction, cardReceiptAction, cashMoveAction, changeBankAction, countCashAction, supplierPaymentAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Cash and bank' };

const day = (d: string) => <span style={{ whiteSpace: 'nowrap' }}>{plainDay(d)}</span>;
/** The lines of one day, with a minus for what went out */
const linesOf = (d: CashDay) => d.lines.map((l) => [CASH_KINDS[l.kind], money(goesOut(l.kind) ? -l.rupees : l.rupees)] as [string, string]);

/** E7 to E13 */
export default async function CashAndBank() {
  const ctx = await pageCtx('manageBank'), today = dayOf(ctx.now), cash = await cashNow(ctx), cards = await cardsNow(ctx), banks = await listBanks(ctx.sql), days = await countDays(ctx.sql), moves = await cashMoves(ctx), fuel = await fuelAccount(ctx), lenders = await listLenders(ctx), { moneyLimit, cardDays, cashBankDays } = await getSettings(ctx.sql);
  const deposits = moves.filter((m) => m.kind === 'deposit'), others = moves.filter((m) => m.kind !== 'deposit'), usable = banks.some((b) => b.active), noBank = <p className="quiet">Add the banks of the station first, at the end of this page.</p>, lateLoans = lenders.filter((l) => l.late);
  const now = cash?.book[0]?.day === today ? cash.book[0] : null;
  const countForm = days && <Form action={countCashAction} submit="Save my count"><div className="fields"><Field label="At the end of" name="day" type="date" value={cash ? days.last : days.first} max={days.last} /><Field label="Cash counted, Rs" name="rupees" numeric />{cash && <Field label="Note" name="note" hint={`Needed when it is short or over by more than ${money(moneyLimit)}`} />}</div></Form>;
  return (
    <>
      <div className="head"><h1>Cash and bank</h1></div>
      {!cash ? <section className="card">
        <h2>Count the cash to start</h2>
        <p>Enter how much cash the station had at the end of one day. From then on, the system adds what comes in, takes off what goes out, and shows what should be there. The change money for the pumps is left out.</p>
        {countForm || <p>Enter the starting figures on the <Link href="/setup">Setup</Link> page first.</p>}
      </section> : <div className="grid">
        <section className="card">
          <div><p className="quiet">Cash in hand</p><p className="hero">{money(cash.inHand)}</p></div>
          {cash.inHand < 0 && <p className="warn"><Warning />More cash has gone out than came in. Something is not entered yet.</p>}
          {cash.late && <p className="warn"><Warning /><span>{money(cash.late.rupees)} is there since {plainDay(cash.late.from)} or before. Cash goes to the bank {cashBankDays === 0 ? 'on the same day' : cashBankDays === 1 ? 'on the same day or the next' : `within ${count(cashBankDays, 'days')}`}.</span></p>}
          <Facts wide items={[...(now ? [['At the start of today', money(now.opening)] as [string, string], ...linesOf(now)] : [['Nothing has moved today', ''] as [string, string]]), ...(cash.uncounted ? [['From operators, not counted yet', money(cash.uncounted)] as [string, string]] : [])]} />
          <p className="quiet">Last counted for {plainDay(cash.counts[0].day)}, by {cash.counts[0].enteredBy}. Without the change money for the pumps.</p>
        </section>
        <section className="card">
          <h2>Take cash to the bank</h2>
          {!usable ? noBank : <Form action={cashMoveAction} hidden={{ kind: 'deposit' }} submit="Save deposit"><div className="fields">
            <AmountAndDay ctx={ctx} /><BankField banks={banks} />
            <Field label="How" name="way" empty="Choose" options={Object.entries(WAYS).map(([value, text]) => ({ value, text }))} /><Field label="Number on the slip or receipt" name="reference" />
          </div></Form>}
        </section>
      </div>}

      {cards && <section className="card">
        <div className="line"><h2>Card money on its way</h2><b>{money(Math.max(0, cards.waiting))}</b></div>
        {cards.waiting < 0 && <p className="warn"><Warning />{money(-cards.waiting)} more reached the bank than the card totals of the shifts say. Check the card totals on the Sales and cash page.</p>}
        {cards.late > 0 && <p className="warn"><Warning /><span>{money(cards.late)} should be at the bank by now. It takes up to {count(cardDays, 'days')}, without weekends and holidays. If all of it came, the rest may be the bank’s charge or a card total that was typed wrong.</span></p>}
        {cards.days.length > 0 && <Table head={['Taken on', 'Still on its way', '']} numeric={[1]} rows={cards.days.map((d) => ({ key: d.day, cells: [day(d.day), money(d.rupees), d.late ? <Over key="l">Late</Over> : ''] }))} />}
        {!usable ? noBank : <Fold title="Card money reached the bank"><Form action={cardReceiptAction} submit="Save"><p>Enter only the card money of days after {plainDay(cash!.start)}.</p><div className="fields"><AmountAndDay ctx={ctx} label="Amount that came in, Rs" day="Came on" /><BankField banks={banks} cards /><Field label="Kept by the bank, Rs" name="charge" numeric hint="The charge, if it was taken off" /></div></Form></Fold>}
        {cards.receipts.length > 0 && <Fold title={`What came in during the last ${LOOK_BACK} days`} look="link"><ul className="list">{cards.receipts.map((r) => (
          <li key={r.id}><div className="line"><span><b>{longDay(r.day)}</b>, {r.bank}<br /><span className="quiet">Entered by {r.enteredBy}</span></span>{r.charge > 0 && <span>{money(r.charge)} kept by the bank</span>}<b>{money(r.rupees)}</b></div><TakeOut ctx={ctx} entry={r} action={cancelCardReceiptAction} /></li>
        ))}</ul></Fold>}
      </section>}

      {cash && <section className="card">
        <h2>Cash, day by day</h2>
        <Table head={['Day', 'At the start', 'Came in', 'Paid out', 'To the bank', 'At the end', 'Counted']} numeric={[1, 2, 3, 4, 5]} rows={cash.book.slice(0, 14).map((d) => ({
          key: d.day, cells: [day(d.day), d.day === cash.start ? '' : money(d.opening), d.came ? money(d.came) : '', d.spent ? money(d.spent) : '', d.banked ? money(d.banked) : '', <b key="e">{money(d.end)}</b>, d.counted == null ? '' : d.difference == null ? 'First count' : <Out key="o" v={d.difference} flagged={Math.abs(d.difference) > moneyLimit} />],
        }))} />
        <div className="folds">
          <Fold title="Count the cash"><p>Count it after the day is closed, before any money goes in or out. Leave out the change money for the pumps.</p>{countForm}</Fold>
          <Fold title="Other cash in or out"><p>Expenses, salaries, advances and loans are entered on their own pages and count here by themselves.</p>
            <div className="grid">
              <Form action={cashMoveAction} hidden={{ kind: 'withdrawal' }} submit="Save"><h3>Cash taken from the bank</h3>{usable ? <div className="fields"><AmountAndDay ctx={ctx} /><BankField banks={banks} /><Field label="Note" name="note" /></div> : noBank}</Form>
              <Form action={cashMoveAction} submit="Save"><h3>The owner took or gave cash</h3><div className="fields"><Field label="What happened" name="kind" empty="Choose" options={[{ value: 'owner_out', text: 'Cash was given to the owner' }, { value: 'owner_in', text: 'The owner put cash in' }]} /><AmountAndDay ctx={ctx} /><Field label="Note" name="note" /></div></Form>
            </div>
          </Fold>
        </div>
        <div className="folds">
          {cash.counts.length > 0 && <Fold title="Counts" look="link"><ul className="list">{cash.counts.map((c) => (
            <li key={c.id}><div className="line"><span><b>End of {longDay(c.day)}</b>{c.note && <><br />{c.note}</>}<br /><span className="quiet">Counted by {c.enteredBy}</span></span><span>{c.difference == null ? 'First count' : difference(c.difference)}</span><b>{money(c.rupees)}</b></div><TakeOut ctx={ctx} entry={c} action={cancelCountAction} /></li>
          ))}</ul></Fold>}
          {deposits.length > 0 && <Fold title="Taken to the bank" look="link"><ul className="list">{deposits.map((m) => (
            <li key={m.id}><div className="line"><span><b>{longDay(m.day)}</b>, {m.bank}<br /><span className="quiet">Entered by {m.enteredBy}</span></span><span>{WAYS[m.way!]}, {m.reference}</span><b>{money(m.rupees)}</b></div><TakeOut ctx={ctx} entry={m} action={cancelMoveAction} /></li>
          ))}</ul></Fold>}
          {others.length > 0 && <Fold title="Other cash in or out, on record" look="link"><ul className="list">{others.map((m) => (
            <li key={m.id}><div className="line"><span><b>{longDay(m.day)}</b>{m.note && `, ${m.note}`}<br /><span className="quiet">Entered by {m.enteredBy}</span></span><span>{CASH_KINDS[m.kind]}{m.bank && `, ${m.bank}`}</span><b>{money(m.rupees)}</b></div><TakeOut ctx={ctx} entry={m} action={cancelMoveAction} /></li>
          ))}</ul></Fold>}
        </div>
      </section>}

      <section className="card">
        <h2>Paid to {SUPPLIER}</h2>
        {!fuel ? <p>Fuel is paid by bank transfer before it comes. Enter each payment here, and the system shows how much is paid ahead.</p> : <>
          <Facts wide items={[[`Paid since ${longDay(fuel.from)}`, money(fuel.paid)], ['Fuel that came since then', money(fuel.came)], [<b key="a">{fuel.ahead < 0 ? 'Fuel without a payment on record' : 'Paid ahead'}</b>, fuel.ahead < 0 ? <Over key="o">{money(-fuel.ahead)}</Over> : money(fuel.ahead)]]} />
          <p className="quiet">Worked out from the litres and the cost per litre of each delivery, so it can be a few rupees off the invoices.</p>
        </>}
        {!usable ? noBank : <Fold title="Enter a payment"><Form action={supplierPaymentAction} submit="Save payment"><div className="fields"><AmountAndDay ctx={ctx} day="Paid on" /><BankField banks={banks} /><Field label="Transfer number" name="reference" /></div></Form></Fold>}
        {!!fuel?.payments.length && <Fold title={`Payments of the last ${LOOK_BACK} days`} look="link"><ul className="list">{fuel.payments.map((p) => (
          <li key={p.id}><div className="line"><span><b>{longDay(p.day)}</b>, {p.bank}<br /><span className="quiet">Entered by {p.enteredBy}</span></span><span>{p.reference}</span><b>{money(p.rupees)}</b></div><TakeOut ctx={ctx} entry={p} action={cancelSupplierPaymentAction} /></li>
        ))}</ul></Fold>}
      </section>

      <section className="card row">
        <span><b>Loans</b><br /><span className="quiet">{lenders.length ? `The station owes ${money(owedToLenders(lenders))} to ${lenders.length === 1 ? 'one person' : `${lenders.length} people`}.` : 'For money that people lend to the station.'}</span>{lateLoans.map((l) => <span key={l.id}><br /><Over>{money(l.late)} to {l.name} is late</Over></span>)}</span>
        <Link className="button secondary" href="/bank/loans">Open the loans</Link>
      </section>

      <section className="card">
        <h2>Banks</h2>
        <p>Only the names. Leave the account numbers out.</p>
        {banks.length > 0 && <ul className="list">{banks.map((b) => (
          <li key={b.id}><div className="line"><span><b>{b.name}</b>{!b.active && <> <span className="tag agreed">Switched off</span></>}</span><span className="quiet">{b.cardsOnly ? 'Only for the card machines' : 'For daily business'}</span></div>
            <Fold title="Change" look="link"><Form key={JSON.stringify(b)} action={changeBankAction} hidden={{ id: b.id }} submit="Save bank"><Field label="Name" name="name" value={b.name} /><Tick name="cardsOnly" on={b.cardsOnly}>It is only for the card machines</Tick><Tick name="active" on={b.active}>It is in use</Tick></Form></Fold>
          </li>
        ))}</ul>}
        <Fold title="Add a bank"><Form action={addBankAction} submit="Add bank"><Field label="Name" name="name" /><Tick name="cardsOnly">It is only for the card machines</Tick></Form></Fold>
      </section>
    </>
  );
}
