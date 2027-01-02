import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, Path2D, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';

import { UNKNOWN, type Scene, type TextChange } from './animation.js';

/** Everything is drawn for this size and then scaled to the one which HomeKit wants. */
const WIDTH = 1280;
const HEIGHT = 720;

const FONT = 'Manrope';

/** The battery is a ring. Apple Home cuts a little off at the top and at the bottom, so nothing may be too close to them. */
const CENTER_X = WIDTH / 2;
const CENTER_Y = 348;
const RING_RADIUS = 178;
const RING_WIDTH = 34;

/** The grid is to the left of the battery and the house is to the right. */
const GRID_X = 190;
const HOUSE_X = WIDTH - GRID_X;
const NODE_RADIUS = 74;

/** The way from the grid to the house leads around the battery. */
const BYPASS_RADIUS = RING_RADIUS + 44;
const WAY_START = GRID_X + NODE_RADIUS + 2;
const WAY_END = HOUSE_X - NODE_RADIUS - 2;
const BATTERY_START = CENTER_X - RING_RADIUS - 24;
const BATTERY_END = CENTER_X + RING_RADIUS + 24;

const BYPASS = new Path2D(`M${WAY_START} ${CENTER_Y} H${CENTER_X - BYPASS_RADIUS}
  A${BYPASS_RADIUS} ${BYPASS_RADIUS} 0 0 1 ${CENTER_X + BYPASS_RADIUS} ${CENTER_Y} H${WAY_END}`);
const CHARGING = new Path2D(`M${WAY_START} ${CENTER_Y} H${BATTERY_START}`);
const DISCHARGING = new Path2D(`M${BATTERY_END} ${CENTER_Y} H${WAY_END}`);

/** How much longer the way around the battery is than the one through it. */
const DETOUR = (Math.PI - 2) * BYPASS_RADIUS;

const DOT_DISTANCE = 84;

/** Each dot has a tail. */
const DOT_LAYERS = [
  { behind: 22, width: 8, alpha: 0.3 },
  { behind: 12, width: 11, alpha: 0.55 },
  { behind: 0, width: 15, alpha: 1 },
];

/** They are 48 x 48 pixels. */
const ICON_SIZE = 48;
const GRID_ICON = new Path2D('M14 44 24 4 34 44M8 20V15H40V20M5 30V25H43V30M18.5 26 32 37M29.5 26 16 37');
const HOUSE_ICON = new Path2D('M5 24 24 7 43 24M11 20V41H37V20M20 41V29H28V41');

/** Lightness, chroma and hue of OKLCH, because mixtures of such colors stay clean. */
type Color = readonly [lightness: number, chroma: number, hue: number];

/** The color tells at first sight whether there is electricity, whether there is none, or whether the battery is almost empty too. */
type Tones = readonly [mains: Color, outage: Color, low: Color];

const MAIN: Tones = [[0.8, 0.196, 152], [0.813, 0.165, 75], [0.686, 0.204, 30]];
const DIM: Tones = [[0.48, 0.085, 158], [0.49, 0.075, 82], [0.42, 0.075, 27]];
const BRIGHT: Tones = [[0.93, 0.113, 156], [0.914, 0.111, 90], [0.835, 0.091, 30]];
const RING_START: Tones = [[0.634, 0.165, 151], [0.707, 0.172, 57], [0.556, 0.201, 30]];
const RING_END: Tones = [[0.91, 0.152, 155], [0.9, 0.136, 92], [0.786, 0.126, 33]];

const BACKGROUND = '#0e1113';
const SURFACE = '#1a1f23';
const LINE = '#2b3237';
const WHITE = '#ffffff';
const GRAY = '#a9b3ba';

interface TextStyle {
  size: number;
  weight: number;
  color: string;
}

const TITLE: TextStyle = { size: 54, weight: 800, color: WHITE };
const SUBTITLE: TextStyle = { size: 54, weight: 600, color: GRAY };
const LABEL: TextStyle = { size: 36, weight: 600, color: GRAY };
const POWER: TextStyle = { size: 64, weight: 800, color: WHITE };
const UNIT: TextStyle = { size: 40, weight: 600, color: '#d5d9dc' };
const TEMPERATURE: TextStyle = { size: 46, weight: 800, color: WHITE };

/** The largest size of the charge, and how much room there is in the ring. */
const LEVEL: TextStyle = { size: 172, weight: 800, color: WHITE };
const LEVEL_WIDTH = 288;
const PERCENT: TextStyle = { size: 78, weight: 700, color: '#d5d9dc' };

/** What is below the charge in the ring. */
const BATTERY: Omit<TextStyle, 'color'> = { size: 36, weight: 700 };
const TIME: Omit<TextStyle, 'color'> = { size: 62, weight: 800 };
const TIME_UNIT: Omit<TextStyle, 'color'> = { size: 44, weight: 700 };

