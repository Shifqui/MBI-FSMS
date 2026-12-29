import Link from 'next/link';
import { redirect } from 'next/navigation';
import { can } from '@/domain/roles';
import { toLocalInput } from '@/domain/time';
import { arrivalNozzles } from '@/server/deliveries';
import { lastClosedDay, listFuels, openDay } from '@/server/station';
import { DeliveryForm } from '@/ui/delivery-form';
import { pageCtx } from '../../../session';

export const metadata = { title: 'Enter a delivery' };

export default async function OperatorDelivery() {
  const ctx = await pageCtx('enterDelivery');
  if (can(ctx.user.role, 'confirmDelivery')) redirect('/deliveries');
  if (!(await openDay(ctx.sql))) redirect('/readings');
  const last = await lastClosedDay(ctx.sql);
  return (
    <>
      <div><Link href="/readings" className="button link">All readings</Link><h1>Enter a delivery</h1></div>
      <div className="card"><DeliveryForm tanks={await arrivalNozzles(ctx)} fuels={(await listFuels(ctx.sql)).map((f) => ({ id: f.id, name: f.name }))} now={toLocalInput(ctx.now)} lastClose={last ? toLocalInput(last.closedAt!) : null} withCost={false} /></div>
    </>
  );
}
