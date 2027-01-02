import type { Info, State } from '../apiTypes.js';
import type { Block } from './modbus.js';

/**
 * The registers of single-phase hybrid inverters. Everything here comes from the "Modbus protocol V120" of Deye.
 */

/** What hardly ever changes. */
export const SETTINGS: Block[] = [{ first: 0, count: 55 }, { first: 204, count: 41 }];

/** What the inverter measures. It is a single block, so all the values belong to the same moment. */
export const MEASUREMENTS: Block = { first: 72, count: 123 };

/** The protocol only knows 0x0300, the other numbers are used by some firmware versions. */
const SINGLE_PHASE_HYBRIDS = [0x0300, 0x0003, 0x0103, 0x0104];

/** The work mode in which the grid is measured by a current transformer behind the electricity meter. */
const ZERO_EXPORT_TO_CT = 2;

/**
 * What has been read from the inverter.
 */
export class Registers {
  private readonly values = new Map<number, number>();

  public add({ first }: Block, values: number[]): void {
    values.forEach((value, index) => this.values.set(first + index, value));
  }

  /** Every register has 16 bits. */
  public get(address: number): number {
    return this.values.get(address) ?? NaN;
  }

  public getSigned(address: number): number {
    return this.get(address) << 16 >> 16;
  }

  /** The two halves of a long number are not always next to each other. */
  public getLong(low: number, high: number): number {
    return this.get(high) * 0x10000 + this.get(low);
  }

  public getHex(address: number): string {
    return this.get(address).toString(16).padStart(4, '0');
  }
}

/**
 * Every bit stands for one code, the lowest one for 01.
 */
function decodeCodes(prefix: string, registers: Registers, addresses: number[]): string[] {
  return addresses.flatMap((address, word) => Array.from({ length: 16 }, (_, bit) => bit)
    .filter((bit) => registers.get(address) & (1 << bit))
    .map((bit) => `${prefix}${String(word * 16 + bit + 1).padStart(2, '0')}`));
}

function decodeTemperature(value: number): number {
  return value === 0 ? NaN : (value - 1000) / 10;
}

/** The unit of the inverter is 0.1 kWh. */
function decodeEnergy(value: number): number {
  return value * 100;
}

export function decodeInfo(registers: Registers): Info {
  if (!SINGLE_PHASE_HYBRIDS.includes(registers.get(0))) {
    throw new Error(`this is not a single-phase hybrid inverter, its type is 0x${registers.getHex(0)}`);
  }

  return {
    serialNumber: Buffer.from([3, 4, 5, 6, 7].map((address) => registers.getHex(address)).join(''), 'hex').toString('latin1'),
    ratedPower: registers.getLong(16, 17) / 10,
    firmware: `${registers.getHex(13)}-${registers.getHex(11)}`,
  };
}

export function decodeState(registers: Registers): State {
  // Zero degrees are reported as 1000
  if (registers.get(91) === 0) {
    throw new Error('the inverter does not measure anything at the moment');
  }

  const powerUnit = registers.get(54) === 10 ? 10 : 1;
  const gridFrequency = registers.get(79) / 100;
  const batteryCurrent = registers.getSigned(191) / 100;

  return {
    measuredAt: Date.now(),
    problems: [...decodeCodes('W', registers, [101, 102]), ...decodeCodes('F', registers, [103, 104, 105, 106])],
    outageStart: undefined,
    // The voltage is not reliable: it may keep its last value during a power outage
    gridConnected: registers.get(194) === 1 && gridFrequency > 0,
    battery: {
      level: registers.get(184),
      temperature: decodeTemperature(registers.get(182)),
      capacity: registers.get(204),
      shutdownLevel: registers.get(217),
      averageCurrent: batteryCurrent,
    },
    temperature: decodeTemperature(registers.get(91)),
    power: {
      house: registers.getSigned(178) * powerUnit,
      // In this mode, the house includes what is not connected to the inverter. So the grid has to include it as well.
      grid: registers.getSigned(registers.get(244) === ZERO_EXPORT_TO_CT ? 172 : 169) * powerUnit,
      battery: registers.getSigned(190) * powerUnit,
    },
    voltage: {
      house: registers.get(157) / 10,
      grid: registers.get(150) / 10,
      battery: registers.get(183) / 100,
    },
    current: {
      grid: registers.getSigned(160) / 100,
      battery: batteryCurrent,
    },
    frequency: {
      house: registers.get(192) / 100,
      grid: gridFrequency,
    },
    energy: {
      house: decodeEnergy(registers.getLong(85, 86)),
      gridImport: decodeEnergy(registers.getLong(78, 80)),
      gridExport: decodeEnergy(registers.getLong(81, 82)),
      batteryCharge: decodeEnergy(registers.getLong(72, 73)),
      batteryDischarge: decodeEnergy(registers.getLong(74, 75)),
    },
  };
}
