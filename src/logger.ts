import type { Logging } from 'homebridge';

/** Every level also includes the ones before it. */
const VERBOSITY = { error: 0, warn: 1, info: 2, debug: 3 };

type Level = keyof typeof VERBOSITY;

/** What the plugin needs of the log of Homebridge. */
export type Logger = Pick<Logging, Level>;

/**
 * Only writes what the level from the config includes. Homebridge itself hides debug messages, unless it runs in debug mode
 * with all its plugins. That is why they become normal messages here, with a mark. They contain answers of devices and
 * servers, but even those have to stay on one line.
 */
export function createLogger(homebridge: Logging, level: Level): Logger {
  // The config contains any text, or none
  const verbosity = VERBOSITY[level] ?? VERBOSITY.info;
  const allow = (from: Level, write: Logging['info']) => verbosity >= VERBOSITY[from] ? write : () => {};

  return {
    error: allow('error', homebridge.error),
    warn: allow('warn', homebridge.warn),
    info: allow('info', homebridge.info),
    debug: allow('debug', (message, ...parameters) => homebridge.info(`[debug] ${message.replace(/\s+/g, ' ')}`, ...parameters)),
  };
}

/**
 * Measures for the log how long something takes, for example "1.4 s".
 */
export function startStopwatch(): () => string {
  const start = performance.now();

  return () => `${((performance.now() - start) / 1000).toFixed(1)} s`;
}
