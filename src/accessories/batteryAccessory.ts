import type { PlatformAccessory } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { DeyeHybridPlatform } from '../platform.js';
import { DeviceAccessory } from './deviceAccessory.js';

/** In watts. The inverter reports almost 70 even if the battery is full and gets nothing according to its own electronics. */
const MIN_CHARGING_POWER = 100;

/** In percent. */
const LOW_LEVEL = 20;

/**
 * HomeKit has no accessory for a battery, it only shows the battery of other accessories in their details. That is why
 * this one is a humidity sensor: nothing else has a tile with a percentage.
 */
export class BatteryAccessory extends DeviceAccessory {
  public constructor(platform: DeyeHybridPlatform, accessory: PlatformAccessory, device: DeyeAPI) {
    const { Battery, HumiditySensor } = platform.Service;
    const { BatteryLevel, ChargingState, CurrentRelativeHumidity, StatusLowBattery } = platform.Characteristic;

    const sensor = accessory.getService(HumiditySensor) || accessory.addService(HumiditySensor);
    const battery = accessory.getService(Battery) || accessory.addService(Battery);

    super(platform, accessory, device, sensor);

    this.show(CurrentRelativeHumidity, (state) => state.battery.level);
    this.show(BatteryLevel, (state) => state.battery.level, battery);

    this.show(ChargingState, ({ power }) => power.battery <= -MIN_CHARGING_POWER
      ? ChargingState.CHARGING
      : ChargingState.NOT_CHARGING, battery);

    this.show(StatusLowBattery, (state) => state.battery.level < LOW_LEVEL
      ? StatusLowBattery.BATTERY_LEVEL_LOW
      : StatusLowBattery.BATTERY_LEVEL_NORMAL, battery);
  }
}
