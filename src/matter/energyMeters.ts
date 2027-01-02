import type { MatterAccessory, MatterAPI } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { State } from '../deye/apiTypes.js';
import type { Logger } from '../logger.js';
import { PLATFORM_NAME, PLUGIN_NAME } from '../settings.js';

type Measurement = 'activePower' | 'voltage' | 'activeCurrent' | 'frequency';

interface Meter {
  type: 'ElectricalMeter' | 'ElectricalSensor';
  /** Matter sees everything as a consumer, so a producer has a negative consumption. */
  measurements: Partial<Record<Measurement, (state: State) => number>>;
  /** The total of what has been consumed. */
  imported: keyof State['energy'];
  /** The total of what has been produced. */
  exported?: keyof State['energy'];
}

/**
 * Apple Home takes the consumption of the whole home from the meter, so there must be only one. It does not support the
 * type which Matter has for batteries, that is why the battery is a sensor.
 */
const METERS: Record<string, Meter> = {
  'House Energy': {
    type: 'ElectricalMeter',
    measurements: {
      activePower: ({ power }) => power.house,
      voltage: ({ voltage }) => voltage.house,
      frequency: ({ frequency }) => frequency.house,
    },
    imported: 'house',
  },
  'Grid Energy': {
    type: 'ElectricalSensor',
    measurements: {
      activePower: ({ power }) => power.grid,
      voltage: ({ voltage }) => voltage.grid,
      activeCurrent: ({ current }) => current.grid,
      frequency: ({ frequency }) => frequency.grid,
    },
    imported: 'gridImport',
    exported: 'gridExport',
  },
  'Battery Energy': {
    type: 'ElectricalSensor',
    measurements: {
      activePower: ({ power }) => -power.battery,
      voltage: ({ voltage }) => voltage.battery,
      activeCurrent: ({ current }) => -current.battery,
    },
    imported: 'batteryCharge',
    exported: 'batteryDischarge',
  },
};

/**
 * Matter counts in thousandths of watts, watt-hours, volts, amperes and hertz, and does not know any fractions.
 */
function toMatter(value: number): number | null {
  // JavaScript has a negative zero, Matter does not
  return Number.isNaN(value) ? null : Math.round(value * 1000) || 0;
}

/**
 * Shows watts and kilowatt-hours in the energy section of Apple Home. This is only possible with Matter, because
 * HomeKit has nothing like that.
 */
export class EnergyMeters {
  private readonly shown = new Map<string, string>();

  public constructor(
    private readonly matter: MatterAPI,
    private readonly logger: Logger,
    private readonly device: DeyeAPI,
    private readonly cachedAccessories: MatterAccessory[],
  ) {}

  /**
   * Never rejects, because Homebridge stops when nobody handles an error.
   */
  public async start(): Promise<void> {
    try {
      const accessories = Object.entries(METERS).map(([name, meter]) => this.createAccessory(name, meter));
      await this.matter.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, accessories);

      const uuids = new Set(accessories.map(({ UUID }) => UUID));
      const unusedAccessories = this.cachedAccessories.filter(({ UUID }) => !uuids.has(UUID));

      if (unusedAccessories.length > 0) {
        this.logger.info('Removing Matter accessories from cache:', unusedAccessories.map(({ displayName }) => displayName).join(', '));
        await this.matter.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, unusedAccessories);
      }
    } catch (error) {
      this.logger.error('The energy cannot be shown:', (error as Error).message);

      return;
    }

    this.device.on('change', () => void this.update());
    await this.update();
  }

  private createAccessory(name: string, { type, measurements, exported }: Meter): MatterAccessory {
    return {
      UUID: this.getUuid(name),
      displayName: name,
      deviceType: this.matter.deviceTypes[type],
      manufacturer: 'Deye',
      model: 'Hybrid inverter',
      serialNumber: name,
      context: {},
      // Matter has to know from the beginning what will be measured
      clusters: {
        electricalPowerMeasurement: Object.fromEntries(Object.keys(measurements).map((measurement) => [measurement, null])),
        electricalEnergyMeasurement: {
          cumulativeEnergyImported: null,
          ...(exported && { cumulativeEnergyExported: null }),
        },
      },
    };
  }

  private getUuid(name: string): string {
    return this.matter.uuid.generate(`${PLUGIN_NAME}:${name}`);
  }

  private async update(): Promise<void> {
    const state = this.device.getState();

    for (const [name, { measurements, imported, exported }] of Object.entries(METERS)) {
      await this.show(name, 'electricalPowerMeasurement', Object.fromEntries(
        Object.entries(measurements).map(([measurement, getValue]) => [measurement, state ? toMatter(getValue(state)) : null]),
      ));

      // The totals stay valid when the inverter cannot be read
      if (state) {
        const createTotal = (key: keyof State['energy']) => {
          const energy = toMatter(state.energy[key]);

          return energy === null ? null : { energy, endTimestamp: Math.floor(state.measuredAt / 1000) };
        };

        await this.show(name, 'electricalEnergyMeasurement', {
          cumulativeEnergyImported: createTotal(imported),
          ...(exported && { cumulativeEnergyExported: createTotal(exported) }),
        });
      }
    }
  }

  /**
   * Every update is sent to all controllers, so it is left out if only the timestamp is new.
   */
  private async show(name: string, cluster: string, attributes: Record<string, unknown>): Promise<void> {
    const key = `${name}:${cluster}`;
    const content = JSON.stringify(attributes, (property, value) => property === 'endTimestamp' ? undefined : value);

    if (this.shown.get(key) === content) {
      return;
    }

    try {
      await this.matter.updateAccessoryState(this.getUuid(name), cluster, attributes);
      this.shown.set(key, content);
    } catch (error) {
      this.logger.error(`${name} has not been updated:`, (error as Error).message);
    }
  }
}
