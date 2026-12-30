import type { State } from './apiTypes.js';
import type { DeviceData, Measurement } from './cloud.js';

/** Watts, watt-hours, degrees and percents stay as they are. */
const FACTORS: Record<string, number> = { kW: 1_000, kWh: 1_000, MWh: 1_000_000 };

/**
 * What the cloud has got from the inverter. The names depend on the model, that is why there are several for one value:
 * the first ones are used by single-phase inverters, the others by three-phase inverters.
 */
export class Measurements {
  /** What has been asked for, but is not there. */
  public readonly missing: string[] = [];

  private readonly measurements: Map<string, Measurement>;

  public constructor(dataList: Measurement[]) {
    this.measurements = new Map(dataList.map((measurement) => [measurement.key, measurement]));
  }

  public getText(key: string): string | undefined {
    return this.measurements.get(key)?.value;
  }

  public getNumber(...keys: string[]): number {
    const { value = '', unit = '' } = this.measurements.get(keys.find((key) => this.measurements.has(key)) ?? '') ?? {};
    const number = Number.parseFloat(value) * (FACTORS[unit] ?? 1);

    if (Number.isNaN(number)) {
      this.missing.push(keys[0]);
    }

    return number;
  }
}

/**
 * The relay is open during a power outage, and there is no frequency.
 */
function isGridConnected(relay: string | undefined, frequency: number): boolean | undefined {
  return relay === undefined && Number.isNaN(frequency) ? undefined : relay !== 'Break' && frequency !== 0;
}

/**
 * Not every current has a sign, but it always flows in the same direction as the power.
 */
function withDirection(current: number, power: number): number {
  return Math.abs(current) * Math.sign(power);
}

export function decodeState(measurements: Measurements, { collectionTime }: DeviceData, problems?: string[]): State {
  const power = {
    house: measurements.getNumber('TotalConsumptionPower'),
    grid: measurements.getNumber('TotalGridPower'),
    battery: measurements.getNumber('BatteryPower'),
    output: measurements.getNumber('InverterOutputPowerL1L2'),
  };

  const gridFrequency = measurements.getNumber('GridFrequency');

  return {
    measuredAt: collectionTime * 1000,
    problems,
    gridConnected: isGridConnected(measurements.getText('GridRelayStatus'), gridFrequency),
    battery: {
      level: measurements.getNumber('SOC', 'BMSSOC'),
      temperature: measurements.getNumber('Temperature- Battery', 'BMSTemperature'),
    },
    temperature: measurements.getNumber('AC Temperature'),
    power,
    voltage: {
      house: measurements.getNumber('LoadVoltageL1L2', 'LoadVoltageL1'),
      grid: measurements.getNumber('GridVoltageL1L2', 'GridVoltageL1'),
      battery: measurements.getNumber('BatteryVoltage'),
      output: measurements.getNumber('ACVoltageRUA'),
    },
    current: {
      // Three-phase inverters have three of them, which cannot be shown as one
      grid: withDirection(measurements.getNumber('GridCurrentL1L2'), power.grid),
      battery: withDirection(measurements.getNumber('BatteryCurrent', 'BatteryTotalCurrent'), power.battery),
      output: withDirection(measurements.getNumber('ACCurrentRUA'), power.output),
    },
    frequency: {
      grid: gridFrequency,
      output: measurements.getNumber('ACOutputFrequencyR'),
    },
    energy: {
      house: measurements.getNumber('CumulativeConsumption', 'TotalConsumption'),
      gridImport: measurements.getNumber('CumulativeEnergyPurchased', 'TotalEnergyBuy'),
      gridExport: measurements.getNumber('CumulativeGridFeedIn', 'TotalEnergySell'),
      batteryCharge: measurements.getNumber('TotalChargeEnergy'),
      batteryDischarge: measurements.getNumber('TotalDischargeEnergy'),
    },
  };
}
