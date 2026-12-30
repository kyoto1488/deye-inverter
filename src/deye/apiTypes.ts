export interface Info {
  serialNumber: string;
  /** In watts. */
  ratedPower: number;
  /** For example "4389-1516". */
  firmware: string | undefined;
}

export interface Problem {
  /** As Deye Cloud calls it, for example "AC_NoUtillity_Fault F35". */
  name: string;
  /** It is not only a notice or a warning. */
  failure: boolean;
}

/** One of the inputs for solar panels. */
export interface SolarInput {
  /** In watts. */
  power: number;
  /** In volts. */
  voltage: number;
  /** In amperes. */
  current: number;
}

/**
 * What the cloud knows about the inverter. A number is NaN if the cloud does not deliver it, because that depends on the
 * model.
 */
export interface State {
  /** When the inverter has measured all this, in milliseconds. */
  measuredAt: number;
  /** Undefined if they could not be read. */
  problems: Problem[] | undefined;
  gridConnected: boolean | undefined;
  /** The battery supplies at least half of what the house needs. */
  onBattery: boolean | undefined;
  battery: {
    /** In percent. */
    level: number;
    /** In degrees Celsius. */
    temperature: number;
  };
  /** The temperature of the heat sink, in degrees Celsius. */
  temperature: number;
  /** In watts. */
  power: {
    solar: number;
    house: number;
    /** Positive if it comes from the grid, negative if it goes there. */
    grid: number;
    /** Positive if the battery is being discharged, negative if it is being charged. */
    battery: number;
  };
  solarInputs: [SolarInput, SolarInput];
  /** In volts. */
  voltage: {
    house: number;
    grid: number;
    battery: number;
  };
  /** In amperes, with the same signs as the power. */
  current: {
    grid: number;
    battery: number;
  };
  /** The frequency of the grid, in hertz. */
  frequency: number;
  /** Everything since the inverter has been installed, in watt-hours. */
  energy: {
    solar: number;
    house: number;
    gridImport: number;
    gridExport: number;
    batteryCharge: number;
    batteryDischarge: number;
  };
}
