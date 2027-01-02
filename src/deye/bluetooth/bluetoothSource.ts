import { setTimeout as sleep } from 'node:timers/promises';

import type { Logger } from '../../logger.js';
import type { DataSource, Reading } from '../dataSource.js';
import { BluetoothDevice } from './bluetoothDevice.js';
import { DataLogger } from './dataLogger.js';
import type { Block } from './modbus.js';
import { decodeInfo, decodeState, MEASUREMENTS, Registers, SETTINGS } from './registers.js';

/** In milliseconds, like all the others. Within this time, another attempt follows if one fails. */
const RETRY_PERIOD = 2 * 60_000;

/** BlueZ needs a moment to clean up. Home Assistant waits just as long. */
const PAUSE = 250;

/** An attempt which works takes less than 10 seconds. */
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
    private readonly logger: Logger,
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

  /**
   * Connections fail now and then, and with a weak signal most of them do. That normally takes less than a second, so it
   * helps to try it again and again.
   */
  private async readInverter(): Promise<Reading> {
    const end = performance.now() + RETRY_PERIOD;
    this.logger.debug(`Bluetooth: connecting to ${this.address}`);

    for (let attempt = 1; ; attempt++) {
      try {
        return await this.attemptReading();
      } catch (error) {
        if (this.lifetime.aborted || performance.now() >= end) {
          throw error;
        }

        this.logger.debug(`Bluetooth: attempt ${attempt} has failed, because ${(error as Error).message}`);
        await sleep(PAUSE, undefined, { signal: this.lifetime });
      }
    }
  }

  private async attemptReading(): Promise<Reading> {
    const withSettings = performance.now() >= this.nextSettingsAt;
    await this.readBlocks(withSettings ? [...SETTINGS, MEASUREMENTS] : [MEASUREMENTS]);

    const reading = { state: decodeState(this.registers), info: decodeInfo(this.registers) };

    if (withSettings) {
      this.nextSettingsAt = performance.now() + SETTINGS_INTERVAL;
    }

    return reading;
  }

  /**
   * The logger sends nothing to Deye Cloud as long as somebody is connected, so there is a new connection for each reading.
   */
  private readBlocks(blocks: Block[]): Promise<void> {
    const signal = AbortSignal.any([this.lifetime, AbortSignal.timeout(ATTEMPT_TIMEOUT)]);

    return BluetoothDevice.use(this.logger, this.address, signal, async (device) => {
      const dataLogger = await DataLogger.open(this.logger, device);

      for (const block of blocks) {
        this.registers.add(block, await dataLogger.read(block));
      }
    });
  }
}
