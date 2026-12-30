import Link from 'next/link';
import { ADJUSTMENT_KINDS } from '@/domain/defaults';
import { count, litres, signedLitres } from '@/domain/numbers';
import { safeFill } from '@/domain/lowstock';
import { plainDay } from '@/domain/time';
import { latestWater } from '@/server/checks';
import { openAdjustments } from '@/server/closing';
import { nozzleStates } from '@/server/readings';
import { turnsOf } from '@/server/shift-readings';
import { getSettings } from '@/server/settings';
import { openDay } from '@/server/station';
import { openAlerts, tankLevels } from '@/server/stock';
import { Approvals } from '@/ui/approvals';
import { Differences } from '@/ui/differences';
import { Field, Form } from '@/ui/form';
import { Fold } from '@/ui/parts';
import { TankCard } from '@/ui/tank-card';
import { adjustStockAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Tanks' };

const STATUS = { waiting: 'Waiting for the owner', refused: 'Refused by the owner', approved: 'Counts in stock' };

export default async function Tanks() {
  const ctx = await pageCtx('seeStock'), day = await openDay(ctx.sql);
  if (!day) return <><h1>Tanks</h1><section className="card row"><span>Enter the litres in each tank and the number on each meter to start.</span><Link className="button primary" href="/setup">Open Setup</Link></section></>;
  const settings = await getSettings(ctx.sql), levels = await tankLevels(ctx, settings), alerts = await openAlerts(ctx.sql), states = await nozzleStates(ctx.sql, day), adjustments = await openAdjustments(ctx.sql), water = await latestWater(ctx.sql);
  const turns = turnsOf(day, states, ctx.now, settings.closingTime), done = turns.filter((t) => t.status === 'read' || t.status === 'marked').length, late = turns.filter((t) => t.status === 'missed' || (t.status === 'open' && t.due)), isOwner = ctx.user.role === 'owner', fuels = [...new Map(levels.map((l) => [l.tank.fuelId, l.tank])).values()];
  return (
    <>
      <h1>Fuel stock</h1>
      <Approvals ctx={ctx} />
      <Differences ctx={ctx} />
      <section className="card row">
        <span>{done === turns.length ? `All meter readings for ${plainDay(day.day)} are in.` : `${done} of ${turns.length} sets of meter readings are in for ${plainDay(day.day)}.`}{late.length > 0 && ` Not in yet: ${late.map((t) => t.name).join('; ')}.`}</span>
        <Link className="button secondary" href="/closing">Open Closing</Link>
      </section>
      <div className="grid">
        {levels.map((t) => (
          <TankCard key={t.tank.id} t={t} alerts={alerts} water={water.find((x) => x.tankId === t.tank.id)} waterLimit={settings.waterLimit}>
            <div className="folds">
              <Link className="button secondary" href={`/deliveries?tank=${t.tank.id}`}>Record delivery</Link>
              <Fold title="Adjust stock">
                <h3>Adjust {t.tank.fuel}, {t.tank.name}</h3>
                <p>For fuel that moved without a delivery or a pump meter. Don’t use it to hide a loss that nobody can explain.</p>
                <Form action={adjustStockAction} hidden={{ tankId: t.tank.id }} submit="Save adjustment">
                  <div className="fields">
                    <Field label="Direction" name="direction" options={[{ value: 'out', text: 'Fuel out' }, { value: 'in', text: 'Fuel in' }]} />
                    <Field label="Litres" name="litres" numeric />
                    <Field label="Kind" name="kind" options={ADJUSTMENT_KINDS.map((k) => ({ value: k, text: k }))} />
                    <Field label="What happened" name="reason" />
                  </div>
                  {!isOwner && <p className="quiet">You can adjust up to {litres(settings.adjustAlone)} L alone. The owner approves anything above that.</p>}
                </Form>
              </Fold>
            </div>
          </TankCard>
        ))}
      </div>
      {adjustments.length > 0 && <section className="card">
        <h2>Stock adjustments since the last close</h2>
        <ul className="list">{adjustments.map((a) => <li key={a.id}><div className="line"><span><b>{a.fuel}, {signedLitres(a.litres)}</b><br />{a.kind}: {a.reason}</span><span>{a.enteredBy}</span><span className="quiet">{STATUS[a.status]}</span></div></li>)}</ul>
      </section>}
      <section className="card">
        <h2>When a tank counts as low</h2>
        <p>{fuels.map((f) => `${f.fuel} is low with less than ${count(settings.lowDays(f.fuelId), 'days')} of usable fuel.`).join(' ')} Before a Sunday or holiday the level goes up by {count(settings.offDayExtraDays, 'days')}. Either tank is very low with less than {count(settings.veryLowDays, 'days')} left.</p>
        <p>{levels.map((t) => `${litres(t.tank.orderLitres)} L fits in ${t.tank.name} when it holds ${litres(Math.max(0, safeFill(t.tank) - t.tank.orderLitres))} L or less.`).join(' ')}</p>
        <p className="quiet">A day’s use is {levels[0]?.use.from === 'average' ? `the average of the last ${settings.averageDays} closed days` : `the normal daily sales on the Setup page, until ${settings.averageDays} days are closed`}. These are estimates, and a tank may hold less.</p>
        {isOwner && <Link href="/limits">Change these limits</Link>}
      </section>
    </>
  );
}
