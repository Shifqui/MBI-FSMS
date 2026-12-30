import { FUELS, SETTINGS, type SettingName, type Status } from '@/domain/defaults';
import { count } from '@/domain/numbers';
import { clock, longDay } from '@/domain/time';
import { currentSettings } from '@/server/settings';
import { listFuels } from '@/server/station';
import { Field, Form } from '@/ui/form';
import { Fold } from '@/ui/parts';
import { changeSettingAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'Limits' };

const TAGS: Record<Status, string> = { Confirmed: 'Agreed', Proposal: 'Suggested, not agreed yet', Open: 'Not decided yet', Law: 'Set by law' };

export default async function Limits() {
  const ctx = await pageCtx('changeLimits'), rows = await currentSettings(ctx.sql), fuels = await listFuels(ctx.sql);
  const items = (Object.keys(SETTINGS) as SettingName[]).flatMap((name) => {
    const spec = SETTINGS[name];
    return (spec.perFuel ? fuels : [null]).map((fuel) => {
      const row = rows.find((r) => r.name === name && r.fuelId === (fuel?.id ?? null)), value = row?.value ?? spec.value;
      const status = row?.changedBy ? null : fuel ? (FUELS.find((f) => f.name === fuel.name)?.lowDaysStatus ?? spec.status) : spec.status;
      return { key: `${name}-${fuel?.id ?? 0}`, name, spec, fuel, row, value, status };
    });
  });
  return (
    <>
      <div className="head"><h1>Limits</h1><p className="quiet">Only the owner can change these. A change applies from the day it is made, never to earlier days.</p></div>
      <section className="card"><ul className="list">{items.map(({ key, name, spec, fuel, row, value, status }) => (
        <li key={key}>
          <div className="line"><span><b>{spec.label}{fuel && `, ${fuel.name}`}</b> {status && <span className={status === 'Confirmed' || status === 'Law' ? 'tag agreed' : 'tag'}>{TAGS[status]}</span>}<br /><span className="quiet">{spec.help}</span></span>
            <b>{spec.kind === 'time' ? clock(value) : spec.kind === 'switch' ? (value === 'on' ? 'On' : 'Off') : count(value, spec.unit!)}</b></div>
          {row?.changedBy && <span className="quiet">Set by {row.changedBy} on {longDay(row.validFrom)}</span>}
          <Fold title="Change" look="link"><Form action={changeSettingAction} hidden={{ name, ...(fuel ? { fuelId: fuel.id } : {}) }} submit="Save limit">
            {spec.kind === 'switch' ? <Field label={spec.label} name="value" value={value} options={[{ value: 'off', text: 'Off' }, { value: 'on', text: 'On' }]} /> : <Field label={`${spec.label}${spec.unit ? `, ${spec.unit}` : ''}`} name="value" type={spec.kind === 'time' ? 'time' : 'text'} numeric={spec.kind !== 'time'} value={value} />}
          </Form></Fold>
        </li>
      ))}</ul></section>
      <section className="card">
        <h2>Not in use yet</h2>
        <p>The daily and monthly loss limits and the limits for a short delivery start with the dip checks, once the tanks have correct dip charts.</p>
      </section>
    </>
  );
}
