import type {
  API,
  Characteristic,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
  Service,
} from 'homebridge';

import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { BatteryAccessory } from './accessories/batteryAccessory.js';
import { ContactAccessory } from './accessories/contactAccessory.js';
import type { DeviceAccessory } from './accessories/deviceAccessory.js';
import { PowerAccessory } from './accessories/powerAccessory.js';
import { TemperatureAccessory } from './accessories/temperatureAccessory.js';
import DeyeAPI from './deye/api.js';
import { REGIONS, type Account } from './deye/cloud.js';
import { EnergyMeters } from './matter/energyMeters.js';

const REQUIRED_OPTIONS = ['appId', 'appSecret', 'login', 'password'] as const;

type AccessoryContext = [platform: DeyeHybridPlatform, accessory: PlatformAccessory, device: DeyeAPI];
type AccessoryFactory = (...context: AccessoryContext) => DeviceAccessory;

/** The names are a part of the UUIDs: HomeKit would take an accessory with another name for a new one. */
const ACCESSORIES: Record<string, AccessoryFactory> = {
  'Battery': (...context) => new BatteryAccessory(...context),
  'Grid': (...context) => new ContactAccessory(...context, ({ gridConnected }) => gridConnected),
  'Inverter Status': (...context) => new ContactAccessory(...context, ({ problems }) => problems && !problems.some(({ failure }) => failure)),
  'Battery Temperature': (...context) => new TemperatureAccessory(...context, ({ battery }) => battery.temperature),
  'Inverter Temperature': (...context) => new TemperatureAccessory(...context, ({ temperature }) => temperature),
  'Solar Power': (...context) => new PowerAccessory(...context, ({ solar }) => solar),
  'House Power': (...context) => new PowerAccessory(...context, ({ house }) => house),
  'Grid Import': (...context) => new PowerAccessory(...context, ({ grid }) => grid),
  'Grid Export': (...context) => new PowerAccessory(...context, ({ grid }) => -grid),
  'Battery Charge': (...context) => new PowerAccessory(...context, ({ battery }) => -battery),
  'Battery Discharge': (...context) => new PowerAccessory(...context, ({ battery }) => battery),
};

/**
 * HomebridgePlatform
 * This class is the main constructor for your plugin, this is where you should
 * parse the user config and discover/register accessories with Homebridge.
 */
export class DeyeHybridPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;

  // this is used to track restored cached accessories
  private readonly cachedAccessories: PlatformAccessory[] = [];

  constructor(
    public readonly logger: Logging,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;

    this.logger.debug('Finished initializing platform:', this.config.name);

    // When this event is fired it means Homebridge has restored all cached accessories from disk.
    // Dynamic Platform plugins should only register new accessories after this event was fired,
    // in order to ensure they weren't added to homebridge already. This event can also be used
    // to start discovery of new accessories.
    this.api.on('didFinishLaunching', () => {
      this.logger.debug('Executed didFinishLaunching callback');

      const missing = REQUIRED_OPTIONS.filter((option) => !this.config[option]);

      if (missing.length === 0) {
        this.connectDevice();
      } else {
        this.logger.error('Please complete the config of the plugin, this is missing:', missing.join(', '));
      }
    });
  }

  /**
   * This function is invoked when homebridge restores cached accessories from disk at startup.
   * It should be used to set up event handlers for characteristics and update respective values.
   */
  configureAccessory(accessory: PlatformAccessory) {
    this.logger.info('Loading accessory from cache:', accessory.displayName);
    this.cachedAccessories.push(accessory);
  }

  private connectDevice(): void {
    const { matter } = this.api;
    const { region, serialNumber } = this.config;
    const [appId, appSecret, login, password] = REQUIRED_OPTIONS.map((option) => String(this.config[option]));
    const account: Account = { region: region in REGIONS ? region : 'eu', appId, appSecret, login, password };
    const device = new DeyeAPI(this.logger, account, serialNumber && String(serialNumber));

    this.showAccessories(device);

    if (matter) {
      void new EnergyMeters(matter, this.logger, device).start();
    }

    this.api.on('shutdown', () => device.stop());
    void device.start();
  }

  private showAccessories(device: DeyeAPI): void {
    const unusedAccessories = new Set(this.cachedAccessories);

    for (const [name, create] of Object.entries(ACCESSORIES)) {
      const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${name}`);
      const cachedAccessory = this.cachedAccessories.find((accessory) => accessory.UUID === uuid);
      const accessory = cachedAccessory ?? new this.api.platformAccessory(name, uuid);

      create(this, accessory, device);

      if (cachedAccessory) {
        unusedAccessories.delete(cachedAccessory);
      } else {
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
    }

    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [...unusedAccessories]);
  }
}
