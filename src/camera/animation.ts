import type { State } from '../deye/apiTypes.js';
import { getRemainingTime, isCharging, isLow } from '../deye/battery.js';

/** In seconds, like all the times here. The charge needs longer than everything else. */
const LEVEL_DURATION = 2;
const DURATION = 1.2;
const TEXT_DURATION = 0.9;

/** Apple Home needs a moment until it shows the video. */
const OPENING_DELAY = 0.5;

/** When the lights which run along the ring look best in a picture without movement. */
const STILL_TIME = 0.64;

/** How often the numbers change per second while they count, nobody could read more. */
const COUNTING_RATE = 12;

/** In percent. Smaller changes of the charge are not worth counting, its digits are replaced like a text. */
const MIN_COUNTED_CHANGE = 4;

/** In watts. */
const MIN_FLOW = 30;

/** In percent. */
const FULL_LEVEL = 99;

/** In milliseconds. */
const DAY = 24 * 60 * 60_000;

export const UNKNOWN = '–';

/** What the picture shows. */
interface View {
  /** How much can be seen of something, from 0 to 1. */
  shares: {
    known: number;
    mains: number;
    low: number;
    charging: number;
    gridFlow: number;
    batteryFlow: number;
  };
  /** They are NaN if they are unknown. */
  numbers: {
    level: number;
    grid: number;
    battery: number;
    house: number;
    batteryTemperature: number;
    inverterTemperature: number;
  };
  texts: {
    mains: string;
    outage: string;
    /** What the battery does. It is empty if there is the remaining time instead. */
    battery: string;
    /** The label of the remaining time. */
    remaining: string;
    batteryFlow: string;
  };
  /** The hours and minutes, each with its unit. What is not needed is empty. */
  remainingTime: string[];
}

/** A text which is being replaced by another one. */
export interface TextChange {
  from: string;
  to: string;
  /** From 0 to 1. */
  progress: number;
}

/** What the picture shows at a certain moment. */
export interface Scene {
  /** In seconds. */
  time: number;
  /** How far the electricity has come, in pixels. */
  distance: number;
  shares: View['shares'];
  numbers: View['numbers'];
  /** The charge as the ring shows it, which moves without steps. */
  level: number;
  /** The hundreds, tens and ones of the charge. */
  digits: TextChange[];
  texts: Record<keyof View['texts'], TextChange>;
  remainingTime: TextChange[];
}

function getBatteryText(state: State | undefined): string {
  if (state?.gridConnected === undefined) {
    return '';
  }

  if (isCharging(state)) {
    return 'Заряжается';
  }

  if (!state.gridConnected) {
    return isLow(state) ? 'Мало заряда' : 'Питает дом';
  }

  if (state.power.battery > MIN_FLOW) {
    return 'Питает дом';
  }

  return state.battery.level >= FULL_LEVEL ? 'Заряжена' : 'В резерве';
}

/**
 * The time, or the date if that was more than a day ago.
 */
function formatOutageStart(start: number, timeZone?: string): string {
  return new Date(start).toLocaleString('ru', Date.now() - start < DAY
    ? { hour: '2-digit', minute: '2-digit', timeZone }
    : { day: 'numeric', month: 'short', timeZone });
}

/**
 * In steps of ten minutes, and only the hours if there are many of them: more would pretend to be more precise than it is.
 */
function formatRemainingTime(time: number): string[] {
  if (Number.isNaN(time)) {
    return ['', '', '', ''];
  }

  const allMinutes = Math.max(Math.round(time * 6), 1) * 10;
  const hours = Math.floor(allMinutes / 60);
  const minutes = allMinutes % 60;

  if (hours >= 10) {
    return [String(Math.round(time)), 'ч', '', ''];
  }

  return [
    ...hours ? [String(hours), 'ч'] : ['', ''],
    ...minutes ? [(hours ? ' ' : '') + minutes, 'м'] : ['', ''],
  ];
}

function createView(state: State | undefined, timeZone?: string): View {
  const gridConnected = state?.gridConnected;
  const remainingTime = state ? getRemainingTime(state) : NaN;
  const charging = state !== undefined && isCharging(state);
  const { house = NaN, grid = NaN, battery = NaN } = state?.power ?? {};

  return {
    shares: {
      known: Number(gridConnected !== undefined),
      mains: Number(gridConnected !== false),
      low: Number(state !== undefined && isLow(state)),
      charging: Number(charging),
      gridFlow: Number(grid > MIN_FLOW),
      batteryFlow: Number(battery > MIN_FLOW),
    },
    numbers: {
      level: Math.round(state?.battery.level ?? NaN),
      grid: Math.max(grid, 0),
      // It is negative while the battery is being charged, but also a little if nothing happens
      battery: charging ? battery : Math.max(battery, 0),
      house,
      batteryTemperature: state?.battery.temperature ?? NaN,
      inverterTemperature: state?.temperature ?? NaN,
    },
    texts: {
      mains: gridConnected === undefined ? 'Нет данных' : gridConnected ? 'Свет есть' : 'Света нет',
      outage: gridConnected === false && state?.outageStart ? ` с ${formatOutageStart(state.outageStart, timeZone)}` : '',
      battery: Number.isNaN(remainingTime) ? getBatteryText(state) : '',
      remaining: Number.isNaN(remainingTime) ? '' : 'Осталось',
      batteryFlow: charging ? 'В батарею' : 'Из батареи',
    },
    remainingTime: formatRemainingTime(remainingTime),
  };
}

