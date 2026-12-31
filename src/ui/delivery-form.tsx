'use client';

import { useEffect, useRef, useState } from 'react';
import { checkArrivalAction, enterDeliveryAction } from '@/app/actions';
import { COST_HINT, SUPPLIER } from '@/domain/defaults';
import { reading } from '@/domain/numbers';
import type { ArrivalView } from '@/server/deliveries';
import { Field, Form } from './form';
import { Warning } from './parts';

type Tank = { id: number; name: string; fuelId: number; fuel: string; orderLitres: number; nozzles: { id: number; label: string; last: number }[] };

export function DeliveryForm({ tanks, fuels, now, lastClose, withCost, tankId }: { tanks: Tank[]; fuels: { id: number; name: string }[]; now: string; lastClose: string | null; withCost: boolean; tankId?: number }) {
  const [chosen, setChosen] = useState(tankId ? String(tankId) : ''), [typed, setTyped] = useState<Record<string, string>>({}), [view, setView] = useState<ArrivalView | null>(null);
  const [arrived, setArrived] = useState(now), forgotten = !!lastClose && !!arrived && arrived < lastClose;
  const latest = useRef(0), tank = tanks.find((t) => t.id === Number(chosen));
  const set = (key: string) => (value: string) => setTyped((old) => ({ ...old, [key]: value }));

  // Checks the fit on the server after a short pause in typing. Only the newest answer counts.
  useEffect(() => {
    const turn = ++latest.current;
    if (!tank || !tank.nozzles.some((n) => typed[`nozzle-${n.id}`])) return;
    const wait = setTimeout(async () => {
      const result = await checkArrivalAction({ ...typed, tankId: String(tank.id), arrivedAt: arrived });
      if (latest.current === turn) setView(result);
    }, 500);
    return () => clearTimeout(wait);
  }, [typed, tank, arrived]);

  return (
    <Form action={enterDeliveryAction} submit={withCost ? 'Save delivery' : 'Send to the manager'}>
      <div className="fields">
        <Field label="Fuel on the invoice" name="fuelId" empty="Choose a fuel" options={fuels.map((f) => ({ value: f.id, text: f.name }))} />
        <Field label="Tank" name="tankId" empty="Choose a tank" value={tankId} options={tanks.map((t) => ({ value: t.id, text: `${t.name}, ${t.fuel}` }))} onChange={(v) => { setChosen(v); setView(null); }} />
      </div>
      <div className="fields"><Field label="Truck arrived" name="arrivedAt" type="datetime-local" value={now} max={now} onChange={setArrived} /></div>
      {forgotten && <p className="warn"><Warning />This truck came before the last close. The delivery counts in stock from the open day, and its meter readings are not needed.</p>}
      {tank && !forgotten && <>
        <div><h3>Before unloading: read the meters</h3><p className="quiet">Stop the pumps on this tank, then read each meter. This does not close the day.</p></div>
        <div className="fields">
          {tank.nozzles.map((n) => {
            const r = view?.readings.find((x) => x.nozzleId === n.id);
            return <Field key={n.id} label={n.label} name={`nozzle-${n.id}`} numeric onChange={set(`nozzle-${n.id}`)} error={r?.error || r?.warn} hint={`Last reading ${reading(r?.last ?? n.last)}`} />;
          })}
        </div>
        {view?.message && (view.fits ? <p role="status" className="strong">{view.message}</p> : <p role="alert" className="warn"><Warning />{view.message}</p>)}
        <p className="quiet">Stock is an estimate for now, so the manager and the driver check the room in the tank before unloading.</p>
      </>}
      <h3>From the invoice</h3>
      <div className="fields">
        <Field label="Litres on the invoice" name="litres" numeric onChange={set('litres')} />
        <Field label="Supplier" name="supplier" value={SUPPLIER} />
        <Field label="Invoice number" name="invoiceNo" />
        <Field label="Tanker number" name="tankerNo" />
        <Field label="Driver" name="driver" />
        {withCost && <Field label="Cost per litre, Rs" name="cost" numeric hint={COST_HINT} />}
      </div>
    </Form>
  );
}
