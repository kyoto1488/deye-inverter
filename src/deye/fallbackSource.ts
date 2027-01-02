import type { Logging } from 'homebridge';

import type { DataSource, Reading } from './dataSource.js';

/**
 * In milliseconds. As long as the last reading is not older, a failure of the preferred source does not matter. The fallback
 * is Deye Cloud, and its data are not newer.
 */
const PATIENCE = 2 * 60_000;

/**
 * Reads the inverter from the preferred source. If that does not work, it uses the other one and keeps trying.
 */
export class FallbackSource implements DataSource {
  private active: DataSource;
  private lastReading?: Reading;

  public constructor(
    private readonly logger: Logging,
    private readonly preferred: DataSource,
    private readonly fallback: DataSource,
    private readonly lifetime: AbortSignal,
  ) {
    this.active = preferred;
  }

  public get name(): string {
    return this.active.name;
  }

  public get interval(): number {
    return this.active.interval;
  }

  public async read(): Promise<Reading> {
    try {
      this.lastReading = await this.preferred.read();
      this.useAgain();

      return this.lastReading;
    } catch (error) {
      // It also fails when Homebridge stops, and that is not worth an error
      this.lifetime.throwIfAborted();

      if (this.lastReading && Date.now() - this.lastReading.state.measuredAt < PATIENCE) {
        throw error;
      }

      this.switchOver((error as Error).message);
    }

    const reading = await this.fallback.read();

    // The fallback may be some minutes behind and not know yet what the preferred source has already seen
    return this.lastReading && this.lastReading.state.measuredAt > reading.state.measuredAt ? this.lastReading : reading;
  }

  private useAgain(): void {
    if (this.active !== this.preferred) {
      this.active = this.preferred;
      this.logger.info(`${this.preferred.name} works again`);
    }
  }

  private switchOver(reason: string): void {
    if (this.active === this.preferred) {
      this.active = this.fallback;
      this.logger.error(`${this.preferred.name} does not work: ${reason}. Using ${this.fallback.name} until it works again`);
    } else {
      this.logger.debug(`${this.preferred.name} still does not work:`, reason);
    }
  }
}
