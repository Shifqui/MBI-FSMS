import type { ReactNode } from 'react';

export const Code = ({ children }: { children: ReactNode }) => <span className="code">{children}</span>;

export const Warning = () => (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 2.2 16.6 15.4H1.4Z" /><path d="M9 7v3.6M9 13v.1" /></svg>
);

export const Done = () => (
  <svg aria-hidden="true" width="26" height="26" viewBox="0 0 26 26" fill="none"><circle cx="13" cy="13" r="12" fill="#0B5F75" /><path d="m7.5 13.4 3.8 3.8 7.2-8" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const ToDo = () => <svg aria-hidden="true" width="26" height="26" viewBox="0 0 26 26" fill="none"><circle cx="13" cy="13" r="11" stroke="#7C8B93" strokeWidth="2" /></svg>;

export function Low({ level }: { level: 'low' | 'very_low' | undefined }) {
  return level ? <span className="low"><Warning />{level === 'very_low' ? 'Very low' : 'Low'}</span> : null;
}

/** Label and value pairs */
export function Facts({ items, wide }: { items: [ReactNode, ReactNode][]; wide?: boolean }) {
  return <dl className={wide ? 'facts wide' : 'facts'}>{items.map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

/** A form that stays folded until it is needed */
export function Fold({ title, children, look = 'secondary' }: { title: string; children: ReactNode; look?: 'secondary' | 'link' }) {
  return <details className="fold"><summary className={`button ${look}`}>{title}</summary><div className="inset">{children}</div></details>;
}

export function Table({ head, rows, numeric = [], roomy = [], empty }: { head: string[]; rows: { key: string | number; cells: ReactNode[]; total?: boolean }[]; numeric?: number[]; /** Columns with long text, which need room on a phone */ roomy?: number[]; empty?: string }) {
  if (!rows.length) return <p className="quiet">{empty ?? 'Nothing yet.'}</p>;
  const cls = (i: number) => (numeric.includes(i) ? 'num' : roomy.includes(i) ? 'roomy' : undefined);
  return (
    <div className="scroll"><table>
      <thead><tr>{head.map((h, i) => <th key={h || i} scope="col" className={cls(i)}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r.key} className={r.total ? 'total' : undefined}>{r.cells.map((c, i) => <td key={i} className={cls(i)}>{c}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

/** The tank drawing: how full it is, and the level below which it is low */
export function Gauge({ pct, lowPct, low, label, small }: { pct: number; lowPct: number; low: boolean; label: string; small?: boolean }) {
  return (
    <div role="img" aria-label={label} className={`gauge${low ? ' is-low' : ''}${small ? ' small' : ''}`}>
      <div className="fuel" style={{ height: `${pct.toFixed(1)}%` }} />
      <div className="mark" style={{ bottom: `${Math.min(100, lowPct).toFixed(1)}%`, borderColor: pct > lowPct ? '#fff' : '#12181B' }} />
    </div>
  );
}
