import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Logging } from 'homebridge';

import type { Info, State } from './apiTypes.js';
import { getAverageCurrent } from './battery.js';
import { DeviceState, DeyeCloud, type Account, type Alert, type Inverter } from './cloud.js';
import { decodeState, Measurements } from './measurements.js';

/**
 * Loggers send their data every 1 to 5 minutes, so there is nothing to gain by asking more often. Deye recommends the
 * same, and 100000 requests are free every month. These are about 22000, and twice as many during an alert.
 */
const POLL_INTERVAL = 2 * 60_000;

/** The breaks become longer as long as something is wrong, but not longer than this. */
const MAX_RETRY_INTERVAL = 10 * 60_000;

/** Requests fail now and then, and loggers skip a transmission sometimes. That is not worth a warning. */
const OUTDATED_AFTER = 20 * 60_000;

/** The settings of the battery hardly ever change. */
const SETTINGS_INTERVAL = 60 * 60_000;

/** In percent. The manual of the inverter shows this one for lithium batteries. */
const DEFAULT_SHUTDOWN_LEVEL = 10;

interface Events {
  /** There is a new state, or it is not known anymore. */
  change: [];
}

/**
 * Keeps track of the state of an inverter by reading it from Deye Cloud. It never changes anything.
 */
export default class DeyeAPI extends EventEmitter<Events> {
  private readonly lifetime = new AbortController();
  private readonly cloud: DeyeCloud;

  private inverter?: Inverter;
  private info?: Info;
  private state?: State;
  private failures = 0;
  private lastObstacle?: string;
  private lastProblems = '';
  private shutdownLevel?: number;
  private nextSettingsAt = 0;

  public constructor(
    private readonly logger: Logging,
    account: Account,
    private readonly serialNumber?: string,
  ) {
    super();
    // Every accessory listens, and there are more of them than Node.js considers normal
    this.setMaxListeners(0);
    this.cloud = new DeyeCloud(account, this.lifetime.signal);
  }

  /**
   * Follows the state of the inverter until `stop()` is called. Never rejects.
   */
  public async start(): Promise<void> {
    const { signal } = this.lifetime;

    while (!signal.aborted) {
      await this.poll();

      const interval = Math.min(POLL_INTERVAL * 2 ** Math.max(this.failures - 1, 0), MAX_RETRY_INTERVAL);
      await sleep(interval, undefined, { signal }).catch(() => {});
    }
  }

  public stop(): void {
    this.lifetime.abort();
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
      this.showState(await this.read());
      this.failures = 0;
    } catch (error) {
      this.failures++;
      this.logger.debug('Reading has failed:', (error as Error).message);

      if (!this.lifetime.signal.aborted && (!this.state || this.isOutdated(this.state.measuredAt))) {
        this.showObstacle((error as Error).message);
      }
    }
  }

  private async read(): Promise<State> {
    this.inverter ??= await this.cloud.findInverter(this.serialNumber);

    const data = await this.cloud.getData(this.inverter);
    const measuredAt = data.collectionTime * 1000;
    this.logger.debug('The cloud has delivered:', JSON.stringify(data));

    if (this.isOutdated(measuredAt)) {
      throw new Error(`the inverter has not sent anything to the cloud since ${new Date(measuredAt).toLocaleString()}`);
    }

    const measurements = new Measurements(data.dataList);
    const alerts = data.deviceState === DeviceState.ALERT ? await this.readAlerts(this.inverter) : [];
    const state = decodeState(measurements, data, await this.readShutdownLevel(this.inverter), alerts);
    state.battery.averageCurrent = getAverageCurrent(state, this.state);

    if (!this.info) {
      this.info = {
        serialNumber: this.inverter.serialNumber,
        ratedPower: measurements.getNumber('RatedPower'),
        firmware: measurements.getText('MAIN'),
      };

      if (measurements.missing.length > 0) {
        this.logger.warn('The cloud does not deliver these values of the inverter:', measurements.missing.join(', '));
      }
    }

    return state;
  }

  /**
   * The other values are useful without them, in particular during a power outage.
   */
  private async readAlerts(inverter: Inverter): Promise<Alert[] | undefined> {
    try {
      return await this.cloud.getOpenAlerts(inverter);
    } catch (error) {
      this.logger.debug('The alerts cannot be read:', (error as Error).message);

      return undefined;
    }
  }

  /**
   * Only the remaining time of the battery needs it, so there is a usual value instead if it cannot be read.
   */
  private async readShutdownLevel(inverter: Inverter): Promise<number> {
    if (Date.now() >= this.nextSettingsAt) {
      this.nextSettingsAt = Date.now() + SETTINGS_INTERVAL;

      try {
        const level = await this.cloud.getShutdownLevel(inverter);

        if (level !== this.shutdownLevel) {
          this.logger.info(`During a power outage, the inverter works until the charge of the battery is ${level} %`);
        }

        this.shutdownLevel = level;
      } catch (error) {
        const reason = (error as Error).message;

        if (this.shutdownLevel || this.lifetime.signal.aborted) {
          this.logger.debug('The settings of the battery cannot be read:', reason);
        } else {
          this.shutdownLevel = DEFAULT_SHUTDOWN_LEVEL;
          this.logger.warn(`It is unknown at which charge the inverter switches off (${reason}). The remaining time assumes ${DEFAULT_SHUTDOWN_LEVEL} %.`);
        }
      }
    }

    return this.shutdownLevel ?? DEFAULT_SHUTDOWN_LEVEL;
  }

  private isOutdated(measuredAt: number): boolean {
    return Date.now() - measuredAt > OUTDATED_AFTER;
  }

  private showState(state: State): void {
    if (!this.state) {
      this.logger.info(`Reading the inverter ${this.info!.serialNumber} from Deye Cloud`);
    }

    this.state = state;
    this.lastObstacle = undefined;

    if (state.problems) {
      this.logProblems(state.problems.join(', '));
    }

    this.emit('change');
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
