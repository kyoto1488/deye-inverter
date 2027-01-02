import type { Logging } from 'homebridge';

import type { Info } from '../apiTypes.js';
import { isOutdated, type DataSource, type Reading } from '../dataSource.js';
import { DeviceState, DeyeCloud, type Account, type Alert, type Inverter } from './deyeCloud.js';
import { decodeState, Measurements } from './measurements.js';

/**
 * Loggers send their data every 1 to 5 minutes, so there is nothing to gain by asking more often. Deye recommends the
 * same, and 100000 requests are free every month. These are about 22000, and twice as many during an alert.
 */
const POLL_INTERVAL = 2 * 60_000;

/** The breaks become longer as long as something is wrong, but not longer than this. */
const MAX_RETRY_INTERVAL = 10 * 60_000;

/** The settings of the battery hardly ever change. */
const SETTINGS_INTERVAL = 60 * 60_000;

/**
 * Reads the inverter from Deye Cloud, which gets the data from its logger.
 */
export class CloudSource implements DataSource {
  public readonly name = 'Deye Cloud';

  private readonly cloud: DeyeCloud;

  private inverter?: Inverter;
  private info?: Info;
  private failures = 0;
  private shutdownLevel = NaN;
  private nextSettingsAt = 0;

  public constructor(
    private readonly logger: Logging,
    account: Account,
    private readonly serialNumber: string | undefined,
    lifetime: AbortSignal,
  ) {
    this.cloud = new DeyeCloud(account, lifetime);
  }

  public get interval(): number {
    return Math.min(POLL_INTERVAL * 2 ** Math.max(this.failures - 1, 0), MAX_RETRY_INTERVAL);
  }

  public async read(): Promise<Reading> {
    try {
      const reading = await this.readInverter();
      this.failures = 0;

      return reading;
    } catch (error) {
      this.failures++;
      throw error;
    }
  }

  private async readInverter(): Promise<Reading> {
    this.inverter ??= await this.cloud.findInverter(this.serialNumber);

    const data = await this.cloud.getData(this.inverter);
    const measuredAt = data.collectionTime * 1000;
    this.logger.debug('The cloud has delivered:', JSON.stringify(data));

    if (isOutdated(measuredAt)) {
      throw new Error(`the inverter has not sent anything to the cloud since ${new Date(measuredAt).toLocaleString()}`);
    }

    const measurements = new Measurements(data.dataList);
    const alerts = data.deviceState === DeviceState.ALERT ? await this.readAlerts(this.inverter) : [];
    const state = decodeState(measurements, data, await this.readShutdownLevel(this.inverter), alerts);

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

    return { info: this.info, state };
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
   * It is NaN if the cloud does not know this setting of the inverter.
   */
  private async readShutdownLevel(inverter: Inverter): Promise<number> {
    if (Date.now() >= this.nextSettingsAt) {
      this.nextSettingsAt = Date.now() + SETTINGS_INTERVAL;

      try {
        this.shutdownLevel = await this.cloud.getShutdownLevel(inverter);
      } catch (error) {
        this.logger.debug('The settings of the battery cannot be read:', (error as Error).message);
      }
    }

    return this.shutdownLevel;
  }
}
