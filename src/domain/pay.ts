import { round2 } from './numbers';
import { addDays, daysBetween, monthEnd } from './time';

export type PayKind = 'month' | 'day' | 'shift';
export const PAY_KINDS: Record<PayKind, string> = { month: 'By the month', day: 'By the day', shift: 'By the shift' };
/** Rs 45,000 a month */
export const PAY_UNITS: Record<PayKind, string> = { month: 'a month', day: 'a day', shift: 'a shift' };

/** W4: cover is a shift taken over from someone who is absent. swapped is time off that two people settle between themselves. */
export type Status = 'present' | 'cover' | 'swapped' | 'absent' | 'leave';
export const STATUS_NAMES: Record<Status, string> = { present: 'At work', cover: 'Covers for someone, paid extra', swapped: 'Off, swapped with someone', absent: 'Absent, without pay', leave: 'On paid leave' };
export const wasHere = (s: Status) => s === 'present' || s === 'cover';

/** One shift of one person. No times: the whole day. */
export type Mark = { day: string; starts: string | null; ends: string | null; status: Status; overtime: number };
/** Days can be parts of a day: someone who misses one of their two shifts is absent for half a day. shifts holds the covered ones too, and presentDays every day on which the person came. */
export type Work = { days: number; shifts: number; leaveDays: number; leaveShifts: number; absentDays: number; coverDays: number; presentDays: number; overtimeHours: number };

const RANK: Status[] = ['absent', 'swapped', 'leave', 'present'];
const LONG_SHIFT = 6 * 60;
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** W5: covering a shift counts as a day, and a short one, such as the morning peak of Pumps 2 and 3, as half a day */
export const coverValue = (m: Pick<Mark, 'starts' | 'ends'>) => (m.starts && m.ends && minutes(m.ends) - minutes(m.starts) < LONG_SHIFT ? 0.5 : 1);

/** W5: shifts that run at the same time, such as those of Pumps 2 and 3, are one shift of the person who works them. A covered shift always counts by itself. */
export function tally(marks: Mark[]): Work {
  const w: Work = { days: 0, shifts: 0, leaveDays: 0, leaveShifts: 0, absentDays: 0, coverDays: 0, presentDays: 0, overtimeHours: 0 };
  for (const list of Map.groupBy(marks, (m) => m.day).values()) {
    const turns: { ends: string; status: Status }[] = [], covers = list.filter((m) => m.status === 'cover');
    for (const m of list.filter((x) => x.status !== 'cover').sort((a, b) => (a.starts ?? '').localeCompare(b.starts ?? ''))) {
      const last = turns.at(-1), ends = m.ends ?? '24:00';
      if (last && (m.starts ?? '') < last.ends) {
        if (ends > last.ends) last.ends = ends;
        if (RANK.indexOf(m.status) > RANK.indexOf(last.status)) last.status = m.status;
      } else turns.push({ ends, status: m.status });
    }
    const of = (s: Status) => turns.filter((t) => t.status === s).length, part = (s: Status) => (turns.length ? of(s) / turns.length : 0);
    w.shifts += of('present') + covers.length; w.leaveShifts += of('leave');
    w.days += part('present'); w.leaveDays += part('leave'); w.absentDays += part('absent');
    w.coverDays += covers.reduce((sum, m) => sum + coverValue(m), 0);
    w.presentDays += list.some((m) => wasHere(m.status)) ? 1 : 0;
    w.overtimeHours += list.reduce((sum, m) => sum + m.overtime, 0);
  }
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, round2(v)])) as Work;
}

/** W6: the part of a month a person was employed for */
export function partOfMonth(month: string, startedOn: string, leftOn: string | null): number {
  const last = monthEnd(month), from = startedOn > month ? startedOn : month, to = leftOn && leftOn < last ? leftOn : last;
  return Math.max(0, daysBetween(from, addDays(to, 1))) / daysBetween(month, addDays(last, 1));
}

/** allowance: rupees a month. dayAllowance: rupees for each day the person comes, for refreshments. */
export type Pay = { kind: PayKind; rupees: number; allowance: number; dayAllowance: number; overtimeRate: number; epf: boolean };
/** monthDays: a day without pay takes off this part of a month's pay. dayAllowanceInSalary: off when it is given in cash on the day. The rest are percentages. */
export type PayRules = { monthDays: number; dayAllowanceInSalary: boolean; epfStaff: number; epfStation: number; etf: number };
export type Salary = {
  base: number; allowance: number; /** Shifts taken over from someone who was absent */ cover: number; overtime: number;
  /** Zero when it is given in cash on the day */
  dayAllowance: number;
  plus: number; minus: number;
  /** W7: what EPF and ETF are worked out from: everything for normal work, without overtime and bonuses */
  epfBase: number; epfStaff: number; epfStation: number; etf: number;
  /** W15: money short at the pumps. Below zero when some of it is given back. */
  short: number;
  advance: number;
  /** Below zero when more is taken off than the person earned */
  net: number;
};

/** W5 to W9 and W15. short and owed: money short and advances that have not been taken off a salary yet. What does not fit stays for the next one. */
export function salary(x: { pay: Pay; work: Work; part: number; plus: number; minus: number; short: number; owed: number; rules: PayRules }): Salary {
  const { pay, work, rules, part, plus, minus } = x, share = (of: number, pct: number) => round2((of * pct) / 100), monthly = pay.kind === 'month';
  const factor = monthly ? Math.max(0, part - work.absentDays / rules.monthDays) : part;
  const base = round2(monthly ? pay.rupees * factor : pay.rupees * (pay.kind === 'day' ? work.days + work.leaveDays : work.shifts + work.leaveShifts));
  // Pay by the shift already holds the covered shifts
  const allowance = round2(pay.allowance * factor), cover = round2(monthly ? ((pay.rupees + pay.allowance) / rules.monthDays) * work.coverDays : pay.kind === 'day' ? pay.rupees * work.coverDays : 0);
  const overtime = round2(work.overtimeHours * pay.overtimeRate), forDays = round2(pay.dayAllowance * work.presentDays), dayAllowance = rules.dayAllowanceInSalary ? forDays : 0;
  const epfBase = pay.epf ? round2(base + allowance + cover + forDays) : 0, epfStaff = share(epfBase, rules.epfStaff);
  const before = round2(base + allowance + cover + overtime + dayAllowance + plus - minus - epfStaff);
  const short = Math.min(x.short, Math.max(0, before)), left = round2(before - short), advance = Math.max(0, Math.min(x.owed, left));
  return { base, allowance, cover, overtime, dayAllowance, plus, minus, epfBase, epfStaff, epfStation: share(epfBase, rules.epfStation), etf: share(epfBase, rules.etf), short, advance, net: round2(left - advance) };
}
