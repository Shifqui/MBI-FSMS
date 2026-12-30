import Link from 'next/link';
import type { ReactNode } from 'react';
import { SUPPLIER } from '@/domain/defaults';
import { money } from '@/domain/numbers';
import { can } from '@/domain/roles';
import type { Ctx } from '@/server/context';

const PAGES = [
  { href: '/reports', name: 'Daily report', action: 'seeDailyReport' }, { href: '/reports/period', name: 'Month or period', action: 'seeProfit' }, { href: '/reports/message', name: `Message to ${SUPPLIER}`, action: 'sendMessage' },
] as const;

export function ReportHead({ ctx, on }: { ctx: Ctx; on: (typeof PAGES)[number]['href'] }) {
  return <div className="head noprint" style={{ gap: 12 }}><h1>Reports</h1><nav className="choices" aria-label="Report">{PAGES.filter((p) => can(ctx.user.role, p.action)).map((p) => <Link key={p.href} href={p.href} aria-current={p.href === on || undefined}>{p.name}</Link>)}</nav></div>;
}

/** What is taken off, with a minus in front. Nothing is 0, not −0. */
export const less = (v: number) => money(v ? -v : 0);
/** A share of something, such as 12.5% */
export const share = (part: number, of: number) => (of ? `${((part / of) * 100).toFixed(1).replace('-', '\u2212')}%` : '');
/** A line of an amount, a sum when it is bold */
export const row = (key: string, name: ReactNode, amount: string, sum = false) => ({ key, total: sum, cells: [name, amount] });
