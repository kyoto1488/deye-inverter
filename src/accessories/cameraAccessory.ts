import type { PlatformAccessory } from 'homebridge';

import { EnergyCamera } from '../camera/energyCamera.js';
import type DeyeAPI from '../deye/api.js';
import { isCharging, isLow } from '../deye/battery.js';
import type { DeyeHybridPlatform } from '../platform.js';
import { DeviceAccessory } from './deviceAccessory.js';

/**
 * The time zone from the config. Without it, the camera uses the one of this computer, and servers often have UTC.
 */
function getTimeZone({ config, logger }: DeyeHybridPlatform): string | undefined {
  const timeZone = config.timeZone || undefined;

  try {
    Intl.DateTimeFormat('ru', { timeZone });

    return timeZone;
  } catch {
    logger.error(`There is no time zone "${timeZone}", so the camera uses the one of this computer. A right one is for example Europe/Berlin`);

    return undefined;
  }
}

/**
 * A camera which shows where the electricity comes from and where it goes. Its details also tell the charge of the battery,
 * and whether it is charging or low.
 */
export class CameraAccessory extends DeviceAccessory {
  public constructor(platform: DeyeHybridPlatform, accessory: PlatformAccessory, device: DeyeAPI) {
    const { Battery } = platform.Service;
    const { BatteryLevel, ChargingState, StatusLowBattery } = platform.Characteristic;

    super(platform, accessory, device, accessory.getService(Battery) || accessory.addService(Battery));

    this.show(BatteryLevel, (state) => state.battery.level);
    this.show(ChargingState, (state) => isCharging(state) ? ChargingState.CHARGING : ChargingState.NOT_CHARGING);
    this.show(StatusLowBattery, (state) => isLow(state)
      ? StatusLowBattery.BATTERY_LEVEL_LOW
      : StatusLowBattery.BATTERY_LEVEL_NORMAL);

    const camera = new EnergyCamera(platform.api, platform.logger, () => device.getState(), getTimeZone(platform));
    accessory.configureController(camera.controller);
  }
}
