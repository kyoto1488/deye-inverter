import type { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { systemBus, Variant, type ClientInterface, type MessageBus, type ProxyObject } from '@jellybrick/dbus-next';

import { startStopwatch, type Logger } from '../../logger.js';

/**
 * Linux leaves Bluetooth to BlueZ, a service which is used over D-Bus: https://github.com/bluez/bluez/tree/master/doc
 */
const BLUEZ = 'org.bluez';
const ADAPTER = 'org.bluez.Adapter1';
const DEVICE = 'org.bluez.Device1';
const CHARACTERISTIC = 'org.bluez.GattCharacteristic1';
const DBUS = 'org.freedesktop.DBus';
const OBJECT_MANAGER = 'org.freedesktop.DBus.ObjectManager';
const PROPERTIES = 'org.freedesktop.DBus.Properties';

/** In milliseconds. It normally takes 1 to 4 seconds, but some devices are connected and then do not tell their services. */
const CONNECT_TIMEOUT = 7_000;

/** In milliseconds. BlueZ itself always takes 2 seconds to disconnect. */
const DISCONNECT_TIMEOUT = 5_000;

type Values = Record<string, Variant>;

/** Everything that BlueZ knows: the path of an object, its interfaces and their properties. */
type Objects = Record<string, Record<string, Values>>;

interface DBus extends ClientInterface {
  NameHasOwner(name: string): Promise<boolean>;
}

interface ObjectManager extends ClientInterface {
  GetManagedObjects(): Promise<Objects>;
}

interface Properties extends ClientInterface {
  Get(interfaceName: string, name: string): Promise<Variant>;
}

interface Adapter extends ClientInterface {
  SetDiscoveryFilter(filter: Values): Promise<void>;
  StartDiscovery(): Promise<void>;
  StopDiscovery(): Promise<void>;
  RemoveDevice(path: string): Promise<void>;
}

interface Device extends ClientInterface {
  Connect(): Promise<void>;
  Disconnect(): Promise<void>;
}

interface Characteristic extends ClientInterface {
  StartNotify(): Promise<void>;
  WriteValue(value: Buffer, options: Values): Promise<void>;
}

function watchProperty(object: ProxyObject, name: string, listener: (value: unknown) => void): void {
  object.getInterface(PROPERTIES).on('PropertiesChanged', (_interfaceName, changes) => {
    const change = (changes as Values)[name];

    if (change) {
      listener(change.value);
    }
  });
}

/**
 * BlueZ does not answer every call.
 */
async function withTimeout<T>(call: T | Promise<T>, timeout: number): Promise<T> {
  const timer = new AbortController();
  const expiry = sleep(timeout, undefined, { signal: timer.signal }).then(() => {
    throw new Error(`no success within ${timeout / 1000} seconds`);
  });

  try {
    return await Promise.race([call, expiry]);
  } finally {
    timer.abort();
  }
}

/**
 * A device which speaks Bluetooth LE. It only exists while `use()` takes care of its connection.
 */
export class BluetoothDevice {
  private path = '';
  private objects: Objects = {};
  private adapter?: Adapter;
  private device?: Device;

  /** What does not work if it fails now. */
  private obstacle = 'the Bluetooth service of this computer cannot be used';

  private constructor(
    private readonly logger: Logger,
    private readonly bus: MessageBus,
    private readonly address: string,
  ) {}

  /**
   * Connects to a device, uses it and disconnects again, no matter what happens. Gives up when the signal is aborted.
   */
  public static async use<T>(
    logger: Logger,
    address: string,
    signal: AbortSignal,
    action: (device: BluetoothDevice) => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();

    const bus = systemBus();
    const device = new BluetoothDevice(logger, bus, address);

    // Without it, this could take forever: BlueZ does not answer every call, and nobody does if the bus itself fails
    const interruption = new Promise<never>((_resolve, reject) => {
      (bus as EventEmitter).on('error', reject);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });

    try {
      const result = await Promise.race([device.connect().then(() => action(device)), interruption]);
      await device.disconnect();

      return result;
    } catch (error) {
      const { obstacle } = device;
      await device.forget();
      throw new Error(`${obstacle} (${(error as Error).message})`, { cause: error });
    } finally {
      bus.disconnect();
    }
  }

  /**
   * Calls the listener with everything that the device sends from now on.
   */
  public async subscribe(uuid: string, listener: (data: Buffer) => void): Promise<void> {
    const characteristic = await this.getCharacteristic(uuid);
    watchProperty(characteristic, 'Value', (value) => listener(Buffer.from(value as number[])));
    await characteristic.getInterface<Characteristic>(CHARACTERISTIC).StartNotify();
  }

  public async write(uuid: string, data: Buffer): Promise<void> {
    const characteristic = await this.getCharacteristic(uuid);
    await characteristic.getInterface<Characteristic>(CHARACTERISTIC).WriteValue(data, { type: new Variant('s', 'command') });
  }

  private async connect(): Promise<void> {
    const getDuration = startStopwatch();
    const dbus = (await this.bus.getProxyObject(DBUS, '/org/freedesktop/DBus')).getInterface<DBus>(DBUS);

    // The library would let Homebridge crash if its first call was for a service which does not exist
    if (!(await dbus.NameHasOwner(BLUEZ))) {
      throw new Error('BlueZ is not running. Is it installed, and is there an adapter?');
    }

    const manager = (await this.getObject('/')).getInterface<ObjectManager>(OBJECT_MANAGER);
    const objects = await manager.GetManagedObjects();
    const adapterPath = Object.keys(objects).find((path) => objects[path][ADAPTER]?.Powered.value);

    if (!adapterPath) {
      throw new Error('there is no adapter, or it is switched off');
    }

    this.path = `${adapterPath}/dev_${this.address.replaceAll(':', '_')}`;
    this.adapter = (await this.getObject(adapterPath)).getInterface<Adapter>(ADAPTER);

    // BlueZ forgets a device 30 seconds after the last connection
    if (!objects[this.path]) {
      this.obstacle = `the device ${this.address} cannot be found`;
      await this.discover(this.adapter, manager);
    }

    this.obstacle = `the device ${this.address} cannot be connected`;
    await withTimeout(this.openConnection(), CONNECT_TIMEOUT);

    this.objects = await manager.GetManagedObjects();
    this.obstacle = `the device ${this.address} does not answer`;
    this.logger.debug(`Bluetooth: connected after ${getDuration()}`);
  }

  /**
   * The services are what a device offers. Without them, it cannot be used.
   */
  private async openConnection(): Promise<void> {
    const object = await this.getObject(this.path);
    const servicesResolved = new Promise<void>((resolve) => {
      watchProperty(object, 'ServicesResolved', (value) => value && resolve());
    });

    this.device = object.getInterface<Device>(DEVICE);
    await this.device.Connect();

    if (!(await object.getInterface<Properties>(PROPERTIES).Get(DEVICE, 'ServicesResolved')).value) {
      await servicesResolved;
    }
  }

  /**
   * BlueZ also stops searching on its own as soon as the bus is disconnected.
   */
  private async discover(adapter: Adapter, manager: ObjectManager): Promise<void> {
    const found = new Promise<Values | undefined>((resolve) => {
      manager.on('InterfacesAdded', (path, interfaces) => path === this.path && resolve((interfaces as Objects[string])[DEVICE]));
    });

    await adapter.SetDiscoveryFilter({ Transport: new Variant('s', 'le') });
    await adapter.StartDiscovery();
    const properties = await found;
    this.logger.debug(`Bluetooth: found the device with an RSSI of ${properties?.RSSI?.value}`);
    await adapter.StopDiscovery();
  }

  /**
   * BlueZ would keep the connection even if the plugin does not exist anymore.
   */
  private async disconnect(): Promise<void> {
    const getDuration = startStopwatch();
    await this.release(this.device?.Disconnect());
    this.logger.debug(`Bluetooth: disconnected after ${getDuration()}`);
  }

  /**
   * Also disconnects. After that, BlueZ has to search for the device again, in case that something was wrong with what it
   * knew about it.
   */
  private async forget(): Promise<void> {
    await this.release(this.adapter?.RemoveDevice(this.path));
  }

  /**
   * It does not matter if this fails.
   */
  private async release(call: Promise<void> | undefined): Promise<void> {
    await withTimeout<void>(call, DISCONNECT_TIMEOUT).catch(() => {});
  }

  private getCharacteristic(uuid: string): Promise<ProxyObject> {
    const path = Object.keys(this.objects)
      .find((candidate) => candidate.startsWith(`${this.path}/`) && this.objects[candidate][CHARACTERISTIC]?.UUID.value === uuid);

    if (!path) {
      throw new Error(`it has no characteristic ${uuid}`);
    }

    return this.getObject(path);
  }

  private getObject(path: string): Promise<ProxyObject> {
    return this.bus.getProxyObject(BLUEZ, path);
  }
}
