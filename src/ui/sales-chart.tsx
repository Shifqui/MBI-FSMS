'use client';

import { useState } from 'react';
import { litres, money } from '@/domain/numbers';
import { plainDay, shortMonth } from '@/domain/time';

/**
 * Litres sold each closed day, or rupees. One series, so one colour and no legend; the table shows the same numbers.
 * what: what the bars are, such as Petrol 92 or Cash. inRupees: the scale then counts in thousands, so its labels stay short. byMonth: day is the first day of each month.
 */
export function SalesChart({ days: given, what, inRupees, byMonth }: { days: { day: string; sold: number }[]; what?: string; inRupees?: boolean; byMonth?: boolean }) {
  const days = given.map((d) => ({ ...d, name: byMonth ? shortMonth(d.day.slice(0, 7)) : plainDay(d.day), text: inRupees ? money(d.sold) : `${litres(d.sold)} L`, sold: inRupees ? d.sold / 1000 : d.sold }));
  const [on, setOn] = useState<number | null>(null), [table, setTable] = useState(false);
  const most = Math.max(1, ...days.map((d) => d.sold)), step = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000].find((s) => most / s <= 5) ?? Math.ceil(most / 5);
  const top = Math.ceil(most / step) * step, lines = Array.from({ length: top / step + 1 }, (_, i) => i * step), every = byMonth ? Math.ceil(days.length / 7) : days.length > 40 ? 14 : days.length > 10 ? 7 : 1;
  const at = on == null ? null : days[on], mid = on == null ? 0 : ((on + 0.5) / days.length) * 100;
  return (
    <>
      <div className="line"><h3>{what && `${what}: `}{inRupees ? 'thousand rupees' : what ? 'litres' : 'Litres sold'} each {byMonth ? 'month' : 'day'}</h3><button type="button" className="button link" onClick={() => setTable(!table)}>{table ? 'Show as a chart' : 'Show as a table'}</button></div>
      {table ? (
        <div className="scroll"><table><thead><tr><th scope="col">{byMonth ? 'Month' : 'Day'}</th><th scope="col" className="num">{inRupees ? 'Rupees' : 'Sold, L'}</th></tr></thead><tbody>{days.map((d) => <tr key={d.day}><td>{d.name}</td><td className="num">{inRupees ? d.text : litres(d.sold)}</td></tr>)}</tbody></table></div>
      ) : (
        <div className="plot">
          {lines.map((v) => <div key={v} className="gridline" style={{ bottom: `${(v / top) * 100}%` }}><span>{litres(v)}</span></div>)}
          <div className="bars">{days.map((d, i) => (
            <button key={d.day} type="button" className={on === i ? 'on' : undefined} aria-label={`${d.name}: ${inRupees ? d.text : `${litres(d.sold)} litres sold`}`} onMouseEnter={() => setOn(i)} onMouseLeave={() => setOn(null)} onFocus={() => setOn(i)} onBlur={() => setOn(null)} onClick={() => setOn(i)}>
              <i style={{ height: `${(d.sold / top) * 100}%` }} />{(days.length - 1 - i) % every === 0 && <small>{d.name}</small>}
            </button>
          ))}</div>
          {at && <div className="tip" style={{ left: `${mid}%`, transform: `translateX(${mid < 20 ? '0' : mid > 80 ? '-100%' : '-50%'})` }}><b>{at.text}{!inRupees && ' sold'}</b> {byMonth ? 'in' : 'on'} {at.name}</div>}
        </div>
      )}
    </>
  );
}
