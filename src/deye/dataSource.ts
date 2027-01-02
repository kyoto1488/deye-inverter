import type { Info, State } from './apiTypes.js';

/** In milliseconds. Readings fail now and then, and loggers skip a transmission sometimes. That is not worth a warning. */
const OUTDATED_AFTER = 20 * 60_000;

export interface Reading {
  info: Info;
  state: State;
}

/**
 * A way to read the inverter. There are several of them, and the rest of the plugin does not care which one is used.
 */
export interface DataSource {
  /** How the log calls it. */
  readonly name: string;

  /** The time from the beginning of a reading to the beginning of the next one, in milliseconds. */
  readonly interval: number;

  /**
   * Rejects if the inverter cannot be read at the moment.
   */
  read(): Promise<Reading>;
}

/**
 * After some time, the last values do not tell anything about the inverter anymore.
 */
export function isOutdated(measuredAt: number): boolean {
  return Date.now() - measuredAt > OUTDATED_AFTER;
}
