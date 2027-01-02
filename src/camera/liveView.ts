import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { isIPv6 } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import ffmpegPath from 'ffmpeg-for-homebridge';
import type { StartStreamRequest } from 'homebridge';

import type { State } from '../deye/apiTypes.js';
import { Animation } from './animation.js';
import { Picture } from './picture.js';

type Video = StartStreamRequest['video'];

/** How FFmpeg calls what HomeKit chooses. */
const PROFILES = ['baseline', 'main', 'high'];
const LEVELS = ['3.1', '3.2', '4.0'];

/** In seconds. FFmpeg does not hear about lost packets, so a viewer has to wait for the next complete picture after one. */
const KEYFRAME_INTERVAL = 2;

/** In bytes. Larger packets do not fit through every network. */
const MAX_PACKET_SIZE = 1316;

/** The phone, tablet or home hub which shows the video. */
export interface Viewer {
  address: string;
  port: number;
  /** The key and the salt of the encryption. */
  secret: Buffer;
  ssrc: number;
}

function createArguments({ width, height, fps, profile, level, mtu, pt }: Video, { address, port, secret, ssrc }: Viewer): string[] {
  const host = isIPv6(address) ? `[${address}]` : address;
  const packetSize = Math.min(mtu || MAX_PACKET_SIZE, MAX_PACKET_SIZE);

  return [
    '-hide_banner', '-loglevel', 'error',

    // A picture belongs to the moment in which it arrives, so the video never falls behind on a slow computer
    '-use_wallclock_as_timestamps', '1',
    '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${width}x${height}`, '-framerate', `${fps}`, '-i', 'pipe:0',

    // Without this, the colors of a video are not the same as those of a picture
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',

    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', PROFILES[profile], '-level:v', LEVELS[level],
    '-r', `${fps}`, '-g', `${fps * KEYFRAME_INTERVAL}`,

    // A limit of the bit rate would break the picture into blocks whenever everything changes at once, so the quality is always the
    // same instead. The other options save bits: still parts are not sent again and again, and there are fewer separate slices.
    '-crf', '26', '-qcomp', '1', '-threads', '4',

    '-f', 'rtp', '-payload_type', `${pt}`, '-ssrc', `${ssrc}`,
    '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80', '-srtp_out_params', secret.toString('base64'),
    `srtp://${host}:${port}?rtcpport=${port}&pkt_size=${packetSize}`,
  ];
}

/**
 * The moving picture for somebody who has opened the camera.
 */
export class LiveView {
  private readonly ffmpeg: ChildProcess;
  private isRunning = true;
  private lastError = '';

  /**
   * @param onFailure Is called if the video ends without `stop()`.
   */
  public constructor(
    private readonly video: Video,
    viewer: Viewer,
    private readonly getState: () => State | undefined,
    private readonly onFailure: (reason: string) => void,
  ) {
    this.ffmpeg = spawn(ffmpegPath ?? 'ffmpeg', createArguments(video, viewer), { stdio: ['pipe', 'ignore', 'pipe'] });

    this.ffmpeg.stderr?.on('data', (data) => this.lastError = String(data).trim());
    // Writing fails as soon as FFmpeg has ended, which is reported anyway
    this.ffmpeg.stdin?.on('error', () => {});
  }

  /**
   * Rejects if there is no FFmpeg for this computer.
   */
  public async start(): Promise<void> {
    await once(this.ffmpeg, 'spawn');

    this.ffmpeg.on('error', ({ message }) => this.fail(message));
    this.ffmpeg.on('close', () => this.fail(this.lastError || 'FFmpeg has ended'));
    this.play().catch(({ message }) => this.fail(message));
  }

  public stop(): void {
    this.isRunning = false;
    this.ffmpeg.kill('SIGKILL');
  }

  private fail(reason: string): void {
    if (this.isRunning) {
      this.stop();
      this.onFailure(reason);
    }
  }

  private async play(): Promise<void> {
    const { width, height, fps } = this.video;
    const picture = new Picture(width, height);
    const animation = new Animation(this.getState);
    const start = performance.now();
    let nextPicture = start;

    while (this.isRunning) {
      picture.draw(animation.getScene((performance.now() - start) / 1000));
      await this.send(picture.toPixels());

      const now = performance.now();
      nextPicture = Math.max(nextPicture + 1000 / fps, now);
      await sleep(nextPicture - now);
    }
  }

  /**
   * Waits until FFmpeg has taken the picture. So a slow computer leaves out some pictures, instead of collecting old ones.
   */
  private async send(pixels: Buffer): Promise<void> {
    await new Promise((resolve) => this.ffmpeg.stdin!.write(pixels, resolve));
  }
}