/** How far a text moves while it disappears or appears. It must not reach the line above or below. */
const TEXT_SHIFT = 8;

/** The part of a change in which there is no text at all, so that its neighbors can make room for the new one. */
const TEXT_GAP = 0.2;

if (!GlobalFonts.registerFromPath(fileURLToPath(new URL('../../assets/Manrope.ttf', import.meta.url)), FONT)) {
  throw new Error('the font of the picture is missing');
}

type Align = 'left' | 'center' | 'right';
type Part = TextStyle & { text: string | TextChange };

/**
 * @returns The position is negative while the old text disappears, and positive while the new one appears.
 */
function getChange(text: string | TextChange): { from: string; to: string; position: number } {
  const { from, to, progress } = typeof text === 'string' ? { from: text, to: text, progress: 1 } : text;

  return { from, to, position: from === to ? 1 : 2 * progress - 1 };
}

function formatNumber(value: number, unit = ''): string {
  return Number.isNaN(value) ? UNKNOWN : String(Math.round(value)).replace('-', '−') + unit;
}

/**
 * Draws the electricity of the house: where it comes from, where it goes and how much of it is in the battery.
 */
export class Picture {
  private readonly canvas: Canvas;
  private readonly ctx: SKRSContext2D;

  /** Drawing it takes longer than everything else together, but it rarely changes. */
  private readonly background: Canvas;
  private glowColor = '';

  /**
   * The picture keeps its proportions. An Apple Watch wants 4:3, there the background fills the rest.
   */
  public constructor(width: number, height: number) {
    const scale = Math.min(width / WIDTH, height / HEIGHT);

    this.canvas = createCanvas(width, height);
    this.background = createCanvas(width, height);
    this.ctx = this.canvas.getContext('2d');
    this.ctx.setTransform(scale, 0, 0, scale, (width - WIDTH * scale) / 2, (height - HEIGHT * scale) / 2);
  }

  public draw(scene: Scene): this {
    this.drawBackground(scene);
    this.drawWays(scene);
    this.drawBattery(scene);
    this.drawNodes(scene);
    this.drawTexts(scene);

    return this;
  }

  /**
   * As raw RGBA pixels. It is a copy, so the next picture can already be drawn.
   */
  public toPixels(): Buffer {
    return this.canvas.data();
  }

  public async toJpeg(): Promise<Buffer> {
    return this.canvas.encode('jpeg', { quality: 92 });
  }

  private drawBackground(scene: Scene): void {
    const { ctx, background } = this;
    const glowColor = this.mix(scene, MAIN, 0.2 + 0.06 * scene.shares.charging);

    if (glowColor !== this.glowColor) {
      const backgroundCtx = background.getContext('2d');

      backgroundCtx.fillStyle = BACKGROUND;
      backgroundCtx.fillRect(0, 0, background.width, background.height);
      backgroundCtx.setTransform(ctx.getTransform());
      this.drawGlow(CENTER_X, CENTER_Y, 620, glowColor, this.mix(scene, MAIN, 0), backgroundCtx);
      backgroundCtx.resetTransform();
      this.glowColor = glowColor;
    }

    ctx.save();
    ctx.resetTransform();
    ctx.drawImage(background, 0, 0);
    ctx.restore();
  }

  private drawWays(scene: Scene): void {
    const { ctx } = this;
    const { gridFlow, charging, batteryFlow } = scene.shares;

    // Where two ways have a common part, their dots are at the same places
    const ways = [
      { path: BYPASS, flow: gridFlow, distance: scene.distance },
      { path: CHARGING, flow: charging, distance: scene.distance },
      { path: DISCHARGING, flow: batteryFlow, distance: scene.distance - DETOUR - (BATTERY_END - WAY_START) },
    ];

    ctx.save();
    ctx.lineCap = 'round';

    for (const { path } of ways) {
      this.stroke(path, 7, LINE);
    }

    for (const { path, flow } of ways) {
      this.stroke(path, 7, this.mix(scene, DIM), flow);
    }

    for (const { behind, width, alpha } of DOT_LAYERS) {
      ctx.setLineDash([0.1, DOT_DISTANCE - 0.1]);

      for (const { path, flow, distance } of ways) {
        ctx.lineDashOffset = (behind - distance) % DOT_DISTANCE;
        this.stroke(path, width, this.mix(scene, behind ? MAIN : BRIGHT), flow * alpha);
      }
    }

    ctx.restore();
  }

