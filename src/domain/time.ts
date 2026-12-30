// All times are Sri Lankan (G4). Sri Lanka has no daylight saving, so the offset is fixed.
// A "day" is a plain YYYY-MM-DD string, so it never shifts with the server's own time zone.

const ZONE = 'Asia/Colombo';
const OFFSET = '+05:30';

const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function read(at: Date) {
  const p = Object.fromEntries(parts.formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export const dayOf = (at: Date) => read(at).day;
export const timeOf = (at: Date) => read(at).time;

/** The value of a datetime-local input: 2026-12-29T14:05 */
export const toLocalInput = (at: Date) => `${read(at).day}T${read(at).time}`;

export function fromLocalInput(text: unknown): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(text ?? ''))) return null;
  const at = new Date(String(text).slice(0, 16) + ':00' + OFFSET);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** The moment a Sri Lankan clock shows this time on this day */
export const at = (day: string, time: string) => new Date(`${day}T${time}:00${OFFSET}`);

export const isDay = (text: unknown): text is string =>
  /^\d{4}-\d{2}-\d{2}$/.test(String(text ?? '')) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().startsWith(String(text));

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** A month is its first day: 2026-12-01 */
export const monthOf = (day: string) => `${day.slice(0, 7)}-01`;
export const isMonth = (text: unknown): text is string => isDay(text) && text.endsWith('-01');
export function addMonths(month: string, n: number): string {
  const d = new Date(`${monthOf(month)}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
export const monthEnd = (month: string) => addDays(addMonths(month, 1), -1);
export const mondayOf = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

export const isSunday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() === 0;

const fmt = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
  return (day: string) => f.format(new Date(`${day}T00:00:00Z`)).replace(',', '');
};
/** Tue 29 Dec */
export const shortDay = fmt({ weekday: 'short', day: 'numeric', month: 'short' });
/** 29 Dec */
export const plainDay = fmt({ day: 'numeric', month: 'short' });
/** 29 December 2026 */
export const longDay = fmt({ day: 'numeric', month: 'long', year: 'numeric' });
/** December 2026 */
export const monthName = fmt({ month: 'long', year: 'numeric' });
/** Dec 2026, from 2026-12 */
const month = fmt({ month: 'short', year: 'numeric' });
export const shortMonth = (m: string) => month(`${m}-01`);

/** 10:05 PM */
export function clock(time: string): string {
  const [h, m] = time.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
/** 29 Dec, 10:05 PM */
export const moment = (when: Date) => `${plainDay(dayOf(when))}, ${clock(timeOf(when))}`;
/** 1st, 2nd, 20th */
export const ordinal = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
