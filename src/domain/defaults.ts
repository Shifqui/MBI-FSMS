// Every starting value that a person may still want to change, in one place.
// `rule` is the number in the "Fuel stock rules for one station" document and `status` is what it says there. M rules are in docs/sales-and-cash-rules.md, K rules in docs/credit-rules.md, W rules in docs/staff-rules.md, E rules in docs/expenses-and-bank-rules.md and B rules in docs/report-rules.md.
// The types of expenses a station starts with are in db/migrations/009_expenses.sql. The rest are added on the Expenses page.
// After the first start these are rows in the database: the owner changes them on the Limits page,
// and the manager or owner changes fuels, tanks, pumps and shift times on the Setup page.

/** Law: set by law, so it changes only when the law does */
export type Status = 'Confirmed' | 'Proposal' | 'Open' | 'Law';

export type SettingName =
  | 'closing_time'
  | 'adjust_alone_litres'
  | 'unusual_sales_factor'
  | 'average_days'
  | 'low_days'
  | 'very_low_days'
  | 'off_day_extra_days'
  | 'delivery_lead_days'
  | 'water_limit_cm'
  | 'closed_meter_corrections'
  | 'money_difference_rupees'
  | 'vat_percent'
  | 'epf_staff_pct'
  | 'epf_station_pct'
  | 'etf_pct'
  | 'unpaid_day_divisor'
  | 'day_allowance_in_salary'
  | 'short_from_salary'
  | 'advance_limit_rupees'
  | 'advance_limit_days'
  | 'expense_day_limit'
  | 'cash_expense_limit'
  | 'cash_bank_days'
  | 'cash_keep_rupees'
  | 'card_money_days'
  | 'message_reminder_time';

export type SettingSpec = {
  label: string;
  help: string;
  rule: string;
  status: Status;
  kind: 'number' | 'whole' | 'time' | 'switch';
  unit?: string;
  min?: number;
  max?: number;
  /** One value for each fuel, not one for the station */
  perFuel?: boolean;
  value: string;
};

