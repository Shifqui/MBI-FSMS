import { reading } from '@/domain/numbers';
import { moment, plainDay } from '@/domain/time';
import type { Ctx } from '@/server/context';
import { openDifferences } from '@/server/checks';
import { waitingCorrections } from '@/server/corrections';
import { getSettings } from '@/server/settings';
import { askCorrectionAction, correctReadingAction, settleDifferenceAction } from '@/app/actions';
import { can } from '@/domain/roles';
import { Field, Form } from './form';
import { Fold, Warning } from './parts';

/** R10: a meter that did not show its last reading when a shift started. It stays here until the manager settles it. */
export async function Differences({ ctx }: { ctx: Ctx }) {
  const list = await openDifferences(ctx.sql);
  if (!list.length) return null;
  const asked = (await waitingCorrections(ctx)).filter((c) => c.kind === 'closing_reading').map((c) => c.subjectId), { closedMeterCorrections } = await getSettings(ctx.sql), isOwner = can(ctx.user.role, 'approve');
  return list.map((d) => {
    const { entry } = d, fields = <div className="fields"><Field label="Right reading" name="value" numeric value={d.reading} /><Field label="What went wrong" name="reason" /></div>;
    const kind = !entry ? null : !entry.closed && ['shift', 'closing', 'delivery'].includes(entry.kind) ? 'open' : entry.closed && closedMeterCorrections && ['shift', 'closing'].includes(entry.kind) ? 'closed' : null;
    return (
      <section key={d.id} className="card">
        <div className="title"><Warning /><h2>{d.label} did not show its last reading</h2></div>
        <p>The shift from {d.shift} on {plainDay(d.day)} started at <b>{reading(d.reading)}</b>, but the last reading was <b>{reading(d.last)}</b>. That is {reading(Math.abs(d.reading - d.last))} L {d.reading > d.last ? 'more' : 'less'}.<br />
          <span className="quiet">Checked by {d.by}, {moment(d.at)}.{entry && ` Last reading by ${entry.by}, ${moment(entry.at)}.`}</span></p>
        <div className="folds">
          {entry && asked.includes(entry.id) ? <span>A correction of the last reading is waiting for the owner.</span>
            : kind === 'open' ? <Fold title="The last reading was typed wrong"><Form action={correctReadingAction} hidden={{ id: entry!.id }} submit="Save correction">{fields}</Form></Fold>
            : kind === 'closed' ? <Fold title="The last reading was typed wrong"><p>That day is closed.{!isOwner && ' The owner has to approve the correction.'}</p><Form action={askCorrectionAction} hidden={{ id: entry!.id, kind: 'closing_reading' }} submit={isOwner ? 'Save correction' : 'Send to the owner'}>{fields}</Form></Fold> : null}
          <Fold title="It has another cause"><p>For example, fuel that was pumped between shifts, or a mistake in the check itself.</p><Form action={settleDifferenceAction} hidden={{ id: d.id }} submit="Save"><Field label="What happened" name="cause" /></Form></Fold>
        </div>
      </section>
    );
  });
}
