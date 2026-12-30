import { lasts, safeFill } from '@/domain/lowstock';
import { litres } from '@/domain/numbers';
import { moment, plainDay } from '@/domain/time';
import type { Water } from '@/server/checks';
import type { Alert, TankLevel } from '@/server/stock';
import { Code, Facts, Gauge, Low, Warning } from './parts';

/** L4: an alert stays until a delivery clears it, even when the level has gone back up on its own */
export const alertLevel = (t: TankLevel, alerts: Alert[]) => (t.check.level !== 'ok' ? t.check.level : alerts.find((a) => a.tankId === t.tank.id)?.level);

export const planText = (t: TankLevel, alerts: Alert[]) =>
  !alertLevel(t, alerts) ? 'No need to order yet.' : t.waiting > 0 ? 'A delivery is waiting to be confirmed. Confirm it before ordering more.' : t.plan;

/** R11: null while the water is at or below the limit */
export const waterText = (w: Water | undefined, limit: number) => (w && w.depth > limit ? `${w.depth} cm of water on ${plainDay(w.day)}, above the limit of ${limit} cm. Take the water out, and check again.` : null);

export function TankCard({ t, alerts, water, waterLimit, children }: { t: TankLevel; alerts: Alert[]; water?: Water; waterLimit: number; children?: React.ReactNode }) {
  const level = alertLevel(t, alerts), full = Math.round(t.fullPct);
  return (
    <section className="card">
      <div className="title"><Code>{t.tank.code}</Code><h2>{t.tank.fuel}</h2><Low level={level} /></div>
      <Gauge pct={t.fullPct} lowPct={(t.check.lowBelow / t.tank.capacity) * 100} low={!!level} label={`${t.tank.fuel}: about ${litres(t.now)} litres, ${full}% full${level ? ', low' : ''}`} />
      <div>
        <div className="litres">{litres(t.now)} L</div>
        <div className="quiet">{full}% of {litres(t.tank.capacity)} L, {t.tank.name}</div>
        <div>An estimate, from meters and deliveries</div>
      </div>
      <Facts items={[
        ['Usable fuel', `${litres(t.check.usable)} L`], ['Will last', lasts(t.check.daysLeft)], ['Room to fill', `${litres(t.room)} L`], ['Low below', `${litres(t.check.lowBelow)} L`],
        ['Last readings', t.lastReadAt ? moment(t.lastReadAt) : 'None yet'], ['Started from', `${litres(t.tank.startLitres ?? 0)} L on ${plainDay(t.tank.startAsOf!)}`], ['Loss', 'Not measured'],
        ['Water', water ? `${water.depth} cm on ${plainDay(water.day)}` : 'Not checked yet'],
      ]} />
      {waterText(water, waterLimit) && <p className="warn"><Warning />{waterText(water, waterLimit)}</p>}
      {t.odd && <p className="warn"><Warning />{t.odd === 'over'
        ? `This is more than the ${litres(safeFill(t.tank))} L the tank may hold, so the figures can’t be right. Check the deliveries and the starting figure.`
        : 'This is below the dead stock, so the figures can’t be right. Check for a delivery that is not recorded, and the starting figure.'}</p>}
      <p className="rule">{planText(t, alerts)}{level && t.check.level === 'ok' && ' The warning stays until the next delivery.'}</p>
      {children}
    </section>
  );
}
