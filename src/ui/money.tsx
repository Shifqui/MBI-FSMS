import { difference, money, reading } from '@/domain/numbers';
import { clock, moment, timeOf } from '@/domain/time';
import type { Checked, FuelSale, Handover } from '@/server/money';
import { askCorrectionAction, cancelMoneyAction, correctMoneyAction, countMoneyAction } from '@/app/actions';
import { SlipList } from './credit';
import { Field, Form } from './form';
import { Facts, Fold, Table, Warning } from './parts';

/** Short or over. A warning when it is out by more than the limit (M7). */
export const Out = ({ v, flagged }: { v: number | null; flagged?: boolean }) => (v == null ? <span className="quiet">Not checked yet</span> : flagged ? <span className="low"><Warning />{difference(v)}</span> : <>{difference(v)}</>);

export function SalesTable({ sales }: { sales: FuelSale[] }) {
  const known = sales.every((s) => s.rupees != null);
  return <Table head={['Fuel', 'Litres', 'Price', 'Sales']} numeric={[1, 2, 3]} rows={[
    ...sales.map((s) => ({ key: s.fuelId, cells: [s.fuel, reading(s.litres), s.price == null ? 'No price' : money(s.price), s.rupees == null ? '' : money(s.rupees)] })),
    ...(known && sales.length > 1 ? [{ key: 'sum', total: true, cells: ['Together', '', '', money(sales.reduce((a, s) => a + s.rupees!, 0))] }] : []),
  ]} />;
}

/** Why the money can’t be put next to the sales yet */
export function openReason(c: Checked, names: Map<string, string>): string | null {
  if (c.difference != null) return null;
  if (c.sales.some((s) => s.price == null)) return 'A fuel price is missing for this day.';
  if (c.missing.length) return `This is checked together with ${c.missing.map((k) => names.get(k)).join('; ')}, and that money is not in yet.`;
  return 'Nobody read the meters when this shift ended, so its sales are part of the next readings of the pump.';
}

const typed = (h: Handover) => (h.firstCash !== h.cash || h.firstCard !== h.card ? <span className="quiet">First typed: {money(h.firstCash)} cash, {money(h.firstCard)} card</span> : null);

/** K13: what was paid in a shift for earlier fuel */
const takenItem = (c: Checked): [string, string][] => { const v = c.taken.reduce((a, t) => a + t.rupees, 0); return v ? [['Paid in this shift for earlier fuel', `\u2212${money(v)}`]] : []; };
const given = (c: Checked) => c.slips.reduce((a, s) => a + (s.rupees ?? 0), 0);

/** M4: one check with money that the manager still has to count */
export function CountCard({ check, names, limit, customers }: { check: Checked; names: Map<string, string>; limit: number; customers: { id: number; name: string }[] }) {
  const why = openReason(check, names);
  return (
    <section className="card">
      <div className="head"><h2>{check.handovers.map((h) => h.operator).filter((x, i, all) => all.indexOf(x) === i).join(' and ')}</h2><span className="quiet">{check.name}</span></div>
      <SalesTable sales={check.sales} />
      <Facts wide items={[['Money handed over', money(check.received)], ...(check.slips.length ? [['Fuel on credit', money(given(check))] as [string, string]] : []), ...takenItem(check), [<b key="d">Difference</b>, <Out key="o" v={check.difference} flagged={check.flagged} />]]} />
      {why && <p className="quiet">{why}</p>}
      {check.slips.length > 0 && <div className="rule form"><h3>Credit slips</h3><p>Compare each one with the paper slip before you save your count.</p><SlipList slips={check.slips} customers={customers} closed={false} /></div>}
      {check.handovers.map((h) => (h.confirmedAt ? <p key={h.id} className="rule">{h.operator}, {h.name}: {money(h.cash)} cash and {money(h.card)} card, counted by {h.confirmedBy}</p> : (
        <div key={h.id} className="rule form">
          <p>{h.operator} handed over <b>{money(h.cash)}</b> in cash and <b>{money(h.card)}</b> on card{check.handovers.length > 1 && ` for ${h.name}`}, at {clock(timeOf(h.enteredAt))}. Count it, and change the amounts if your count is different.</p>
          <Form action={countMoneyAction} hidden={{ id: h.id }} submit="Save my count">
            <div className="fields"><Field label="Cash, Rs" name="cash" numeric value={h.cash} /><Field label="Card total, Rs" name="card" numeric value={h.card} /></div>
            <Field label="Note" name="note" hint={`Needed when it is short or over by more than ${money(limit)}`} />
          </Form>
          <Fold title="It is for the wrong shift or person" look="link"><Form action={cancelMoneyAction} hidden={{ id: h.id }} submit="Take it out" look="danger"><p>It stays on record. Then the money can be entered again.</p><Field label="What went wrong" name="reason" /></Form></Fold>
        </div>
      )))}
    </section>
  );
}

/** Counted money, shift by shift. The manager also corrects a closed day, and the owner sees it (M9). */
export function CountedList({ checks, names, closed, customers }: { checks: Checked[]; names: Map<string, string>; closed: boolean; customers: { id: number; name: string }[] }) {
  return (
    <ul className="list">{checks.map((c) => (
      <li key={c.keys.join()}>
        <div className="line"><span><b>{c.name}</b></span><span>{c.due == null ? '' : `Sales ${money(c.due)}`}</span><span>Money {money(c.received)}</span>{c.slips.length > 0 && <span>Credit {money(given(c))}</span>}{takenItem(c).map(([k, v]) => <span key={k}>{k} {v}</span>)}<b><Out v={c.difference} flagged={c.flagged} /></b></div>
        {openReason(c, names) && <span className="quiet">{openReason(c, names)}</span>}
        {c.handovers.map((h) => (
          <div key={h.id} className="folds">
            <span>{h.operator}: {money(h.cash)} cash, {money(h.card)} card. {h.confirmedAt && <span className="quiet">Counted by {h.confirmedBy}, {moment(h.confirmedAt)}</span>}{h.note && <><br />Note: {h.note}</>}{typed(h) && <><br />{typed(h)}</>}</span>
            {closed ? (
              <Fold title="Correct" look="link"><Form action={askCorrectionAction} hidden={{ id: h.id }} submit="Save correction"><div className="fields">
                <Field label="What is wrong" name="kind" options={[{ value: 'handover_cash', text: 'The cash' }, { value: 'handover_card', text: 'The card total' }]} /><Field label="Right amount, Rs" name="value" numeric /><Field label="What went wrong" name="reason" />
              </div></Form></Fold>
            ) : <>
              <Fold title="Correct the count" look="link"><Form action={correctMoneyAction} hidden={{ id: h.id }} submit="Save correction"><div className="fields"><Field label="Cash, Rs" name="cash" numeric value={h.cash} /><Field label="Card total, Rs" name="card" numeric value={h.card} /><Field label="What went wrong" name="reason" /></div></Form></Fold>
              <Fold title="Take it out" look="link"><Form action={cancelMoneyAction} hidden={{ id: h.id }} submit="Take it out" look="danger"><p>For money that was entered for the wrong shift or person. It stays on record.</p><Field label="What went wrong" name="reason" /></Form></Fold>
            </>}
          </div>
        ))}
        <div className="folds">
          <Fold title="Show the litres" look="link"><SalesTable sales={c.sales} /></Fold>
          {c.slips.length > 0 && <Fold title={`Show ${c.slips.length === 1 ? 'the credit slip' : `${c.slips.length} credit slips`}`} look="link"><SlipList slips={c.slips} customers={customers} closed={closed} /></Fold>}
        </div>
      </li>
    ))}</ul>
  );
}
