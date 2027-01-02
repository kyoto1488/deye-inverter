import { setTimeout as sleep } from 'node:timers/promises';
import type { Logging } from 'homebridge';

import type { DataSource, Reading } from '../dataSource.js';
import { BluetoothDevice } from './bluetoothDevice.js';
import { DataLogger } from './dataLogger.js';
import type { Block } from './modbus.js';
import { decodeInfo, decodeState, MEASUREMENTS, Registers, SETTINGS } from './registers.js';

/** In milliseconds, like all the others. Within this time, another attempt follows if one fails. */
const RETRY_PERIOD = 20_000;

const PAUSE = 1_000;

/** An attempt normally takes 3 seconds, or twice as long if the logger has to be found first. */
const ATTEMPT_TIMEOUT = 15_000;

const SETTINGS_INTERVAL = 60 * 60_000;

/**
 * Reads the inverter from its data logger over Bluetooth LE, without Deye Cloud and without the internet.
 */
export class BluetoothSource implements DataSource {
  public readonly name = 'Bluetooth';

  private readonly registers = new Registers();
  private nextSettingsAt = 0;

  /** The lock: as long as there is a reading, no other one begins. */
  private currentReading?: Promise<Reading>;

  public constructor(
    private readonly logger: Logging,
    private readonly address: string,
    public readonly interval: number,
    private readonly lifetime: AbortSignal,
  ) {}

  public read(): Promise<Reading> {
    this.currentReading ??= this.readInverter().finally(() => {
      this.currentReading = undefined;
    });

    return this.currentReading;
  }

  private async readInverter(): Promise<Reading> {
    const withSettings = performance.now() >= this.nextSettingsAt;
    await this.readBlocks(withSettings ? [...SETTINGS, MEASUREMENTS] : [MEASUREMENTS]);

    const reading = { state: decodeState(this.registers), info: decodeInfo(this.registers) };
    this.logger.debug('The logger has delivered:', JSON.stringify(reading));

    if (withSettings) {
      this.nextSettingsAt = performance.now() + SETTINGS_INTERVAL;
    }

    return reading;
  }

  /**
   * Connections fail now and then, in particular with a weak signal. BlueZ recommends to try it again then.
   */
  private async readBlocks(blocks: Block[]): Promise<void> {
    const end = performance.now() + RETRY_PERIOD;

    while (true) {
      try {
        return await this.connectAndRead(blocks);
      } catch (error) {
        if (performance.now() >= end) {
          throw error;
        }

        this.logger.debug('Another attempt is necessary:', (error as Error).message);
        await sleep(PAUSE, undefined, { signal: this.lifetime });
      }
    }
  }

  /**
   * The logger sends nothing to Deye Cloud as long as somebody is connected, so there is a new connection for each reading.
   */
  private connectAndRead(blocks: Block[]): Promise<void> {
    const signal = AbortSignal.any([this.lifetime, AbortSignal.timeout(ATTEMPT_TIMEOUT)]);

    return BluetoothDevice.use(this.address, signal, async (device) => {
      const dataLogger = await DataLogger.open(device);

      for (const block of blocks) {
        this.registers.add(block, await dataLogger.read(block));
      }
    });
  }
}
