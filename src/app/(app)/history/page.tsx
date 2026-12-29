import Link from 'next/link';
import { moment } from '@/domain/time';
import { auditTrail } from '@/server/reports';
import { Table } from '@/ui/parts';
import { pageCtx } from '../../session';

export const metadata = { title: 'Audit trail' };

const show = (v: unknown): string => (v == null ? '' : typeof v === 'object' ? Object.entries(v).filter(([, x]) => x != null).map(([k, x]) => `${k}: ${show(x)}`).join(', ') : String(v));

export default async function History({ searchParams }: PageProps<'/history'>) {
  const ctx = await pageCtx('readAudit'), query = await searchParams, search = typeof query.q === 'string' ? query.q : '', page = Math.max(0, Math.min(100_000, Math.trunc(Number(query.page)) || 0));
  const { rows, more } = await auditTrail(ctx, page, search), href = (p: number) => `/history?${new URLSearchParams({ q: search, page: String(p) })}`;
  return (
    <>
      <div className="head"><h1>Audit trail</h1><p className="quiet">Every entry, change and approval. Nobody can change or delete this list, including the owner.</p></div>
      <section className="card">
        <form className="inline" role="search"><div className="field"><label htmlFor="q">Search</label><input id="q" name="q" defaultValue={search} /></div><button className="button secondary" type="submit">Search</button></form>
        <Table head={['When', 'Who', 'What', 'Details', 'Before', 'After', 'Reason', 'Approved by']} empty="Nothing found." rows={rows.map((r) => ({
          key: r.id, cells: [<span key="t" style={{ whiteSpace: 'nowrap' }}>{moment(r.at)}</span>, r.who ?? 'System', r.action[0].toUpperCase() + r.action.slice(1), r.summary, show(r.oldValue), show(r.newValue), r.reason ?? '', r.approvedBy ?? ''],
        }))} />
        <div className="buttons">{page > 0 && <Link className="button secondary" href={href(page - 1)}>Newer</Link>}{more && <Link className="button secondary" href={href(page + 1)}>Older</Link>}</div>
      </section>
    </>
  );
}
