import type {
  API,
  Characteristic,
  DynamicPlatformPlugin,
  Logging,
  MatterAccessory,
  PlatformAccessory,
  PlatformConfig,
  Service,
} from 'homebridge';

import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { ContactAccessory } from './accessories/contactAccessory.js';
import type { DeviceAccessory } from './accessories/deviceAccessory.js';
import DeyeAPI from './deye/api.js';
import { REGIONS, type Account } from './deye/cloud.js';
import { EnergyMeters } from './matter/energyMeters.js';

const REQUIRED_OPTIONS = ['appId', 'appSecret', 'login', 'password'] as const;

/** It draws with native code. If there is none for this computer, at least everything else has to work. */
const camera = await import('./accessories/cameraAccessory.js').catch((error: Error) => error);

type AccessoryContext = [platform: DeyeHybridPlatform, accessory: PlatformAccessory, device: DeyeAPI];
type AccessoryFactory = (...context: AccessoryContext) => DeviceAccessory;

/** The names are a part of the UUIDs: HomeKit would take an accessory with another name for a new one. */
const ACCESSORIES: Record<string, AccessoryFactory> = {
  'Grid': (...context) => new ContactAccessory(...context, ({ gridConnected }) => gridConnected),
  'Energy': (...context) => {
    if (camera instanceof Error) {
      throw camera;
    }

    return new camera.CameraAccessory(...context);
  },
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
  private readonly cachedMatterAccessories: MatterAccessory[] = [];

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

  /**
   * The same for the accessories of Matter. They are only needed to remove those which do not exist anymore.
   */
  configureMatterAccessory(accessory: MatterAccessory) {
    this.logger.info('Loading Matter accessory from cache:', accessory.displayName);
    this.cachedMatterAccessories.push(accessory);
  }

  private connectDevice(): void {
    const { matter } = this.api;
    const { region, serialNumber } = this.config;
    const [appId, appSecret, login, password] = REQUIRED_OPTIONS.map((option) => String(this.config[option]));
    const account: Account = { region: region in REGIONS ? region : 'eu', appId, appSecret, login, password };
    const device = new DeyeAPI(this.logger, account, serialNumber && String(serialNumber));

    this.showAccessories(device);

    if (matter) {
      void new EnergyMeters(matter, this.logger, device, this.cachedMatterAccessories).start();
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

      if (cachedAccessory) {
        unusedAccessories.delete(cachedAccessory);
      }

      try {
        create(this, accessory, device);
      } catch (error) {
        this.logger.error(`${name} cannot be shown:`, (error as Error).message);
        continue;
      }

      if (!cachedAccessory) {
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
    }

    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [...unusedAccessories]);
  }
}
