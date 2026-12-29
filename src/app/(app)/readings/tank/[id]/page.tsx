import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listTanks, openDay, tankInUse } from '@/server/station';
import { Field, Form } from '@/ui/form';
import { saveDipAction } from '../../../../actions';
import { pageCtx } from '../../../../session';

export const metadata = { title: 'Tank dip' };

export default async function Dip({ params }: PageProps<'/readings/tank/[id]'>) {
  const ctx = await pageCtx('enterReadings'), id = Number((await params).id), day = await openDay(ctx.sql);
  const tank = day && (await listTanks(ctx.sql)).find((t) => t.id === id && tankInUse(t, day.day));
  if (!tank) redirect('/readings');
  return (
    <>
      <div><Link href="/readings" className="button link">All readings</Link><h1>{tank.name} dip</h1><p className="quiet">{tank.fuel}</p></div>
      <div className="card">
        <Form action={saveDipAction} hidden={{ tankId: id }} submit="Save the dip"><Field label="Number on the dipstick" name="depth" numeric big /></Form>
        <p className="quiet">This is kept as a record. It is not turned into litres until the tank has a correct dip chart.</p>
      </div>
    </>
  );
}