  private drawBattery(scene: Scene): void {
    const { ctx } = this;
    const { level, shares } = scene;
    const top = -Math.PI / 2;
    const angle = 2 * Math.PI * Math.max(level / 100, 0.004);

    ctx.save();
    ctx.lineCap = 'round';
    this.fillCircle(CENTER_X, CENTER_Y, RING_RADIUS + RING_WIDTH / 2, '#14181b');
    this.strokeArc(0, 2 * Math.PI, '#262d32');

    if (!Number.isNaN(level)) {
      // The gradient starts a little earlier because the end of the line is round
      const margin = Math.min(0.12, 2 * Math.PI - angle);
      const gradient = ctx.createConicGradient(top - margin, CENTER_X, CENTER_Y);
      gradient.addColorStop(0, this.mix(scene, RING_START));
      gradient.addColorStop(Math.min((angle + margin) / (2 * Math.PI), 1), this.mix(scene, RING_END));
      this.strokeArc(top, top + angle, gradient);

      if (shares.charging > 0) {
        this.drawSparks(scene, top, angle);
      }

      const [x, y] = this.getRingPoint(top + angle);
      this.fillCircle(x, y, RING_WIDTH / 2, this.mix(scene, RING_END));
      this.drawGlow(x, y, 46, `rgba(255, 255, 255, ${0.5 + 0.2 * Math.sin(scene.time * 3)})`, 'rgba(255, 255, 255, 0)');
    }

    ctx.restore();
  }

  /**
   * Light runs along the ring to the end of the charge.
   */
  private drawSparks({ time, shares }: Scene, start: number, angle: number): void {
    for (const delay of [0, 0.55]) {
      const position = (time * 0.55 + delay) % 1.15;

      for (let i = 0; i < 14; i++) {
        const [x, y] = this.getRingPoint(start + angle * Math.min(Math.max(position - i * 0.011, 0), 1));
        this.fillCircle(x, y, 15 - i * 0.6, `rgba(255, 255, 255, ${shares.charging * (1 - i / 14) * 0.3})`);
      }
    }
  }

  private drawNodes(scene: Scene): void {
    const { ctx } = this;
    const { known, mains } = scene.shares;

    for (const [x, icon, isActive] of [[GRID_X, GRID_ICON, known * mains], [HOUSE_X, HOUSE_ICON, known]] as const) {
      const scale = 82 / ICON_SIZE;

      this.fillCircle(x, CENTER_Y, NODE_RADIUS, SURFACE);

      const circle = new Path2D();
      circle.arc(x, CENTER_Y, NODE_RADIUS, 0, 2 * Math.PI);
      this.stroke(circle, 5, '#333b41');
      this.stroke(circle, 5, this.mix(scene, MAIN), isActive);

      ctx.save();
      ctx.translate(x - 41, CENTER_Y - 41);
      ctx.scale(scale, scale);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      this.stroke(icon, 3.6, '#69737b');
      this.stroke(icon, 3.6, WHITE, isActive);
      ctx.restore();
    }

    if (mains < 1) {
      const cross = new Path2D(`M${GRID_X - 44} ${CENTER_Y - 46} L${GRID_X + 44} ${CENTER_Y + 46}`);

      ctx.save();
      ctx.lineCap = 'round';
      this.stroke(cross, 18, SURFACE, 1 - mains);
      this.stroke(cross, 7, this.mix(scene, MAIN), 1 - mains);
      ctx.restore();
    }
  }

  /**
   * Apple Home writes the age of the picture into the corner at the bottom left, so nothing else may be there.
   */
  private drawTexts(scene: Scene): void {
    const { numbers, texts } = scene;

    const pulse = 11 + 3 * Math.sin(scene.time * 3);
    this.drawGlow(78, 84, pulse * 2.6, this.mix(scene, MAIN, 0.5), this.mix(scene, MAIN, 0));
    this.fillCircle(78, 84, 12, this.mix(scene, MAIN));
    this.write(108, 102, 'left', { ...TITLE, text: texts.mains }, { ...SUBTITLE, text: texts.outage });

    this.write(
      WIDTH - 64, 102, 'right',
      { ...LABEL, text: 'Батарея ' }, { ...TEMPERATURE, text: formatNumber(numbers.batteryTemperature, '°') },
      { ...LABEL, text: '   Инвертор ' }, { ...TEMPERATURE, text: formatNumber(numbers.inverterTemperature, '°') },
    );

    this.writePower(GRID_X, 466, 'Из сети', numbers.grid);
    this.writePower(HOUSE_X, 466, 'Дом', numbers.house);
    this.writePower(CENTER_X, 594, texts.batteryFlow, Math.abs(numbers.battery));

    this.writeBattery(scene);
  }

  private writePower(x: number, y: number, label: string | TextChange, power: number): void {
    this.write(x, y, 'center', { ...LABEL, text: label });
    this.write(x, y + 65, 'center', { ...POWER, text: formatNumber(power) }, { ...UNIT, text: Number.isNaN(power) ? '' : ' Вт' });
  }

