import type { PlatformAccessory } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { DeyeHybridPlatform } from '../platform.js';
import { TemperatureAccessory } from './temperatureAccessory.js';

/** In watts. The inverter reports almost 70 even if the battery is full and gets nothing according to its own electronics. */
const MIN_CHARGING_POWER = 100;

/** In percent. */
const LOW_LEVEL = 20;

/**
 * The temperature of the battery. HomeKit has no accessory for the charge, it shows it in the details of this one.
 */
export class BatteryAccessory extends TemperatureAccessory {
  public constructor(platform: DeyeHybridPlatform, accessory: PlatformAccessory, device: DeyeAPI) {
    const { Battery } = platform.Service;
    const { BatteryLevel, ChargingState, StatusLowBattery } = platform.Characteristic;

    super(platform, accessory, device, (state) => state.battery.temperature);

    const battery = accessory.getService(Battery) || accessory.addService(Battery);

    this.show(BatteryLevel, (state) => state.battery.level, battery);

    this.show(ChargingState, ({ power }) => power.battery <= -MIN_CHARGING_POWER
      ? ChargingState.CHARGING
      : ChargingState.NOT_CHARGING, battery);

    this.show(StatusLowBattery, (state) => state.battery.level < LOW_LEVEL
      ? StatusLowBattery.BATTERY_LEVEL_LOW
      : StatusLowBattery.BATTERY_LEVEL_NORMAL, battery);
  }
}
