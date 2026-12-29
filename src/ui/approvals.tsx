import { signedLitres } from '@/domain/numbers';
import { can } from '@/domain/roles';
import { moment } from '@/domain/time';
import type { Ctx } from '@/server/context';
import { waitingAdjustments } from '@/server/closing';
import { correctionText, waitingCorrections } from '@/server/corrections';
import { decideAdjustmentAction, decideCorrectionAction } from '@/app/actions';
import { Form } from './form';
import { Code } from './parts';

const REFUSE = { name: 'decision', submitValue: 'approve', value: 'refuse', text: 'Refuse' };

/** What waits for the owner. The owner decides here; the manager sees that it waits. */
export async function Approvals({ ctx }: { ctx: Ctx }) {
  const adjustments = await waitingAdjustments(ctx.sql), corrections = await waitingCorrections(ctx), decides = can(ctx.user.role, 'approve');
  return (
    <>
      {adjustments.map((a) => (
        <section key={`a${a.id}`} className="card">
          <div className="title"><Code>{a.code}</Code><h2>{decides ? 'Adjustment to approve' : 'Adjustment waiting for the owner'}</h2></div>
          <p><b>{a.fuel}, {signedLitres(a.litres)}.</b> {a.kind}: {a.reason}<br /><span className="quiet">{a.enteredBy}, {moment(a.enteredAt)}</span></p>
          {decides && <Form action={decideAdjustmentAction} hidden={{ id: a.id }} submit="Approve" other={REFUSE} />}
        </section>
      ))}
      {corrections.map((c) => (
        <section key={`c${c.id}`} className="card">
          <h2>{decides ? 'Correction to approve' : 'Correction waiting for the owner'}</h2>
          <p><b>{c.what}: {correctionText(c)}.</b> {c.reason}<br /><span className="quiet">{c.askedBy}, {moment(c.askedAt)}</span></p>
          {decides && <Form action={decideCorrectionAction} hidden={{ id: c.id }} submit="Approve" other={REFUSE} />}
        </section>
      ))}
    </>
  );
}
