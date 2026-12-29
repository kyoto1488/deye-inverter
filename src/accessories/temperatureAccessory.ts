import type { PlatformAccessory } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { State } from '../deye/apiTypes.js';
import type { DeyeHybridPlatform } from '../platform.js';
import { DeviceAccessory } from './deviceAccessory.js';

export class TemperatureAccessory extends DeviceAccessory {
  public constructor(
    platform: DeyeHybridPlatform,
    accessory: PlatformAccessory,
    device: DeyeAPI,
    getTemperature: (state: State) => number,
  ) {
    const { TemperatureSensor } = platform.Service;

    super(platform, accessory, device, accessory.getService(TemperatureSensor) || accessory.addService(TemperatureSensor));

    this.show(platform.Characteristic.CurrentTemperature, getTemperature);
  }
}
