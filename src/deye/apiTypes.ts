export interface Info {
  serialNumber: string;
  /** In watts. */
  ratedPower: number;
  /** For example "4389-1516". */
  firmware: string | undefined;
}

/**
 * What is known about the inverter. A number is NaN if Deye Cloud does not deliver it, because that depends on the model.
 */
export interface State {
  /** When the inverter has measured all this, in milliseconds. */
  measuredAt: number;
  /** For example "AC_NoUtillity_Fault F35" from Deye Cloud, or only "F35". Undefined if they could not be read. */
  problems: string[] | undefined;
  /** When the power outage has begun, in milliseconds. Undefined if there is none, or if nobody has seen its beginning. */
  outageStart: number | undefined;
  /** There is electricity in the grid, even if the inverter does not take any at the moment. */
  gridConnected: boolean | undefined;
  battery: {
    /** In percent. */
    level: number;
    /** In degrees Celsius. */
    temperature: number;
    /** In ampere-hours. */
    capacity: number;
    /** In percent. During a power outage, the inverter switches off at this charge. */
    shutdownLevel: number;
    /** In amperes, with the same sign as the power, but without its peaks. */
    averageCurrent: number;
  };
  /** The temperature of the heat sink, in degrees Celsius. */
  temperature: number;
  /** In watts. */
  power: {
    house: number;
    /** Positive if it comes from the grid, negative if it goes there. */
    grid: number;
    /** Positive if the battery is being discharged, negative if it is being charged. */
    battery: number;
  };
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
  /** In hertz. */
  frequency: {
    /** What the inverter supplies, even during a power outage. */
    house: number;
    grid: number;
  };
  /** Everything since the inverter has been installed, in watt-hours. */
  energy: {
    house: number;
    gridImport: number;
    gridExport: number;
    batteryCharge: number;
    batteryDischarge: number;
  };
}
