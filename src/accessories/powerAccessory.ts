import type { PlatformAccessory } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { State } from '../deye/apiTypes.js';
import type { DeyeHybridPlatform } from '../platform.js';
import { DeviceAccessory } from './deviceAccessory.js';

/** HomeKit does not allow complete darkness. */
const MIN_LIGHT_LEVEL = 0.0001;

/**
 * HomeKit does not know any watts, so this is a light sensor: one lux stands for one watt.
 */
export class PowerAccessory extends DeviceAccessory {
  public constructor(
    platform: DeyeHybridPlatform,
    accessory: PlatformAccessory,
    device: DeyeAPI,
    getPower: (power: State['power']) => number,
  ) {
    const { LightSensor } = platform.Service;

    super(platform, accessory, device, accessory.getService(LightSensor) || accessory.addService(LightSensor));

    this.show(platform.Characteristic.CurrentAmbientLightLevel, ({ power }) => Math.max(getPower(power), MIN_LIGHT_LEVEL));
  }
}