export const SETTINGS: Record<SettingName, SettingSpec> = {
  low_days: {
    label: 'Low stock level', help: 'A tank is low with less than this many days of usable fuel.',
    rule: 'L2, L9', status: 'Confirmed', kind: 'number', unit: 'days', min: 0.5, max: 30, perFuel: true, value: '3',
  },
  very_low_days: {
    label: 'Very low level', help: 'Either tank is very low with less than this many days of usable fuel.',
    rule: 'L10', status: 'Confirmed', kind: 'number', unit: 'days', min: 0, max: 30, value: '1',
  },
  off_day_extra_days: {
    label: 'Extra before a Sunday or holiday', help: 'The low level goes up by this much for each day without deliveries before the truck can come.',
    rule: 'L11', status: 'Confirmed', kind: 'number', unit: 'days', min: 0, max: 5, value: '1',
  },
  average_days: {
    label: 'Days used for average sales', help: 'Until this many days are closed, the normal daily sales of each fuel are used instead.',
    rule: 'L3', status: 'Confirmed', kind: 'whole', unit: 'days', min: 1, max: 60, value: '7',
  },
  delivery_lead_days: {
    label: 'Days from order to delivery', help: 'Sundays and holidays do not count.',
    rule: 'L5', status: 'Confirmed', kind: 'whole', unit: 'days', min: 1, max: 14, value: '1',
  },
  adjust_alone_litres: {
    label: 'Adjustment the manager can make alone', help: 'The owner approves anything above this.',
    rule: 'C5, P8', status: 'Confirmed', kind: 'number', unit: 'litres', min: 0, max: 1000, value: '10',
  },
  unusual_sales_factor: {
    label: 'Unusual meter reading', help: 'A reading is checked with the person when it is more than this many times the nozzle’s usual day.',
    rule: 'R8', status: 'Confirmed', kind: 'number', unit: 'times', min: 1, max: 20, value: '3',
  },
  water_limit_cm: {
    label: 'Water in a tank', help: 'The manager and the owner see a warning when a tank has more water than this.',
    rule: 'R11', status: 'Confirmed', kind: 'number', unit: 'cm', min: 0, max: 50, value: '2.5',
  },
  closing_time: {
    label: 'Closing time', help: 'The day closes at this time. The last shift reading of each nozzle is its closing reading.',
    rule: 'R1', status: 'Confirmed', kind: 'time', value: '22:00',
  },
  closed_meter_corrections: {
    label: 'Correct a meter reading after the day is closed', help: 'When this is on, the manager can ask and the owner approves. When it is off, a closed reading is final.',
    rule: 'C11', status: 'Confirmed', kind: 'switch', value: 'on',
  },
  money_difference_rupees: {
    label: 'Money short or over', help: 'When the money of a shift is out by more than this, the manager writes down why. The owner sees every shift that is short, also below this.',
    rule: 'M7', status: 'Confirmed', kind: 'number', unit: 'rupees', min: 0, max: 100_000, value: '100',
  },
  vat_percent: {
    label: 'VAT on a tax invoice', help: 'The fuel price already holds this VAT. It is shown apart on a tax invoice. Invoices that are already made keep theirs.',
    rule: 'K15', status: 'Confirmed', kind: 'number', unit: 'percent', min: 0, max: 50, value: '18',
  },
  // EPF and ETF as the EPF Department and the ETF Board gave them on 30 December 2026: epf.lk and etfb.lk
  epf_staff_pct: {
    label: 'EPF from the salary', help: 'Taken off each salary. It is worked out from the pay and the allowances, not from overtime or a bonus. A change counts for every month whose salaries are not sent yet.',
    rule: 'W7', status: 'Law', kind: 'number', unit: 'percent', min: 0, max: 100, value: '8',
  },
  epf_station_pct: {
    label: 'EPF from the station', help: 'Paid by the station on top of each salary. A change counts for every month whose salaries are not sent yet.',
    rule: 'W7', status: 'Law', kind: 'number', unit: 'percent', min: 0, max: 100, value: '12',
  },
  etf_pct: {
    label: 'ETF from the station', help: 'Paid by the station on top of each salary. A change counts for every month whose salaries are not sent yet.',
    rule: 'W7', status: 'Law', kind: 'number', unit: 'percent', min: 0, max: 100, value: '3',
  },
  unpaid_day_divisor: {
    label: 'Days in a month’s pay', help: 'For people who are paid by the month. With 30, a day without pay takes off one thirtieth of the month’s pay, and covering for someone adds as much. A change counts for every month whose salaries are not sent yet.',
    rule: 'W6', status: 'Confirmed', kind: 'whole', unit: 'days', min: 20, max: 31, value: '30',
  },
  day_allowance_in_salary: {
    label: 'Daily refreshment money with the salary', help: 'On: it is added to the salary. Off: it is given in cash on the day, and the salary only shows it. A change counts for every month whose salaries are not sent yet.',
    rule: 'W6', status: 'Confirmed', kind: 'switch', value: 'off',
  },
  short_from_salary: {
    label: 'Take money short off the salary', help: 'On: when an operator is short in a shift by more than the limit for money short or over, all of it is taken off their salary. Off: the salaries leave it out. A change counts for every month whose salaries are not sent yet.',
    rule: 'W15', status: 'Confirmed', kind: 'switch', value: 'on',
  },
  advance_limit_rupees: {
    label: 'Advance the manager can give alone', help: 'What one person can take in the first days of a month. The owner approves anything above this.',
    rule: 'W9', status: 'Confirmed', kind: 'number', unit: 'rupees', min: 0, max: 1_000_000, value: '20000',
  },
  advance_limit_days: {
    label: 'Days this limit counts', help: 'With 20, it counts from the 1st to the 20th of each month. After that, a person can take up to the salary of the month.',
    rule: 'W9', status: 'Confirmed', kind: 'whole', unit: 'days', min: 0, max: 31, value: '20',
  },
  expense_day_limit: {
    label: 'Expenses of one day', help: 'The owner sees every day with more than this. Nothing has to be approved.',
    rule: 'E3', status: 'Confirmed', kind: 'number', unit: 'rupees', min: 0, max: 10_000_000, value: '5000',
  },
  // Section 10(2A) of the Inland Revenue Act, read on 30 December 2026: ft.lk/columns/Rs-500-000-payment-rule-When-cash-can-cost-you-more-in-tax/4-800991
  cash_expense_limit: {
    label: 'Expense in cash', help: 'From this amount on, to one person on one day or for one bill, the tax office does not accept a cost that was paid in cash. Only the owner can enter one.',
    rule: 'E4', status: 'Law', kind: 'number', unit: 'rupees', min: 1, max: 100_000_000, value: '500000',
  },
  cash_bank_days: {
    label: 'Days to take cash to the bank', help: 'With 1, the cash of a day has to be at the bank by the end of the next day. After that, the manager and the owner see a warning.',
    rule: 'E9', status: 'Confirmed', kind: 'whole', unit: 'days', min: 0, max: 14, value: '1',
  },
  cash_keep_rupees: {
    label: 'Cash that can stay at the station', help: 'For small expenses. There is no warning about old cash up to this amount.',
    rule: 'E9', status: 'Open', kind: 'number', unit: 'rupees', min: 0, max: 10_000_000, value: '5000',
  },
  card_money_days: {
    label: 'Days for card money to reach the bank', help: 'Saturdays, Sundays and holidays do not count. After that, the manager and the owner see a warning.',
    rule: 'E10', status: 'Confirmed', kind: 'whole', unit: 'days', min: 0, max: 30, value: '3',
  },
  message_reminder_time: {
    label: 'Reminder for the daily message', help: 'The message with the sales of the day before goes out before 9:30 AM. From this time on, the manager and the owner see a reminder when it has not gone out.',
    rule: 'B13', status: 'Confirmed', kind: 'time', value: '09:00',
  },
};

