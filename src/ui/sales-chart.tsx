'use client';

import { useState } from 'react';
import { litres } from '@/domain/numbers';
import { plainDay } from '@/domain/time';

/** Litres sold each closed day. One series, so one colour and no legend; the table shows the same numbers. */
export function SalesChart({ days }: { days: { day: string; sold: number }[] }) {
  const [on, setOn] = useState<number | null>(null), [table, setTable] = useState(false);
  const most = Math.max(1, ...days.map((d) => d.sold)), step = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000].find((s) => most / s <= 5) ?? Math.ceil(most / 5);
  const top = Math.ceil(most / step) * step, lines = Array.from({ length: top / step + 1 }, (_, i) => i * step), every = days.length > 10 ? 7 : 1;
  const at = on == null ? null : days[on], mid = on == null ? 0 : ((on + 0.5) / days.length) * 100;
  return (
    <>
      <div className="line"><h3>Litres sold each day</h3><button type="button" className="button link" onClick={() => setTable(!table)}>{table ? 'Show as a chart' : 'Show as a table'}</button></div>
      {table ? (
        <div className="scroll"><table><thead><tr><th scope="col">Day</th><th scope="col" className="num">Sold, L</th></tr></thead><tbody>{days.map((d) => <tr key={d.day}><td>{plainDay(d.day)}</td><td className="num">{litres(d.sold)}</td></tr>)}</tbody></table></div>
      ) : (
        <div className="plot">
          {lines.map((v) => <div key={v} className="gridline" style={{ bottom: `${(v / top) * 100}%` }}><span>{litres(v)}</span></div>)}
          <div className="bars">{days.map((d, i) => (
            <button key={d.day} type="button" className={on === i ? 'on' : undefined} aria-label={`${plainDay(d.day)}: ${litres(d.sold)} litres sold`} onMouseEnter={() => setOn(i)} onMouseLeave={() => setOn(null)} onFocus={() => setOn(i)} onBlur={() => setOn(null)} onClick={() => setOn(i)}>
              <i style={{ height: `${(d.sold / top) * 100}%` }} />{(days.length - 1 - i) % every === 0 && <small>{plainDay(d.day)}</small>}
            </button>
          ))}</div>
          {at && <div className="tip" style={{ left: `${mid}%`, transform: `translateX(${mid < 20 ? '0' : mid > 80 ? '-100%' : '-50%'})` }}><b>{litres(at.sold)} L sold</b> on {plainDay(at.day)}</div>}
        </div>
      )}
    </>
  );
}
