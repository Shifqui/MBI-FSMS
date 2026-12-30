import { round2 } from './numbers';

export type MeterEntry = {
  kind: 'start' | 'delivery' | 'shift' | 'closing' | 'test' | 'replaced' | 'reset' | 'rolled_over';
  reading: number | null;
  newReading: number | null;
  testLitres: number | null;
};

export type MeterRun = {
  /** Litres that went through the nozzle, before test litres come off */
  metered: number;
  test: number;
  /** V1: the rise in the meter minus test litres */
  sold: number;
  /** The lowest number the meter can show next (R6) */
  floor: number;
};

/**
 * Follows one nozzle's meter through a day, from its opening reading.
 * A replaced, reset or rolled-over meter ends one run at its last number and starts another at its new one.
 */
export function runMeter(opening: number, entries: MeterEntry[]): MeterRun {
  let from = opening, metered = 0, test = 0;
  for (const e of entries) {
    if (e.kind === 'test') { test += e.testLitres ?? 0; continue; }
    metered += (e.reading ?? from) - from;
    from = e.newReading ?? e.reading ?? from;
  }
  metered = round2(metered);
  test = round2(test);
  // Before the next reading comes in, a test can be larger than what the meter is known to have moved
  return { metered, test, sold: Math.max(0, round2(metered - test)), floor: from };
}

/** The first entry whose reading is lower than the number before it, or null when the run makes sense */
export function firstBreak<T extends MeterEntry>(opening: number, entries: T[]): T | null {
  let from = opening;
  for (const e of entries) {
    if (e.kind === 'test') continue;
    if ((e.reading ?? 0) < from) return e;
    from = e.newReading ?? e.reading ?? from;
  }
  return null;
}
