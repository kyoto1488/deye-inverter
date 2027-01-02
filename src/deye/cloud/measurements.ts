import type { State } from '../apiTypes.js';
import type { Alert, DeviceData, Measurement } from './deyeCloud.js';

/** Watts, watt-hours, degrees and percents stay as they are. */
const FACTORS: Record<string, number> = { kW: 1_000, kWh: 1_000, MWh: 1_000_000 };

/** How the cloud calls a power outage. */
const OUTAGE_ALERT = /NoUtil/i;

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

/**
 * In milliseconds. The timestamps of the cloud are seconds, although its documentation does not tell that about the alerts.
 */
function getOutageStart(alerts: Alert[]): number | undefined {
  const start = Math.max(0, ...alerts.map(({ alertName, alertStartTime }) => OUTAGE_ALERT.test(alertName) && alertStartTime || 0));

  return start ? start * (start < 1e11 ? 1000 : 1) : undefined;
}

export function decodeState(measurements: Measurements, { collectionTime }: DeviceData, shutdownLevel: number, alerts?: Alert[]): State {
  const power = {
    house: measurements.getNumber('TotalConsumptionPower'),
    grid: measurements.getNumber('TotalGridPower'),
    battery: measurements.getNumber('BatteryPower'),
  };

  const gridFrequency = measurements.getNumber('GridFrequency');
  const batteryCurrent = withDirection(measurements.getNumber('BatteryCurrent', 'BatteryTotalCurrent'), power.battery);

  return {
    measuredAt: collectionTime * 1000,
    problems: alerts?.map(({ alertName }) => alertName),
    outageStart: getOutageStart(alerts ?? []),
    gridConnected: isGridConnected(measurements.getText('GridRelayStatus'), gridFrequency),
    battery: {
      level: measurements.getNumber('SOC', 'BMSSOC'),
      temperature: measurements.getNumber('Temperature- Battery', 'BMSTemperature'),
      capacity: measurements.getNumber('BatteryRatedCapacity'),
      shutdownLevel,
      averageCurrent: batteryCurrent,
    },
    temperature: measurements.getNumber('AC Temperature'),
    power,
    voltage: {
      house: measurements.getNumber('LoadVoltageL1L2', 'LoadVoltageL1'),
      grid: measurements.getNumber('GridVoltageL1L2', 'GridVoltageL1'),
      battery: measurements.getNumber('BatteryVoltage'),
    },
    current: {
      // Three-phase inverters have three of them, which cannot be shown as one
      grid: withDirection(measurements.getNumber('GridCurrentL1L2'), power.grid),
      battery: batteryCurrent,
    },
    frequency: {
      house: measurements.getNumber('ACOutputFrequencyR'),
      grid: gridFrequency,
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
