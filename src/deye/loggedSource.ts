import { startStopwatch, type Logger } from '../logger.js';
import type { State } from './apiTypes.js';
import type { DataSource, Reading } from './dataSource.js';

/**
 * The most important values in one line.
 */
function summarize({ measuredAt, gridConnected, power, battery }: State): string {
  const age = Math.round((Date.now() - measuredAt) / 60_000);

  return [
    gridConnected === false ? 'no grid' : `grid ${Math.round(power.grid)} W`,
    `house ${Math.round(power.house)} W`,
    `battery ${battery.level} %`,
    ...(power.battery ? [`${power.battery < 0 ? 'charging' : 'discharging'} with ${Math.abs(Math.round(power.battery))} W`] : []),
    ...(age > 0 ? [`measured ${age} min ago`] : []),
  ].join(', ');
}

/**
 * Tells the log about every reading of another source, and does not change anything else.
 */
export class LoggedSource implements DataSource {
  public constructor(
    private readonly logger: Logger,
    private readonly source: DataSource,
    private readonly lifetime: AbortSignal,
  ) {}

  public get name(): string {
    return this.source.name;
  }

  public get interval(): number {
    return this.source.interval;
  }

  public async read(): Promise<Reading> {
    const getDuration = startStopwatch();

    try {
      const reading = await this.source.read();
      this.logger.debug(`${this.name} has delivered ${JSON.stringify(reading)}`);
      this.logger.info(`${this.name} has answered in ${getDuration()}: ${summarize(reading.state)}`);

      return reading;
    } catch (error) {
      // It also fails when Homebridge stops, and that does not tell anything about the source
      if (!this.lifetime.aborted) {
        this.logger.info(`${this.name} has failed after ${getDuration()}: ${(error as Error).message}`);
      }

      throw error;
    }
  }
}
