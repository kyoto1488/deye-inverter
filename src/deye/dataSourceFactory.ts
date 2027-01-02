import type { PlatformConfig } from 'homebridge';

import type { Logger } from '../logger.js';
import { BluetoothSource } from './bluetooth/bluetoothSource.js';
import { CloudSource } from './cloud/cloudSource.js';
import { REGIONS } from './cloud/deyeCloud.js';
import type { DataSource } from './dataSource.js';
import { FallbackSource } from './fallbackSource.js';
import { LoggedSource } from './loggedSource.js';

const ACCOUNT_OPTIONS = ['appId', 'appSecret', 'login', 'password'] as const;

/** In seconds. */
const DEFAULT_BLUETOOTH_INTERVAL = 30;
const MIN_BLUETOOTH_INTERVAL = 5;

/**
 * BlueZ wants colons and capital letters, but the Deye app shows a MAC address without colons. Returns undefined if it is
 * not a MAC address.
 */
function parseMac(mac: unknown): string | undefined {
  const digits = String(mac).replace(/[:-]/g, '').toUpperCase();

  return /^[\dA-F]{12}$/.test(digits) ? digits.match(/../g)!.join(':') : undefined;
}

/**
 * Chooses how the inverter is read, according to the config of the plugin.
 */
export class DataSourceFactory {
  public constructor(
    private readonly logger: Logger,
    private readonly config: PlatformConfig,
    private readonly lifetime: AbortSignal,
  ) {}

  /**
   * Bluetooth is preferred if it is switched on, and Deye Cloud replaces it when it does not work. Returns undefined if the
   * config is not sufficient for any of them.
   */
  public create(): DataSource | undefined {
    const [bluetooth, cloud] = [this.createBluetoothSource(), this.createCloudSource()]
      .map((source) => source && new LoggedSource(this.logger, source, this.lifetime));

    return bluetooth && cloud ? new FallbackSource(this.logger, bluetooth, cloud, this.lifetime) : bluetooth ?? cloud;
  }

  private createBluetoothSource(): DataSource | undefined {
    const { enabled, mac, interval = DEFAULT_BLUETOOTH_INTERVAL } = this.config.bluetooth ?? {};

    if (!enabled) {
      return undefined;
    }

    const address = parseMac(mac);

    if (!address) {
      this.logger.error('Bluetooth cannot be used, because the MAC address of the logger is missing in the config or wrong');

      return undefined;
    }

    if (!(interval >= MIN_BLUETOOTH_INTERVAL)) {
      this.logger.error(`Bluetooth cannot be used, because its interval in the config is less than ${MIN_BLUETOOTH_INTERVAL} seconds`);

      return undefined;
    }

    return new BluetoothSource(this.logger, address, interval * 1000, this.lifetime);
  }

  private createCloudSource(): DataSource | undefined {
    const { region, serialNumber } = this.config;
    const missing = ACCOUNT_OPTIONS.filter((option) => !this.config[option]);

    if (missing.length > 0) {
      this.logger.error('Deye Cloud cannot be used, because this is missing in the config:', missing.join(', '));

      return undefined;
    }

    const [appId, appSecret, login, password] = ACCOUNT_OPTIONS.map((option) => String(this.config[option]));
    const account = { region: region in REGIONS ? region : 'eu', appId, appSecret, login, password };

    return new CloudSource(this.logger, account, serialNumber && String(serialNumber), this.lifetime);
  }
}
