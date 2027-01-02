import type { Logger } from '../logger.js';
import type { DataSource, Reading } from './dataSource.js';

/**
 * Reads the inverter from the preferred source. If that does not work, it uses the other one and keeps trying.
 */
export class FallbackSource implements DataSource {
  private active: DataSource;
  private lastReading?: Reading;
  private nextFallbackAt = 0;

  public constructor(
    private readonly logger: Logger,
    private readonly preferred: DataSource,
    private readonly fallback: DataSource,
    private readonly lifetime: AbortSignal,
  ) {
    this.active = preferred;
  }

  public get name(): string {
    return this.active.name;
  }

  /**
   * Also while the fallback is used, because the preferred source is always tried first.
   */
  public get interval(): number {
    return this.preferred.interval;
  }

  public async read(): Promise<Reading> {
    try {
      this.lastReading = await this.preferred.read();
      this.useAgain();

      return this.lastReading;
    } catch (error) {
      // It also fails when Homebridge stops, and that is not worth an error
      this.lifetime.throwIfAborted();
      this.switchOver((error as Error).message);

      if (performance.now() < this.nextFallbackAt) {
        throw error;
      }
    }

    return this.readFallback();
  }

  private async readFallback(): Promise<Reading> {
    const startedAt = performance.now();

    try {
      const reading = await this.fallback.read();

      // The fallback may be some minutes behind and not know yet what the preferred source has already seen
      return this.lastReading && this.lastReading.state.measuredAt > reading.state.measuredAt ? this.lastReading : reading;
    } finally {
      this.nextFallbackAt = startedAt + this.fallback.interval;
    }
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
    }
  }
}
