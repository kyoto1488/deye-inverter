import { syncBuiltinESMExports } from 'node:module';
import timers from 'node:timers/promises';

const { setTimeout: sleep } = timers;

/** The two minutes between two polls become a tenth of a second. */
timers.setTimeout = (delay, ...options) => sleep(delay / 1200, ...options);

syncBuiltinESMExports();

export { sleep };
