import type { PlatformAccessory } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { State } from '../deye/apiTypes.js';
import type { DeyeHybridPlatform } from '../platform.js';
import { DeviceAccessory } from './deviceAccessory.js';

/**
 * A contact which is closed as long as everything is fine. HomeKit can send a notification when it opens.
 */
export class ContactAccessory extends DeviceAccessory {
  public constructor(
    platform: DeyeHybridPlatform,
    accessory: PlatformAccessory,
    device: DeyeAPI,
    isFine: (state: State) => boolean | undefined,
  ) {
    const { ContactSensor } = platform.Service;
    const { ContactSensorState } = platform.Characteristic;

    super(platform, accessory, device, accessory.getService(ContactSensor) || accessory.addService(ContactSensor));

    this.show(ContactSensorState, (state) => {
      const fine = isFine(state);

      return fine === undefined
        ? undefined
        : fine ? ContactSensorState.CONTACT_DETECTED : ContactSensorState.CONTACT_NOT_DETECTED;
    });
  }
}
