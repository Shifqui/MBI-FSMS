import { round2 } from './numbers';
import { addDays, daysBetween, monthEnd } from './time';

export type PayKind = 'month' | 'day' | 'shift';
export const PAY_KINDS: Record<PayKind, string> = { month: 'By the month', day: 'By the day', shift: 'By the shift' };
/** Rs 45,000 a month */
export const PAY_UNITS: Record<PayKind, string> = { month: 'a month', day: 'a day', shift: 'a shift' };

/** W4: absent is any time off without pay */
export type Status = 'present' | 'leave' | 'absent';
export const STATUS_NAMES: Record<Status, string> = { present: 'At work', leave: 'On paid leave', absent: 'Absent, without pay' };

/** One shift of one person. No times: the whole day. */
export type Mark = { day: string; starts: string | null; ends: string | null; status: Status; overtime: number };
/** Days can be parts of a day: someone who misses one of their two shifts is absent for half a day */
export type Work = { days: number; shifts: number; leaveDays: number; leaveShifts: number; absentDays: number; overtimeHours: number };

const RANK: Status[] = ['absent', 'leave', 'present'];

/** W5: shifts that run at the same time, such as those of Pumps 2 and 3, are one shift of the person who works them */
export function tally(marks: Mark[]): Work {
  const w: Work = { days: 0, shifts: 0, leaveDays: 0, leaveShifts: 0, absentDays: 0, overtimeHours: 0 };
  for (const list of Map.groupBy(marks, (m) => m.day).values()) {
    const turns: { ends: string; status: Status }[] = [];
    for (const m of [...list].sort((a, b) => (a.starts ?? '').localeCompare(b.starts ?? ''))) {
      const last = turns.at(-1), ends = m.ends ?? '24:00';
      if (last && (m.starts ?? '') < last.ends) {
        if (ends > last.ends) last.ends = ends;
        if (RANK.indexOf(m.status) > RANK.indexOf(last.status)) last.status = m.status;
      } else turns.push({ ends, status: m.status });
      w.overtimeHours += m.overtime;
    }
    const of = (s: Status) => turns.filter((t) => t.status === s).length;
    w.shifts += of('present'); w.leaveShifts += of('leave');
    w.days += of('present') / turns.length; w.leaveDays += of('leave') / turns.length; w.absentDays += of('absent') / turns.length;
  }
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, round2(v)])) as Work;
}

/** W6: the part of a month a person was employed for */
export function partOfMonth(month: string, startedOn: string, leftOn: string | null): number {
  const last = monthEnd(month), from = startedOn > month ? startedOn : month, to = leftOn && leftOn < last ? leftOn : last;
  return Math.max(0, daysBetween(from, addDays(to, 1))) / daysBetween(month, addDays(last, 1));
}

export type Pay = { kind: PayKind; rupees: number; allowance: number; overtimeRate: number; epf: boolean };
/** monthDays: one day without pay takes off this part of a month's pay. The rest are percentages. */
export type PayRules = { monthDays: number; epfStaff: number; epfStation: number; etf: number };
export type Salary = {
  base: number; allowance: number; overtime: number; plus: number; minus: number;
  /** W7: what EPF and ETF are worked out from: the pay and the allowance, without overtime and bonuses */
  epfBase: number; epfStaff: number; epfStation: number; etf: number;
  advance: number;
  /** Below zero when more is taken off than the person earned */
  net: number;
};

/** W5 to W9. owed: advances that have not been taken off a salary yet. What does not fit stays for the next one. */
export function salary(x: { pay: Pay; work: Work; part: number; plus: number; minus: number; owed: number; rules: PayRules }): Salary {
  const { pay, work, rules, part, plus, minus } = x, share = (of: number, pct: number) => round2((of * pct) / 100);
  const base = round2(pay.kind === 'month' ? Math.max(0, pay.rupees * part - (pay.rupees / rules.monthDays) * work.absentDays)
    : pay.rupees * (pay.kind === 'day' ? work.days + work.leaveDays : work.shifts + work.leaveShifts));
  const allowance = round2(pay.allowance * part), overtime = round2(work.overtimeHours * pay.overtimeRate), epfBase = pay.epf ? round2(base + allowance) : 0, epfStaff = share(epfBase, rules.epfStaff);
  const before = round2(base + allowance + overtime + plus - minus - epfStaff), advance = Math.max(0, Math.min(x.owed, before));
  return { base, allowance, overtime, plus, minus, epfBase, epfStaff, epfStation: share(epfBase, rules.epfStation), etf: share(epfBase, rules.etf), advance, net: round2(before - advance) };
}
