import type { PlatformAccessory } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { DeyeHybridPlatform } from '../platform.js';
import { DeviceAccessory } from './deviceAccessory.js';

/**
 * The charge of the battery on a tile of its own. Only the humidity sensor of HomeKit shows a percentage there.
 */
export class ChargeAccessory extends DeviceAccessory {
  public constructor(platform: DeyeHybridPlatform, accessory: PlatformAccessory, device: DeyeAPI) {
    const { HumiditySensor } = platform.Service;

    super(platform, accessory, device, accessory.getService(HumiditySensor) || accessory.addService(HumiditySensor));

    this.show(platform.Characteristic.CurrentRelativeHumidity, ({ battery }) => battery.level);
  }
}
