import type { State } from './apiTypes.js';

/** In watts. The inverter reports almost 70 even if the battery is full and gets nothing according to its own electronics. */
const MIN_CHARGING_POWER = 100;

/** In percent. */
const LOW_LEVEL = 20;

export function isCharging({ power }: State): boolean {
  return power.battery <= -MIN_CHARGING_POWER;
}

export function isLow({ battery }: State): boolean {
  return battery.level < LOW_LEVEL;
}
