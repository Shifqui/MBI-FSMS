import Link from 'next/link';
import { redirect } from 'next/navigation';
import { dayOf } from '@/domain/time';
import { nozzleStates } from '@/server/readings';
import { openDay } from '@/server/station';
import { PumpForm } from '@/ui/pump-form';
import { pageCtx } from '../../../../session';

export const metadata = { title: 'Pump meters' };

export default async function Pump({ params }: PageProps<'/readings/pump/[id]'>) {
  const ctx = await pageCtx('enterReadings'), id = Number((await params).id), day = await openDay(ctx.sql);
  const states = day && day.day <= dayOf(ctx.now) ? (await nozzleStates(ctx.sql, day)).filter((s) => s.nozzle.pumpId === id && !s.closing) : [];
  if (!states.length) redirect('/readings');
  return (
    <>
      <div><Link href="/readings" className="button link">All readings</Link><h1>{states[0].nozzle.pump} meters</h1></div>
      <PumpForm key={id} pumpId={id} pump={states[0].nozzle.pump} nozzles={states.map(({ nozzle: n, floor }) => ({ id: n.id, name: n.name, fuel: n.fuel, code: n.code, last: floor }))} />
    </>
  );
}
