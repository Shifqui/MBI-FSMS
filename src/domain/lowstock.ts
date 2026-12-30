import { addDays, daysBetween, isSunday, shortDay } from './time';
import { litres } from './numbers';

export type TankShape = { capacity: number; safeFillPct: number; deadStockPct: number };
export type LowRules = { lowDays: number; veryLowDays: number; offDayExtraDays: number; leadDays: number };

export const safeFill = (t: TankShape) => (t.capacity * t.safeFillPct) / 100;
export const deadStock = (t: TankShape) => (t.capacity * t.deadStockPct) / 100;

/** The next day that counts: not a Sunday, not a holiday (L5) */
export function nextWorkingDay(after: string, holidays: ReadonlySet<string>): string {
  let day = addDays(after, 1);
  while (isSunday(day) || holidays.has(day)) day = addDays(day, 1);
  return day;
}

function arrivalFor(orderDay: string, leadDays: number, holidays: ReadonlySet<string>): string {
  let day = orderDay;
  for (let i = 0; i < leadDays; i++) day = nextWorkingDay(day, holidays);
  return day;
}

/**
 * Days are counted from the last close. Stock is checked once a night, so the question is whether the fuel
 * would still last if the order waited one more night.
 */
export function orderCalendar(lastClose: string, today: string, leadDays: number, holidays: ReadonlySet<string>) {
  const night = addDays(today, -1) > lastClose ? addDays(today, -1) : lastClose;
  const orderDay = nextWorkingDay(night, holidays), arrives = arrivalFor(orderDay, leadDays, holidays);
  const lateArrival = arrivalFor(nextWorkingDay(addDays(night, 1), holidays), leadDays, holidays);
  return { orderDay, arrives, extraDays: Math.max(0, daysBetween(lastClose, lateArrival) - (2 + leadDays)) };
}

export type LowCheck = {
  level: 'ok' | 'low' | 'very_low';
  usable: number;
  daysLeft: number;
  /** The tank is low below this many litres */
  lowBelow: number;
  orderDay: string;
  arrives: string;
};

/**
 * atClose: the last closing stock plus deliveries and adjustments since.
 * now: the same, minus what later meter readings show was sold. It never makes a tank low, because stock is checked only at the close (L12).
 */
export function checkLow(t: TankShape, atClose: number, now: number, dailyUse: number, lastClose: string, today: string, rules: LowRules, holidays: ReadonlySet<string>): LowCheck {
  const { orderDay, arrives, extraDays } = orderCalendar(lastClose, today, rules.leadDays, holidays);
  const dead = deadStock(t), need = rules.lowDays + extraDays * rules.offDayExtraDays;
  const usable = Math.max(0, now - dead), daysLeft = usable / dailyUse, daysAtClose = (atClose - dead) / dailyUse;
  return {
    level: daysAtClose < rules.veryLowDays ? 'very_low' : daysAtClose < need ? 'low' : 'ok',
    usable, daysLeft, lowBelow: dead + need * dailyUse, orderDay, arrives,
  };
}

/** L6 and L7: what to order, and whether it will fit when the truck comes */
export function orderPlan(t: TankShape, atClose: number, dailyUse: number, orderLitres: number, lastClose: string, check: LowCheck): string {
  const on = shortDay(check.arrives), dead = deadStock(t), fitsAt = safeFill(t) - orderLitres;
  const opens = atClose - (daysBetween(lastClose, check.arrives) - 1) * dailyUse, closes = opens - dailyUse;
  const order = `Order on ${shortDay(check.orderDay)} for ${on}. `;
  if (opens < dead) return `${order}The tank may run out before ${on}.`;
  return order
    + `Before the delivery, the tank should hold about ${litres(opens)} L when ${on} opens `
    + (closes < dead ? 'and may run out before it closes. ' : `and ${litres(closes)} L when it closes. `)
    + (fitsAt < 0 ? `The tank can never take ${litres(orderLitres)} L.`
      : opens <= fitsAt ? `${litres(orderLitres)} L fits at any time that day.`
      : `Another ${litres(opens - fitsAt)} L must be sold that day before ${litres(orderLitres)} L fits.`);
}

export const lasts = (daysLeft: number) => (daysLeft < 1 ? `about ${Math.max(1, Math.round(daysLeft * 24))} hours` : `about ${daysLeft.toFixed(1)} days`);