export const STATION_NAME = 'MBI Fuel Station';

export const FUELS = [
  { name: 'Petrol 92', shortCode: '92', supplierCode: 'LP92', orderLitres: 6600, normalDailyLitres: 1800, lowDays: '2.5', lowDaysStatus: 'Confirmed' as Status },
  { name: 'Auto Diesel', shortCode: 'AD', supplierCode: 'LAD', orderLitres: 6600, normalDailyLitres: 1000, lowDays: '3', lowDaysStatus: 'Confirmed' as Status },
];

/** T8 and T6: 2,000 imperial gallons, filled to 95% at most, with 5% dead stock */
export const TANKS = [
  { name: 'Tank 1', fuel: 'Petrol 92', capacityLitres: 9092, safeFillPct: 95, deadStockPct: 5 },
  { name: 'Tank 2', fuel: 'Auto Diesel', capacityLitres: 9092, safeFillPct: 95, deadStockPct: 5 },
];

const MAIN_SHIFTS = [{ starts: '05:00', ends: '13:30' }, { starts: '13:30', ends: '21:30' }];
const PEAK_SHIFTS = [{ starts: '07:00', ends: '11:00' }, { starts: '16:00', ends: '20:30' }];

/** T4 and T5, with the shifts in R12 */
export const PUMPS = [
  { name: 'Pump 1', nozzles: [{ name: 'Nozzle 1', tank: 'Tank 1' }, { name: 'Nozzle 2', tank: 'Tank 2' }], shifts: MAIN_SHIFTS },
  { name: 'Pump 2', nozzles: [{ name: 'Nozzle 1', tank: 'Tank 1' }], shifts: PEAK_SHIFTS },
  { name: 'Pump 3', nozzles: [{ name: 'Nozzle 1', tank: 'Tank 2' }], shifts: PEAK_SHIFTS },
];

/** D11: filled in on the delivery form, where it can still be changed */
export const SUPPLIER = 'Sinopec';
/** B6: the profit uses this cost */
export const COST_HINT = 'What the invoice comes to after the discount, with VAT, divided by its litres';

export const ADJUSTMENT_KINDS = ['Spill', 'Tank cleaning', 'Other'];