/**
 * From 0 to 1, slow at the beginning and at the end.
 */
function getProgress(elapsed: number, duration: number): number {
  const progress = Math.min(Math.max(elapsed / duration, 0), 1);

  return progress * progress * (3 - 2 * progress);
}

/**
 * A number which has been unknown starts at zero.
 */
function changeNumber(from: number, to: number, progress: number): number {
  return (Number.isNaN(from) ? 0 : from) * (1 - progress) + to * progress;
}

function changeNumbers<T extends Record<string, number>>(from: T, to: T, progress: number): T {
  return Object.fromEntries(Object.entries(to).map(([name, value]) => [name, changeNumber(from[name], value, progress)])) as T;
}

function getDigits(level: number): string[] {
  return Number.isNaN(level) ? ['', '', UNKNOWN] : [...String(level).padStart(3)].map((digit) => digit.trim());
}

function createScene(from: View, to: View, elapsed: number, time: number, distance: number): Scene {
  const countingTime = Math.floor(elapsed * COUNTING_RATE) / COUNTING_RATE;
  const textProgress = getProgress(elapsed, TEXT_DURATION);
  const replace = (text: string, newText: string): TextChange => ({ from: text, to: newText, progress: textProgress });

  let [level, newLevel] = [from.numbers.level, to.numbers.level];

  if (!(Math.abs(newLevel - level) < MIN_COUNTED_CHANGE)) {
    newLevel = Math.round(changeNumber(level, newLevel, getProgress(countingTime, LEVEL_DURATION)));
    level = newLevel;
  }

  const digits = getDigits(level);

  return {
    time,
    distance,
    shares: changeNumbers(from.shares, to.shares, getProgress(elapsed, DURATION)),
    numbers: changeNumbers(from.numbers, to.numbers, getProgress(countingTime, DURATION)),
    level: changeNumber(from.numbers.level, to.numbers.level, getProgress(elapsed, LEVEL_DURATION)),
    digits: getDigits(newLevel).map((digit, index) => replace(digits[index], digit)),
    texts: {
      mains: replace(from.texts.mains, to.texts.mains),
      outage: replace(from.texts.outage, to.texts.outage),
      battery: replace(from.texts.battery, to.texts.battery),
      remaining: replace(from.texts.remaining, to.texts.remaining),
      batteryFlow: replace(from.texts.batteryFlow, to.texts.batteryFlow),
    },
    remainingTime: to.remainingTime.map((part, index) => replace(from.remainingTime[index], part)),
  };
}

/**
 * The picture for Apple Home while nobody has opened the camera.
 *
 * @param timeZone For the beginning of a power outage. Without it, that is shown in the time zone of this computer.
 */
export function createStill(state: State | undefined, timeZone?: string): Scene {
  const view = createView(state, timeZone);

  return createScene(view, view, LEVEL_DURATION, STILL_TIME, 0);
}

/**
 * Makes the picture follow the state of the inverter for somebody who has opened the camera.
 */
export class Animation {
  private state: State | undefined;
  private from: View;
  private to: View;
  private start = OPENING_DELAY;
  private time = 0;
  private distance = 0;

  public constructor(
    private readonly getState: () => State | undefined,
    private readonly timeZone?: string,
  ) {
    this.state = getState();
    this.to = createView(this.state, timeZone);

    // Everything counts up from zero at the beginning, only the colors and the texts are already there
    const { shares, numbers, texts, remainingTime } = this.to;
    this.from = {
      shares: { ...shares, charging: 0, gridFlow: 0, batteryFlow: 0 },
      numbers: { level: 0, grid: 0, battery: 0, house: 0, batteryTemperature: 0, inverterTemperature: 0 },
      texts,
      remainingTime,
    };

    if (Number.isNaN(numbers.level)) {
      this.from = this.to;
    }
  }

  /**
   * @param time In seconds since the camera has been opened. It must not go back.
   */
  public getScene(time: number): Scene {
    const state = this.getState();

    // A change waits until the last one is over
    if (state !== this.state && time >= this.start + LEVEL_DURATION) {
      this.state = state;
      this.from = this.to;
      this.to = createView(state, this.timeZone);
      this.start = time;
    }

    const scene = createScene(this.from, this.to, time - this.start, time, this.distance);
    const { house, grid, battery } = scene.numbers;
    const power = Math.max(...[house, grid, Math.abs(battery)].filter((value) => !Number.isNaN(value)), 0);

    // The more power, the faster
    this.distance += (time - this.time) * (60 + 3.4 * Math.sqrt(Math.min(power, 4000)));
    this.time = time;

    return scene;
  }
}
