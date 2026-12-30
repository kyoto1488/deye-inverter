import type { PlatformAccessory } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { State } from '../deye/apiTypes.js';
import type { DeyeHybridPlatform } from '../platform.js';
import { DeviceAccessory } from './deviceAccessory.js';

/**
 * A contact. HomeKit can send a notification when it opens or closes.
 */
export class ContactAccessory extends DeviceAccessory {
  public constructor(
    platform: DeyeHybridPlatform,
    accessory: PlatformAccessory,
    device: DeyeAPI,
    isOpen: (state: State) => boolean | undefined,
  ) {
    const { ContactSensor } = platform.Service;
    const { ContactSensorState } = platform.Characteristic;

    super(platform, accessory, device, accessory.getService(ContactSensor) || accessory.addService(ContactSensor));

    this.show(ContactSensorState, (state) => {
      const open = isOpen(state);

      return open === undefined
        ? undefined
        : open ? ContactSensorState.CONTACT_NOT_DETECTED : ContactSensorState.CONTACT_DETECTED;
    });
  }
}
