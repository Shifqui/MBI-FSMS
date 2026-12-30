/** Litres and readings are kept to 2 decimals. Rounding after every sum keeps binary fractions out of the results. */
export const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** Reads a number a person typed. Commas and spaces are fine; anything else gives null. */
export function parseNumber(text: unknown): number | null {
  const clean = String(text ?? '').replace(/[,\s]/g, '');
  return /^\d{1,10}(\.\d{0,2})?$/.test(clean) ? Number(clean) : null;
}

const minus = (s: string) => s.replace('-', '\u2212');

/** 1,234 */
export const litres = (v: number) => minus((Math.round(v) || 0).toLocaleString('en-US'));

/** 1,234.5 L: for sums a person may check by hand, where rounded litres would not add up */
export const exactLitres = (v: number) => reading(v) + ' L';

/** 1 day, 2.5 days */
export const count = (v: number | string, unit: string) => `${v} ${Number(v) === 1 ? unit.replace(/s$/, '') : unit}`;

/** 1,234.5, or 1,234.56 when it was read to 2 decimals */
export const reading = (v: number) => minus(v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 }));

/** +8 L or −8 L */
export const signedLitres = (v: number) => (v > 0 ? '+' : '') + minus(v.toLocaleString('en-US', { maximumFractionDigits: 2 })) + ' L';

export const rupees = (v: number) =>
  'Rs ' + (v >= 1e6 ? (v / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' million' : v.toLocaleString('en-US', { maximumFractionDigits: 2 }));

/** Rs 1,234 or Rs 1,234.50: for money that is counted, so never shortened */
export const money = (v: number) => minus(`${v < 0 ? '-' : ''}Rs ${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`);

/** Rs 200 short, Rs 50 over, or No difference */
export const difference = (v: number) => (v === 0 ? 'No difference' : `${money(Math.abs(v))} ${v < 0 ? 'short' : 'over'}`);
