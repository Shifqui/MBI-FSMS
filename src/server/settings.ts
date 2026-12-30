import { SETTINGS, type SettingName } from '@/domain/defaults';
import { parseNumber } from '@/domain/numbers';
import type { PayRules } from '@/domain/pay';
import { dayOf, isDay, longDay } from '@/domain/time';
import type { Sql } from './db';
import { audit, need, one, RuleError, text, type Ctx } from './context';

export type SettingRow = { name: SettingName; fuelId: number | null; value: string; validFrom: string; changedAt: Date; changedBy: string | null };

/** The value in force now for each setting: the newest row wins (C7) */
export function currentSettings(sql: Sql): Promise<SettingRow[]> {
  return sql.query<SettingRow>(
    `select distinct on (s.name, s.fuel_id) s.name, s.fuel_id as "fuelId", s.value, s.valid_from::text as "validFrom", s.changed_at as "changedAt", u.name as "changedBy"
     from setting s left join app_user u on u.id = s.changed_by order by s.name, s.fuel_id, s.id desc`,
  );
}

export type Settings = {
  closingTime: string; adjustAlone: number; unusualFactor: number; averageDays: number;
  veryLowDays: number; offDayExtraDays: number; leadDays: number; waterLimit: number; closedMeterCorrections: boolean; moneyLimit: number; vatPercent: number;
  payRules: PayRules;
  /** W15 */
  shortFromSalary: boolean;
  /** W9: what the manager gives without the owner, and up to which day of a month */
  advanceLimit: { rupees: number; days: number };
  /** E3 */ expenseDayLimit: number; /** E4 */ cashExpenseLimit: number; /** E9 */ cashBankDays: number; cashKeep: number; /** E10 */ cardDays: number; /** B13 */ messageReminder: string;
  lowDays: (fuelId: number) => number;
};

export async function getSettings(sql: Sql): Promise<Settings> {
  const rows = await currentSettings(sql);
  const value = (name: SettingName, fuelId: number | null = null) => rows.find((r) => r.name === name && r.fuelId === fuelId)?.value ?? SETTINGS[name].value;
  return {
    closingTime: value('closing_time'),
    adjustAlone: Number(value('adjust_alone_litres')),
    unusualFactor: Number(value('unusual_sales_factor')),
    averageDays: Number(value('average_days')),
    veryLowDays: Number(value('very_low_days')),
    offDayExtraDays: Number(value('off_day_extra_days')),
    leadDays: Number(value('delivery_lead_days')),
    waterLimit: Number(value('water_limit_cm')),
    closedMeterCorrections: value('closed_meter_corrections') === 'on',
    moneyLimit: Number(value('money_difference_rupees')),
    vatPercent: Number(value('vat_percent')),
    payRules: { monthDays: Number(value('unpaid_day_divisor')), dayAllowanceInSalary: value('day_allowance_in_salary') === 'on', epfStaff: Number(value('epf_staff_pct')), epfStation: Number(value('epf_station_pct')), etf: Number(value('etf_pct')) },
    shortFromSalary: value('short_from_salary') === 'on',
    advanceLimit: { rupees: Number(value('advance_limit_rupees')), days: Number(value('advance_limit_days')) },
    expenseDayLimit: Number(value('expense_day_limit')),
    cashExpenseLimit: Number(value('cash_expense_limit')),
    cashBankDays: Number(value('cash_bank_days')),
    cashKeep: Number(value('cash_keep_rupees')),
    cardDays: Number(value('card_money_days')),
    messageReminder: value('message_reminder_time'),
    lowDays: (fuelId) => Number(value('low_days', fuelId)),
  };
}

export async function changeSetting(ctx: Ctx, name: SettingName, fuelId: number | null, raw: unknown) {
  need(ctx, 'changeLimits');
  const spec = SETTINGS[name];
  if (!spec || !!spec.perFuel !== (fuelId != null)) throw new RuleError('This limit does not exist.');
  const value = String(raw ?? '').trim(), n = parseNumber(value);
  const bad = (message: string) => new RuleError(message, { value: message });
  if (spec.kind === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw bad('Enter a time.');
  if (spec.kind === 'switch' && value !== 'on' && value !== 'off') throw bad('Choose on or off.');
  if (spec.kind === 'number' || spec.kind === 'whole') {
    if (n == null || (spec.kind === 'whole' && !Number.isInteger(n))) throw bad(spec.kind === 'whole' ? 'Enter a whole number.' : 'Enter a number.');
    if (n < spec.min! || n > spec.max!) throw bad(`Enter a number from ${spec.min} to ${spec.max}.`);
  }
  const clean = n == null || spec.kind === 'time' ? value : String(n);
  const old = (await currentSettings(ctx.sql)).find((r) => r.name === name && r.fuelId === fuelId);
  if (old?.value === clean) return;
  const fuel = fuelId == null ? null : await one(ctx.sql.query<{ name: string }>('select name from fuel where id = $1', [fuelId]));
  await insertSetting(ctx.sql, { name, fuelId, value: clean, day: dayOf(ctx.now), by: ctx.user.id, now: ctx.now });
  await audit(ctx, {
    action: 'limit changed', subject: 'setting', old: old?.value, new: clean,
    summary: `${spec.label}${fuel ? `, ${fuel.name}` : ''}: ${old?.value ?? spec.value} to ${clean}`,
  });
}

export const insertSetting = (sql: Sql, s: { name: SettingName; fuelId: number | null; value: string; day: string; by: number | null; now: Date }) =>
  sql.query('insert into setting (name, fuel_id, value, valid_from, changed_by, changed_at) values ($1, $2, $3, $4, $5, $6)', [s.name, s.fuelId, s.value, s.day, s.by, s.now]);

export type Holiday = { id: number; day: string; name: string };
export const listHolidays = (sql: Sql, from = '0001-01-01') =>
  sql.query<Holiday>('select id, day::text as day, name from holiday where removed_at is null and day >= $1 order by day', [from]);

export async function addHoliday(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, 'setUp');
  if (!isDay(input.day)) throw new RuleError('Choose a date.', { day: 'Choose a date.' });
  const name = text(input.name, 'name', 'Enter the name of the holiday.', 80);
  if (await one(ctx.sql.query('select 1 from holiday where day = $1 and removed_at is null', [input.day]))) {
    throw new RuleError('This date is already in the list.', { day: 'This date is already in the list.' });
  }
  const [{ id }] = await ctx.sql.query<{ id: number }>('insert into holiday (day, name, entered_by, entered_at) values ($1, $2, $3, $4) returning id', [input.day, name, ctx.user.id, ctx.now]);
  await audit(ctx, { action: 'holiday added', subject: 'holiday', id, new: { day: input.day, name }, summary: `${name}, ${longDay(input.day)}` });
}

export async function removeHoliday(ctx: Ctx, id: number) {
  need(ctx, 'setUp');
  const row = await one(ctx.sql.query<Holiday>('update holiday set removed_by = $2, removed_at = $3 where id = $1 and removed_at is null returning id, day::text as day, name', [id, ctx.user.id, ctx.now]));
  if (row) await audit(ctx, { action: 'holiday removed', subject: 'holiday', id, old: { day: row.day, name: row.name }, summary: `${row.name}, ${longDay(row.day)}` });
}
