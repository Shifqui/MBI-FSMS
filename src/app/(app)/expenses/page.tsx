import Link from 'next/link';
import { PAY_METHODS } from '@/domain/credit';
import { count, money } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { addMonths, dayOf, isMonth, longDay, monthName, monthOf, shortDay } from '@/domain/time';
import { howPaid, listBanks } from '@/server/banks';
import { expenseMonth, listTypes, METHODS, refreshmentsToEnter, type ExpenseDay } from '@/server/expenses';
import { getSettings } from '@/server/settings';
import { AmountAndDay, BankField, TakeOut } from '@/ui/bank';
import { Over } from '@/ui/credit';
import { Checks, Field, Form, Tick } from '@/ui/form';
import { Fold, Table } from '@/ui/parts';
import { addTypesAction, cancelExpenseAction, changeTypeAction, enterExpenseAction, refreshmentsAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Expenses' };
/** Days that show without a click */
const SHOWN = 7;

/** E1 to E6 */
export default async function Expenses({ searchParams }: PageProps<'/expenses'>) {
  const ctx = await pageCtx('manageExpenses'), today = dayOf(ctx.now), current = monthOf(today), asked = (await searchParams).month, month = isMonth(asked) && asked <= current ? asked : current;
  const m = await expenseMonth(ctx, month), types = await listTypes(ctx.sql), banks = await listBanks(ctx.sql), due = await refreshmentsToEnter(ctx), { expenseDayLimit } = await getSettings(ctx.sql), isOwner = can(ctx.user.role, 'approve'), setsLimit = can(ctx.user.role, 'changeLimits');
  const to = (n: number) => `/expenses?month=${addMonths(month, n)}`;
  const oneDay = (d: ExpenseDay) => (
    <div key={d.day} className="form rule" style={{ gap: 10 }}>
      <div className="line"><h3>{longDay(d.day)}</h3><b>{money(d.rupees)}</b></div>
      {d.reasons.map((r) => <div key={r}><Over>{r}</Over></div>)}
      <ul className="list">{d.list.map((e) => (
        <li key={e.id}>
          <div className="line"><span><b>{e.type}</b>{[e.paidTo, e.billNo && `bill ${e.billNo}`].filter(Boolean).map((x) => `, ${x}`)}<br /><span className="quiet">{e.note && <>{e.note}<br /></>}Entered by {e.enteredBy}</span></span><span>{howPaid(e)}</span><b>{money(e.rupees)}</b></div>
          <TakeOut ctx={ctx} entry={e} action={cancelExpenseAction} />
        </li>
      ))}</ul>
    </div>
  );
  return (
    <>
      <div className="head"><h1>Expenses</h1></div>
      {due.length > 0 && <section className="card">
        <h2>Refreshment money</h2>
        <p>Worked out from who was at work. Tick the days on which it was given in cash.</p>
        <Form key={due.map((d) => `${d.day}${d.rupees}`).join()} action={refreshmentsAction} submit="Save as given">
          <Checks label="Days" name="days" items={due.map((d) => ({ name: `day-${d.day}`, text: `${shortDay(d.day)}, ${money(d.rupees)}`, hint: `${d.names.join(', ') || 'Nobody'}${d.entered == null ? '' : `. ${money(d.entered)} is on record, and the attendance has changed since.`}`, on: d.day === today || d.entered != null }))} />
        </Form>
      </section>}

      <section className="card">
        <h2>Enter an expense</h2>
        <Form action={enterExpenseAction} submit="Save expense">
          <div className="fields">
            <Field label="Type" name="typeId" empty="Choose a type" options={types.filter((t) => t.active).map((t) => ({ value: t.id, text: t.name }))} />
            <AmountAndDay ctx={ctx} day="Paid on" />
            <Field label="Paid by" name="method" value="cash" options={METHODS.map((value) => ({ value, text: PAY_METHODS[value] }))} />
            <BankField banks={banks} hint={banks.some((b) => b.active) ? 'Not needed for cash' : 'Add a bank on the Cash and bank page first'} /><Field label="Cheque or transfer number" name="reference" />
            <Field label="Paid to" name="paidTo" hint="The person or the shop" /><Field label="Bill number" name="billNo" hint="Leave empty if there is no bill" />
            <Field label="What it was for" name="note" hint={`Needed above ${money(expenseDayLimit)}, unless there is a name or a bill number`} />
          </div>
        </Form>
        <p className="quiet">Nothing has to be approved. {isOwner ? 'You see' : 'The owner sees'} every day with more than {money(expenseDayLimit)} on the Overview.</p>
      </section>

      <div className="head"><h2>{monthName(month)}</h2><nav className="choices" aria-label="Month"><Link href={to(-1)} scroll={false}>{monthName(addMonths(month, -1))}</Link>{month < current && <Link href={to(1)} scroll={false}>{monthName(addMonths(month, 1))}</Link>}</nav></div>
      <section className="card">
        <div><p className="quiet">Spent in {monthName(month)}</p><p className="hero">{money(m.rupees)}</p></div>
        <Table head={['Type', 'Entries', 'Amount']} numeric={[1, 2]} empty="Nothing is entered for this month." rows={[...m.types.map((t) => ({ key: t.name, cells: [t.name, t.entries, money(t.rupees)] })), ...(m.cardCharges ? [{ key: 'cards', cells: ['Kept by the banks from the card money', '', money(m.cardCharges)] }] : [])]} />
        <p className="quiet">Fuel, salaries and loans that were paid back are not in it.</p>
      </section>

      {m.days.length > 0 && <section className="card">
        <h2>Every expense</h2>
        {m.days.slice(0, SHOWN).map(oneDay)}
        {m.days.length > SHOWN && <Fold title={`Show the other ${count(m.days.length - SHOWN, 'days')}`}>{m.days.slice(SHOWN).map(oneDay)}</Fold>}
      </section>}

      <section className="card">
        <h2>Types of expenses</h2>
        <Fold title="Add types"><Form action={addTypesAction} submit="Add"><Field label="One on each line" name="names" rows={6} hint="You can paste a whole list. Types that are already there are left out." /></Form></Fold>
        <Fold title={`Change a type, ${count(types.length, 'types')} in the list`} look="link">
          <ul className="list">{types.map((t) => (
            <li key={t.id}>
              <div className="line"><span><b>{t.name}</b>{!t.active && <> <span className="tag agreed">Switched off</span></>}</span>{!t.inProfit && <span className="quiet">Not a cost in the profit</span>}{t.limit != null && <span>Up to {money(t.limit)} {t.per === 'day' ? 'a day' : 'each time'}</span>}</div>
              <Fold title="Change" look="link"><Form key={JSON.stringify(t)} action={changeTypeAction} hidden={{ id: t.id }} submit="Save type">
                <div className="fields"><Field label="Name" name="name" value={t.name} />{setsLimit && <><Field label="Limit, Rs" name="limit" numeric value={t.limit ?? undefined} hint="You see every expense above it. Leave empty for none." /><Field label="The limit is for" name="per" empty="Choose" value={t.per ?? undefined} options={[{ value: 'day', text: 'All of one day together' }, { value: 'expense', text: 'Each time' }]} /><Field label="In the profit report" name="inProfit" value={t.inProfit ? 'yes' : 'no'} options={[{ value: 'yes', text: 'A cost of the business' }, { value: 'no', text: 'Not a cost, shown below the profit' }]} /></>}</div>
                {t.refreshments ? <p className="quiet">The refreshment money goes here, so it can’t be switched off.</p> : <Tick name="active" on={t.active}>It can be chosen for new expenses</Tick>}
              </Form></Fold>
            </li>
          ))}</ul>
        </Fold>
        {!setsLimit && <p className="quiet">The owner can set a limit for a type.</p>}
      </section>
    </>
  );
}
