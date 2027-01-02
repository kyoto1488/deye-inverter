import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Logging } from 'homebridge';

import type { Info, State } from './apiTypes.js';
import { getAverageCurrent } from './battery.js';
import { isOutdated, type DataSource, type Reading } from './dataSource.js';

/** In milliseconds. Even if a reading takes longer than its interval, the logger needs some time for itself. */
const MIN_BREAK = 1_000;

/** In percent. The manual of the inverter shows this one for lithium batteries. */
const USUAL_SHUTDOWN_LEVEL = 10;

interface Events {
  /** There is a new state, or it is not known anymore. */
  change: [];
}

/**
 * Deye Cloud knows it from an alert. Otherwise, it is the moment when the plugin sees for the first time that the grid is
 * gone. It stays unknown if that has happened before the plugin was started.
 */
function getOutageStart(state: State, previous: State | undefined): number | undefined {
  if (state.gridConnected !== false) {
    return undefined;
  }

  return state.outageStart ?? (previous?.gridConnected ? state.measuredAt : previous?.outageStart);
}

/**
 * Keeps track of the state of an inverter by reading it again and again. It never changes anything.
 */
export default class DeyeAPI extends EventEmitter<Events> {
  private info?: Info;
  private state?: State;
  private shutdownLevel?: number;
  private lastObstacle?: string;
  private lastProblems = '';

  public constructor(
    private readonly logger: Logging,
    private readonly source: DataSource,
    private readonly lifetime: AbortSignal,
  ) {
    super();
    // Every accessory listens, and there are more of them than Node.js considers normal
    this.setMaxListeners(0);
  }

  /**
   * Follows the state of the inverter as long as the plugin runs. A reading never begins before the last one has ended, no
   * matter how short the interval is. Never rejects.
   */
  public async start(): Promise<void> {
    while (!this.lifetime.aborted) {
      const startedAt = performance.now();
      await this.poll();

      const rest = startedAt + this.source.interval - performance.now();
      await sleep(Math.max(rest, MIN_BREAK), undefined, { signal: this.lifetime }).catch(() => {});
    }
  }

  public getInfo(): Info | undefined {
    return this.info;
  }

  /**
   * The last known state, or undefined if it is unknown or outdated.
   */
  public getState(): State | undefined {
    return this.state;
  }

  private async poll(): Promise<void> {
    try {
      this.showReading(await this.source.read());
    } catch (error) {
      const { message } = error as Error;
      this.logger.debug('Reading has failed:', message);

      if (!this.lifetime.aborted && (!this.state || isOutdated(this.state.measuredAt))) {
        this.showObstacle(message);
      }
    }
  }

  private showReading({ info, state }: Reading): void {
    const previous = this.state;

    if (!previous) {
      this.logger.info(`Reading the inverter ${info.serialNumber} via ${this.source.name} every ${this.source.interval / 1000} seconds`);
    }

    state.battery.shutdownLevel = this.getShutdownLevel(state);
    state.battery.averageCurrent = getAverageCurrent(state, previous);
    state.outageStart = getOutageStart(state, previous);

    this.info = info;
    this.state = state;
    this.lastObstacle = undefined;

    if (state.problems) {
      this.logProblems(state.problems.join(', '));
    }

    this.emit('change');
  }

  /**
   * Deye Cloud does not know it for every inverter. Then it is the last one which is known, for example from Bluetooth.
   */
  private getShutdownLevel({ battery }: State): number {
    const isKnown = !Number.isNaN(battery.shutdownLevel);
    const shutdownLevel = isKnown ? battery.shutdownLevel : this.shutdownLevel ?? USUAL_SHUTDOWN_LEVEL;

    if (shutdownLevel !== this.shutdownLevel) {
      this.shutdownLevel = shutdownLevel;
      this.logger.info(`During a power outage, the inverter ${isKnown ? 'works' : 'probably works'} until the charge of the battery is ${shutdownLevel} %`);
    }

    return shutdownLevel;
  }

  private showObstacle(obstacle: string): void {
    if (this.state) {
      this.state = undefined;
      this.emit('change');
    }

    if (obstacle !== this.lastObstacle) {
      this.lastObstacle = obstacle;
      this.logger.warn(`The inverter cannot be read (${obstacle}). Still trying...`);
    }
  }

  private logProblems(problems: string): void {
    if (problems === this.lastProblems) {
      return;
    }

    this.lastProblems = problems;

    if (problems) {
      this.logger.warn('The inverter reports:', problems);
    } else {
      this.logger.info('The inverter does not report any problem anymore');
    }
  }
}
