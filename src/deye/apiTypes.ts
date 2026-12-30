export interface Info {
  serialNumber: string;
  /** In watts. */
  ratedPower: number;
  /** For example "4389-1516". */
  firmware: string | undefined;
}

/**
 * What the cloud knows about the inverter. A number is NaN if the cloud does not deliver it, because that depends on the
 * model.
 */
export interface State {
  /** When the inverter has measured all this, in milliseconds. */
  measuredAt: number;
  /** As Deye Cloud calls them, for example "AC_NoUtillity_Fault F35". Undefined if they could not be read. */
  problems: string[] | undefined;
  /** There is electricity in the grid, even if the inverter does not take any at the moment. */
  gridConnected: boolean | undefined;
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
    house: number;
    /** Positive if it comes from the grid, negative if it goes there. */
    grid: number;
    /** Positive if the battery is being discharged, negative if it is being charged. */
    battery: number;
    /** Positive if the inverter supplies electricity, negative if it takes some, for example to charge the battery. */
    output: number;
  };
  /** In volts. */
  voltage: {
    house: number;
    grid: number;
    battery: number;
    output: number;
  };
  /** In amperes, with the same signs as the power. */
  current: {
    grid: number;
    battery: number;
    output: number;
  };
  /** In hertz. */
  frequency: {
    grid: number;
    /** The house gets the same, even during a power outage. */
    output: number;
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
