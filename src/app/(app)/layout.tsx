import { redirect } from 'next/navigation';
import { can, ROLE_NAMES, type Action } from '@/domain/roles';
import { countCreditWarnings } from '@/server/accounts';
import { one } from '@/server/context';
import { countDifferences } from '@/server/checks';
import { getDb } from '@/server/db';
import { countWaitingMoney } from '@/server/handovers';
import { NoticeArea } from '@/ui/form';
import { Nav } from '@/ui/nav';
import { signOutAction } from '../actions';
import { currentUser } from '../session';

const PAGES: { href: string; name: string; action: Action; count?: 'deliveries' | 'approvals' | 'differences' | 'money' | 'credit' }[] = [
  { href: '/overview', name: 'Overview', action: 'approve', count: 'approvals' },
  { href: '/tanks', name: 'Tanks', action: 'seeStock' },
  { href: '/deliveries', name: 'Deliveries', action: 'confirmDelivery', count: 'deliveries' },
  { href: '/closing', name: 'Closing', action: 'closeDay', count: 'differences' },
  { href: '/sales', name: 'Sales and cash', action: 'seeMoney', count: 'money' },
  { href: '/credit', name: 'Credit customers', action: 'manageCredit', count: 'credit' },
  { href: '/setup', name: 'Setup', action: 'setUp' },
  { href: '/limits', name: 'Limits', action: 'changeLimits' },
  { href: '/people', name: 'People', action: 'manageUsers' },
  { href: '/history', name: 'Audit trail', action: 'readAudit' },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  if (!user) redirect('/login');
  const db = await getDb();
  const s = (await one(db.query<{ name: string; deliveries: number; approvals: number }>(
    `select name, (select count(*) from delivery where status = 'waiting' and replaced_by_id is null)::int as deliveries,
       ((select count(*) from stock_adjustment where status = 'waiting') + (select count(*) from correction_request where status = 'waiting'))::int as approvals from station`)))!;
  const counts = { ...s, differences: can(user.role, 'closeDay') ? await countDifferences(db) : 0, money: can(user.role, 'countMoney') ? await countWaitingMoney(db) : 0, credit: can(user.role, 'manageCredit') ? await countCreditWarnings(db, new Date()) : 0 };
  const pages = PAGES.filter((p) => can(user.role, p.action)).map((p) => ({ href: p.href, name: p.name, count: p.count ? counts[p.count] : 0 }));
  return (
    <>
      <header className="bar">
        <span className="name">{s.name}</span>
        <span className="who">{user.name}, {ROLE_NAMES[user.role].toLowerCase()}</span>
        <form action={signOutAction}><button type="submit">Sign out</button></form>
      </header>
      {pages.length > 0 && <Nav pages={pages} />}
      <main className={user.role === 'operator' ? 'page phone' : 'page'}><NoticeArea>{children}</NoticeArea></main>
    </>
  );
}
