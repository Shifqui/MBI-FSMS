import Link from 'next/link';
import { redirect } from 'next/navigation';
import { clock, dayOf, shortDay } from '@/domain/time';
import { getSettings } from '@/server/settings';
import { hours } from '@/server/shifts';
import { entryDay, turnsOf } from '@/server/shift-readings';
import { ReadingForm } from '@/ui/reading-form';
import { pageCtx } from '../../../../session';

export const metadata = { title: 'Shift readings' };

export default async function Shift({ params }: PageProps<'/readings/shift/[id]'>) {
  const ctx = await pageCtx('enterReadings'), id = Number((await params).id), e = await entryDay(ctx.sql, ctx.now);
  const turn = e && turnsOf(e.day, e.states, ctx.now, (await getSettings(ctx.sql)).closingTime).find((t) => t.shift?.id === id);
  if (!e || !turn?.shift || turn.status !== 'open') redirect('/readings');
  return (
    <>
      <div><Link href="/readings" className="button link">All readings</Link><h1>{turn.pump} meters</h1><p>{shortDay(e.day.day)}, shift from {hours(turn.shift)}</p></div>
      {!turn.due && <p className="warn">This shift ends at {clock(turn.shift.ends)}. Enter the readings when pumping has stopped.</p>}
      {e.day.day < dayOf(ctx.now) && <p className="warn">These readings are for {shortDay(e.day.day)}, which is not closed yet.</p>}
      <ReadingForm key={id} shift={{ id, day: e.day.day }} pumpId={turn.pumpId} title={`Is this what ${turn.pump} shows?`} nozzles={turn.states.map(({ nozzle: n, last }) => ({ id: n.id, name: n.name, fuel: n.fuel, code: n.code, last }))} />
    </>
  );
}