  /**
   * Below the charge is either what the battery does or how long that still takes. The second one needs two lines, so the
   * charge makes room for it, and comes back when they have disappeared.
   */
  private writeBattery(scene: Scene): void {
    const { texts, remainingTime } = scene;
    const { from, to, progress } = texts.remaining;
    const room = 1 - (Number(from === '') * (1 - progress) + Number(to === '') * progress) ** 2;
    const color = this.mix(scene, BRIGHT);

    this.writeLevel(scene, CENTER_Y + 42 - 47 * room, 1 - 0.22 * room);
    this.write(CENTER_X, CENTER_Y + 96, 'center', { ...BATTERY, color, text: texts.battery });
    this.write(CENTER_X, CENTER_Y + 41, 'center', { ...LABEL, text: texts.remaining });
    this.write(CENTER_X, CENTER_Y + 101, 'center', ...remainingTime.map((text, index) => ({ ...index % 2 ? TIME_UNIT : TIME, color, text })));
  }

  /**
   * The charge becomes smaller if it does not fit into the ring.
   */
  private writeLevel({ digits, level }: Scene, y: number, size: number): void {
    const { ctx } = this;
    const parts: Part[] = digits.map((text) => ({ ...LEVEL, text }));

    if (!Number.isNaN(level)) {
      parts.push({ ...PERCENT, text: '%' });
    }

    const width = parts.reduce((sum, part) => sum + this.measure(part), 0);
    const scale = Math.min(LEVEL_WIDTH / width, 1) * size;

    ctx.save();
    ctx.translate(CENTER_X, y);
    ctx.scale(scale, scale);
    this.write(0, 0, 'center', ...parts);
    ctx.restore();
  }

  /**
   * Writes several parts next to each other. An old text disappears completely before the new one appears, and the place for it
   * is already there, so a text never covers another one.
   */
  private write(x: number, y: number, align: Align, ...parts: Part[]): void {
    const { ctx } = this;
    const widths = parts.map((part) => this.measure(part));
    let left = x - widths.reduce((sum, width) => sum + width, 0) * { left: 0, center: 0.5, right: 1 }[align];

    ctx.save();
    ctx.textAlign = 'center';

    parts.forEach(({ text, size, weight, color }, index) => {
      const { from, to, position } = getChange(text);
      const visibility = Math.max(Math.abs(position) - TEXT_GAP, 0) / (1 - TEXT_GAP);

      ctx.font = `${weight} ${size}px ${FONT}`;
      ctx.fillStyle = color;
      ctx.globalAlpha = visibility;
      ctx.fillText(position < 0 ? from : to, left + widths[index] / 2, y + Math.sign(position) * (1 - visibility) * TEXT_SHIFT);
      left += widths[index];
    });

    ctx.restore();
  }

  private measure({ text, size, weight }: Part): number {
    const { from, to, position } = getChange(text);
    const progress = Math.min(Math.max((position / TEXT_GAP + 1) / 2, 0), 1);
    this.ctx.font = `${weight} ${size}px ${FONT}`;

    return this.ctx.measureText(from).width * (1 - progress) + this.ctx.measureText(to).width * progress;
  }

  private stroke(path: Path2D, width: number, color: string, alpha = 1): void {
    if (alpha > 0) {
      this.ctx.globalAlpha = alpha;
      this.ctx.lineWidth = width;
      this.ctx.strokeStyle = color;
      this.ctx.stroke(path);
      this.ctx.globalAlpha = 1;
    }
  }

  private strokeArc(start: number, end: number, color: SKRSContext2D['strokeStyle']): void {
    this.ctx.beginPath();
    this.ctx.arc(CENTER_X, CENTER_Y, RING_RADIUS, start, end);
    this.ctx.lineWidth = RING_WIDTH;
    this.ctx.strokeStyle = color;
    this.ctx.stroke();
  }

  private fillCircle(x: number, y: number, radius: number, color: string): void {
    this.ctx.beginPath();
    this.ctx.arc(x, y, radius, 0, 2 * Math.PI);
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }

  private drawGlow(x: number, y: number, radius: number, color: string, transparent: string, ctx = this.ctx): void {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, transparent);

    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
  }

  private getRingPoint(angle: number): [x: number, y: number] {
    return [CENTER_X + RING_RADIUS * Math.cos(angle), CENTER_Y + RING_RADIUS * Math.sin(angle)];
  }

  /**
   * Everything is gray as long as the inverter cannot be read.
   */
  private mix({ shares: { known, mains, low } }: Scene, tones: Tones, alpha = 1): string {
    const weights = [mains, (1 - mains) * (1 - low), (1 - mains) * low];
    const [lightness, chroma, hue] = [0, 1, 2].map((i) => tones.reduce((sum, color, j) => sum + color[i] * weights[j], 0));

    return `oklch(${lightness} ${chroma * known} ${hue} / ${alpha})`;
  }
}
