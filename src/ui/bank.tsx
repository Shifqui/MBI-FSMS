import type { ReactNode } from 'react';
import { dayOf } from '@/domain/time';
import { canTakeOut, type Bank } from '@/server/banks';
import type { Ctx } from '@/server/context';
import type { FormState } from '@/app/actions';
import { Field, Form } from './form';
import { Fold } from './parts';

const named = (banks: Bank[]) => banks.map((b) => ({ value: b.id, text: b.name }));
/** cards: for card money. Otherwise the bank for daily business is offered first. */
export function BankField({ banks, label = 'Bank', cards, hint }: { banks: Bank[]; label?: string; cards?: boolean; hint?: string }) {
  const on = banks.filter((b) => b.active), list = cards ? [...on].sort((a, b) => Number(b.cardsOnly) - Number(a.cardsOnly)) : on, usual = list.filter((b) => b.cardsOnly === !!cards);
  return <Field label={label} name="bankId" empty="Choose a bank" value={usual.length === 1 || !cards ? usual[0]?.id : undefined} options={named(list)} hint={hint} />;
}
/** The amount and the day, which every entry has */
export const AmountAndDay = ({ ctx, label = 'Amount, Rs', day = 'Day' }: { ctx: Ctx; label?: string; day?: string }) => { const today = dayOf(ctx.now); return <><Field label={label} name="rupees" numeric /><Field label={day} name="day" type="date" value={today} max={today} /></>; };

/** E6: shown only to someone who can still take it out */
export const TakeOut = ({ ctx, entry, action, children }: { ctx: Ctx; entry: { id: number; enteredAt: Date }; action: (state: FormState, data: FormData) => Promise<FormState>; children?: ReactNode }) => (canTakeOut(ctx, entry)
  ? <Fold title="Take it out" look="link"><Form action={action} hidden={{ id: entry.id }} submit="Take it out" look="danger"><p>{children ?? 'For something that was entered wrong. It stays on record, and it can be entered again.'}</p><Field label="What went wrong" name="reason" /></Form></Fold> : null);
