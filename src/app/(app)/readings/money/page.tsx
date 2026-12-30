import Link from 'next/link';
import { money } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { shortDay } from '@/domain/time';
import { customerChoices } from '@/server/accounts';
import { listWorkers, shiftsToHandOver } from '@/server/handovers';
import { getSettings } from '@/server/settings';
import { ownSlips, takenOn } from '@/server/slips';
import { Checks, Field, Form } from '@/ui/form';
import { enterMoneyAction } from '../../../actions';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Hand over the money' };

/** M3. An operator’s screen: it never gets litres, sales or a difference (M10). */
export default async function HandOver() {
  const ctx = await pageCtx('handOverMoney'), days = await shiftsToHandOver(ctx), counts = can(ctx.user.role, 'countMoney');
  const workers = counts ? await listWorkers(ctx.sql) : [], { moneyLimit } = await getSettings(ctx.sql);
  const onCredit = (await customerChoices(ctx)).length > 0, slips = (await ownSlips(ctx)).filter((s) => s.customerId != null), taken = (await takenOn(ctx.sql, days.map((d) => d.day.id))).filter((t) => t.byId === ctx.user.id);
  return (
    <>
      <div className="head"><h1>{counts ? 'Enter the money of a shift' : 'Hand over the money'}</h1></div>
      {!days.length && <p className="card">No money is waiting to be handed over. It is asked for once the meters are read at the end of a shift.</p>}
      {days.map(({ day, shifts }) => {
        const by = shifts.find((s) => s.by)?.by;
        return (
          <section key={day.id} className="card">
            <h2>{shortDay(day.day)}</h2>
            <p>Count the cash without the change that was given at the start of the shift.</p>
            {onCredit && !counts && <p>{slips.some((s) => s.dayId === day.id) ? `Credit slips you entered: ${slips.filter((s) => s.dayId === day.id).map((s) => s.slipNo).join(', ')}.` : 'You entered no credit slips.'} <Link href="/readings/credit">Enter a slip that is missing</Link> before you hand over the money.</p>}
            {taken.some((t) => t.dayId === day.id) && !counts && <p>You took {money(taken.filter((t) => t.dayId === day.id).reduce((a, t) => a + t.rupees, 0))} from {taken.filter((t) => t.dayId === day.id).map((t) => t.person).join(', ')} for earlier fuel. Count it with the rest.</p>}
            <Form action={enterMoneyAction} hidden={{ dayId: day.id }} submit={counts ? 'Save as counted' : 'Hand over'}>
              <Checks label="This money is from" name="shifts" items={shifts.map((s) => ({ name: `shift-${s.key}`, text: s.name, on: counts ? shifts.length === 1 : s.mine }))} />
              {counts && <Field label="Worked by" name="operatorId" empty="Choose a person" value={by ?? undefined} options={workers.map((w) => ({ value: w.id, text: w.name }))} />}
              <Field label="Cash, Rs" name="cash" numeric big />
              <Field label="Card total, Rs" name="card" numeric big hint="Add up the card slips. Enter 0 when there are none." />
              {counts && <Field label="Note" name="note" hint={`Needed when the money is short or over by more than ${money(moneyLimit)}`} />}
            </Form>
            {!counts && <p className="quiet">If you worked on two pumps, read the meters of both first. Then hand over the money of both together.</p>}
          </section>
        );
      })}
      {counts ? <Link className="button secondary" style={{ alignSelf: 'flex-start' }} href="/sales">Back to Sales and cash</Link> : <Link className="button secondary" href="/readings">Back to the meter readings</Link>}
    </>
  );
}
