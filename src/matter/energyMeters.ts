import type { Logging, MatterAccessory, MatterAPI } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { State } from '../deye/apiTypes.js';
import { PLATFORM_NAME, PLUGIN_NAME } from '../settings.js';

type Measurement = 'activePower' | 'voltage' | 'activeCurrent' | 'frequency';

interface Meter {
  type: 'ElectricalMeter' | 'ElectricalSensor' | 'OnOffOutlet';
  /** Matter sees everything as a consumer, so a producer has a negative consumption. */
  measurements: Partial<Record<Measurement, (state: State) => number>>;
  /** The total of what has been consumed. */
  imported?: keyof State['energy'];
  /** The total of what has been produced. */
  exported?: keyof State['energy'];
}

/**
 * They have no totals, because the energy of both inputs is already in the one of the solar panels.
 */
function createSolarInput(index: 0 | 1): Meter {
  return {
    type: 'ElectricalSensor',
    measurements: {
      activePower: ({ solarInputs }) => -solarInputs[index].power,
      voltage: ({ solarInputs }) => solarInputs[index].voltage,
      activeCurrent: ({ solarInputs }) => -solarInputs[index].current,
    },
  };
}

/**
 * Apple Home only shows watts on a tile if they belong to an outlet. It has no totals, the meters already have them.
 */
function createTile(activePower: (state: State) => number): Meter {
  return { type: 'OnOffOutlet', measurements: { activePower } };
}

/**
 * Apple Home takes the consumption of the whole home from the meter, so there must be only one. It does not support the
 * types which Matter has for solar panels and batteries, that is why they are sensors.
 */
const METERS: Record<string, Meter> = {
  'House Energy': {
    type: 'ElectricalMeter',
    measurements: {
      activePower: ({ power }) => power.house,
      voltage: ({ voltage }) => voltage.house,
    },
    imported: 'house',
  },
  'Grid Energy': {
    type: 'ElectricalSensor',
    measurements: {
      activePower: ({ power }) => power.grid,
      voltage: ({ voltage }) => voltage.grid,
      activeCurrent: ({ current }) => current.grid,
      frequency: ({ frequency }) => frequency,
    },
    imported: 'gridImport',
    exported: 'gridExport',
  },
  'Solar Energy': {
    type: 'ElectricalSensor',
    measurements: {
      activePower: ({ power }) => -power.solar,
    },
    exported: 'solar',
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
  'Solar Input 1': createSolarInput(0),
  'Solar Input 2': createSolarInput(1),
};

const TILES: Record<string, Meter> = {
  'House Power': createTile(({ power }) => power.house),
  'Grid Power': createTile(({ power }) => power.grid),
  // Nobody expects a minus on the tile of the solar panels
  'Solar Power': createTile(({ power }) => power.solar),
  'Battery Power': createTile(({ power }) => -power.battery),
};

/** Apple Home has to see that an outlet is off before it can see that it is on again. */
const SWITCH_ON_DELAY = 500;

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
  private readonly meters: [name: string, meter: Meter][];

  public constructor(
    private readonly matter: MatterAPI,
    private readonly logger: Logging,
    private readonly device: DeyeAPI,
    private readonly withTiles: boolean,
  ) {
    this.meters = Object.entries(withTiles ? { ...METERS, ...TILES } : METERS);
  }

  /**
   * Never rejects, because Homebridge stops when nobody handles an error.
   */
  public async start(): Promise<void> {
    try {
      await this.matter.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, this.createAccessories(this.meters));

      if (!this.withTiles) {
        await this.matter.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, this.createAccessories(Object.entries(TILES)));
      }
    } catch (error) {
      this.logger.error('The energy cannot be shown:', (error as Error).message);

      return;
    }

    this.device.on('change', () => void this.update());
    await this.update();
  }

  private createAccessories(meters: [name: string, meter: Meter][]): MatterAccessory[] {
    return meters.map(([name, meter]) => this.createAccessory(name, meter));
  }

  private createAccessory(name: string, { type, measurements, imported, exported }: Meter): MatterAccessory {
    const isOutlet = type === 'OnOffOutlet';
    const switchOn = () => void setTimeout(() => void this.switchOn(name), SWITCH_ON_DELAY);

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
        ...(isOutlet && { onOff: { onOff: true } }),
        electricalPowerMeasurement: Object.fromEntries(Object.keys(measurements).map((measurement) => [measurement, null])),
        ...((imported || exported) && {
          electricalEnergyMeasurement: {
            ...(imported && { cumulativeEnergyImported: null }),
            ...(exported && { cumulativeEnergyExported: null }),
          },
        }),
      },
      // Nothing is sent to the inverter, the outlet only becomes what it was before
      ...(isOutlet && { handlers: { onOff: { off: switchOn, toggle: switchOn } } }),
    };
  }

  private async switchOn(name: string): Promise<void> {
    this.shown.delete(`${name}:onOff`);
    await this.show(name, 'onOff', { onOff: true });
  }

  private getUuid(name: string): string {
    return this.matter.uuid.generate(`${PLUGIN_NAME}:${name}`);
  }

  private async update(): Promise<void> {
    const state = this.device.getState();

    for (const [name, { type, measurements, imported, exported }] of this.meters) {
      if (type === 'OnOffOutlet') {
        await this.show(name, 'onOff', { onOff: true });
      }

      await this.show(name, 'electricalPowerMeasurement', Object.fromEntries(
        Object.entries(measurements).map(([measurement, getValue]) => [measurement, state ? toMatter(getValue(state)) : null]),
      ));

      // The totals stay valid when the inverter cannot be read
      if (state && (imported || exported)) {
        const createTotal = (key: keyof State['energy']) => {
          const energy = toMatter(state.energy[key]);

          return energy === null ? null : { energy, endTimestamp: Math.floor(state.measuredAt / 1000) };
        };

        await this.show(name, 'electricalEnergyMeasurement', {
          ...(imported && { cumulativeEnergyImported: createTotal(imported) }),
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
