import type { State } from './apiTypes.js';

/** In watts. The inverter reports almost 70 even if the battery is full and gets nothing according to its own electronics. */
const MIN_CHARGING_POWER = 100;

/** In percent. */
const LOW_LEVEL = 20;
const FULL_LEVEL = 100;

/** In milliseconds. Without it, the remaining time would jump by hours whenever somebody boils water. */
const AVERAGING_PERIOD = 10 * 60_000;

/** In hours. It is only longer if almost nothing flows, and then it does not tell anything. */
const MAX_REMAINING_TIME = 100;

export function isCharging({ power }: State): boolean {
  return power.battery <= -MIN_CHARGING_POWER;
}

export function isLow({ battery }: State): boolean {
  return battery.level < LOW_LEVEL;
}

/**
 * A moving average of the current. It starts again when the battery begins or stops to be charged, and when the electricity
 * fails or returns.
 */
export function getAverageCurrent(state: State, previous: State | undefined): number {
  const current = state.current.battery;
  const average = previous?.battery.averageCurrent ?? NaN;

  if (!previous || Number.isNaN(average) || isCharging(previous) !== isCharging(state) || previous.gridConnected !== state.gridConnected) {
    return current;
  }

  // The cloud delivers the same measurement again until there is a new one, which does not change anything
  const elapsed = Math.max(state.measuredAt - previous.measuredAt, 0);
  const share = Math.exp(-elapsed / AVERAGING_PERIOD);

  return average * share + current * (1 - share);
}

/**
 * How long it takes until the battery is full, or during a power outage until the inverter switches off. In hours, or NaN if
 * neither of them is going to happen.
 *
 * The charge is a part of the capacity in ampere-hours, and the current tells how many of them come or go in an hour. Watts
 * would be less precise, because the voltage is higher while the battery is being charged.
 */
export function getRemainingTime(state: State): number {
  const { level, capacity, shutdownLevel, averageCurrent } = state.battery;
  const goal = isCharging(state) ? FULL_LEVEL : state.gridConnected === false ? shutdownLevel : NaN;

  // Both are negative while the battery is being charged
  const time = (level - goal) / 100 * capacity / averageCurrent;

  return time > 0 && time < MAX_REMAINING_TIME ? time : NaN;
}
