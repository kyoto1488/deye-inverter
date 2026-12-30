import type { Problem, SolarInput, State } from './apiTypes.js';
import type { DeviceData, Measurement } from './cloud.js';

/** Watts, watt-hours, degrees and percents stay as they are. */
const FACTORS: Record<string, number> = { kW: 1_000, kWh: 1_000, MWh: 1_000_000 };

/** In watts. As long as there is a grid, a smaller discharge does not mean that the house is running on the battery. */
const MIN_DISCHARGING_POWER = 100;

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
 * The relay is open during a power outage, and there is no frequency. Not every model reports both.
 */
function isGridConnected(relay: string | undefined, frequency: number): boolean | undefined {
  return relay === undefined && Number.isNaN(frequency) ? undefined : relay !== 'Break' && frequency !== 0;
}

function isOnBattery({ battery, house }: State['power'], gridConnected: boolean | undefined): boolean | undefined {
  if (Number.isNaN(battery) || Number.isNaN(house)) {
    return undefined;
  }

  return battery >= (gridConnected === false ? 1 : MIN_DISCHARGING_POWER) && battery >= house / 2;
}

function getSolarInput(measurements: Measurements, number: number): SolarInput {
  return {
    power: measurements.getNumber(`DCPowerPV${number}`),
    voltage: measurements.getNumber(`DCVoltagePV${number}`),
    current: measurements.getNumber(`DCCurrentPV${number}`),
  };
}

/**
 * Not every current has a sign, but it always flows in the same direction as the power.
 */
function withDirection(current: number, power: number): number {
  return Math.abs(current) * Math.sign(power);
}

export function decodeState(measurements: Measurements, { collectionTime }: DeviceData, problems?: Problem[]): State {
  const frequency = measurements.getNumber('GridFrequency');
  const power = {
    // Single-phase inverters have a "TotalSolarPower" as well, but it is always zero
    solar: measurements.getNumber('TotalDCInputPower', 'TotalSolarPower'),
    house: measurements.getNumber('TotalConsumptionPower'),
    grid: measurements.getNumber('TotalGridPower'),
    battery: measurements.getNumber('BatteryPower'),
  };
  const gridConnected = isGridConnected(measurements.getText('GridRelayStatus'), frequency);

  return {
    measuredAt: collectionTime * 1000,
    problems,
    gridConnected,
    onBattery: isOnBattery(power, gridConnected),
    battery: {
      level: measurements.getNumber('SOC', 'BMSSOC'),
      temperature: measurements.getNumber('Temperature- Battery', 'BMSTemperature'),
    },
    temperature: measurements.getNumber('AC Temperature'),
    power,
    solarInputs: [getSolarInput(measurements, 1), getSolarInput(measurements, 2)],
    voltage: {
      house: measurements.getNumber('LoadVoltageL1L2', 'LoadVoltageL1'),
      grid: measurements.getNumber('GridVoltageL1L2', 'GridVoltageL1'),
      battery: measurements.getNumber('BatteryVoltage'),
    },
    current: {
      // Three-phase inverters have three of them, which cannot be shown as one
      grid: withDirection(measurements.getNumber('GridCurrentL1L2'), power.grid),
      battery: withDirection(measurements.getNumber('BatteryCurrent', 'BatteryTotalCurrent'), power.battery),
    },
    frequency,
    energy: {
      solar: measurements.getNumber('PVCumulativePowerGenerationActive', 'TotalActiveProduction'),
      house: measurements.getNumber('CumulativeConsumption', 'TotalConsumption'),
      gridImport: measurements.getNumber('CumulativeEnergyPurchased', 'TotalEnergyBuy'),
      gridExport: measurements.getNumber('CumulativeGridFeedIn', 'TotalEnergySell'),
      batteryCharge: measurements.getNumber('TotalChargeEnergy'),
      batteryDischarge: measurements.getNumber('TotalDischargeEnergy'),
    },
  };
}
