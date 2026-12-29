import type { Characteristic, CharacteristicValue, PlatformAccessory, Service, WithUUID } from 'homebridge';

import type DeyeAPI from '../deye/api.js';
import type { State } from '../deye/apiTypes.js';
import type { DeyeHybridPlatform } from '../platform.js';

type CharacteristicType = WithUUID<new () => Characteristic>;

/** Returns undefined or NaN if the value is unknown. */
type ValueGetter = (state: State) => CharacteristicValue | undefined;

/**
 * What the accessories have in common: they show the state of the inverter in HomeKit.
 */
export abstract class DeviceAccessory {
  private readonly values = new Map<Characteristic, ValueGetter>();
  private responding = false;

  protected constructor(
    private readonly platform: DeyeHybridPlatform,
    private readonly accessory: PlatformAccessory,
    private readonly device: DeyeAPI,
    private readonly service: Service,
  ) {
    accessory.getService(platform.Service.AccessoryInformation)!
      .setCharacteristic(platform.Characteristic.Manufacturer, 'Deye');

    device.on('change', () => this.update());
  }

  /**
   * Derives the value of a characteristic from the state of the inverter.
   */
  protected show(type: CharacteristicType, getValue: ValueGetter, service = this.service): void {
    const characteristic = service.getCharacteristic(type);
    this.values.set(characteristic, getValue);

    characteristic.onGet(() => {
      const value = this.getValue(getValue);

      if (value === undefined) {
        const { HapStatusError, HAPStatus } = this.platform.api.hap;

        // HomeKit shows "No Response" when it gets this error
        throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      }

      return value;
    });
  }

  private getValue(getValue: ValueGetter): CharacteristicValue | undefined {
    const state = this.device.getState();
    const value = state && getValue(state);

    return Number.isNaN(value) ? undefined : value;
  }

  private update(): void {
    const info = this.device.getInfo();
    const recovered = !this.responding;
    this.responding = this.device.getState() !== undefined;

    if (info) {
      const { FirmwareRevision, Model, SerialNumber } = this.platform.Characteristic;
      const information = this.accessory.getService(this.platform.Service.AccessoryInformation)!
        .updateCharacteristic(Model, info.ratedPower ? `Hybrid inverter, ${info.ratedPower / 1000} kW` : 'Hybrid inverter')
        .updateCharacteristic(SerialNumber, info.serialNumber);

      // HomeKit only accepts numbers with dots between them
      if (info.firmware && /^\d+(-\d+){1,2}$/.test(info.firmware)) {
        information.updateCharacteristic(FirmwareRevision, info.firmware.replaceAll('-', '.'));
      }
    }

    for (const [characteristic, getValue] of this.values) {
      const value = this.getValue(getValue);

      if (value === undefined) {
        continue;
      }

      // HomeKit has to be told that there is a response again, even if the value is still the same
      if (recovered) {
        characteristic.sendEventNotification(value);
      } else {
        characteristic.updateValue(value);
      }
    }
  }
}
