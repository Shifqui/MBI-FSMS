import Link from 'next/link';
import { redirect } from 'next/navigation';
import { shortDay } from '@/domain/time';
import { startTurns } from '@/server/checks';
import { getSettings } from '@/server/settings';
import { hours } from '@/server/shifts';
import { entryDay, turnsOf } from '@/server/shift-readings';
import { ReadingForm } from '@/ui/reading-form';
import { pageCtx } from '../../../../session';

export const metadata = { title: 'Check before a shift' };

export default async function Start({ params }: PageProps<'/readings/start/[id]'>) {
  const ctx = await pageCtx('enterReadings'), id = Number((await params).id), e = await entryDay(ctx.sql, ctx.now);
  const start = e && (await startTurns(ctx.sql, e.day, turnsOf(e.day, e.states, ctx.now, (await getSettings(ctx.sql)).closingTime), ctx.now)).find((s) => s.turn.shift!.id === id);
  if (!start?.open) redirect('/readings');
  const { turn } = start;
  return (
    <>
      <div><Link href="/readings" className="button link">All readings</Link><h1>Check {turn.pump}</h1><p>{shortDay(e!.day.day)}, before the shift from {hours(turn.shift!)}</p></div>
      <p>Read each meter before pumping starts, and enter the number you see.</p>
      <ReadingForm key={id} shift={{ id, day: e!.day.day, start: true }} pumpId={turn.pumpId} title={`Is this what ${turn.pump} shows?`} nozzles={turn.states.map(({ nozzle: n }) => ({ id: n.id, name: n.name, fuel: n.fuel, code: n.code }))} />
    </>
  );
}
