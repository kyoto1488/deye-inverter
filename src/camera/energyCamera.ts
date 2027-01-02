import { createSocket, type Socket } from 'node:dgram';
import { once } from 'node:events';
import { isIP } from 'node:net';
import type {
  API,
  CameraController,
  CameraStreamingDelegate,
  PrepareStreamCallback,
  PrepareStreamRequest,
  SnapshotRequest,
  SnapshotRequestCallback,
  StartStreamRequest,
  StreamingRequest,
  StreamRequestCallback,
} from 'homebridge';

import type { State } from '../deye/apiTypes.js';
import type { Logger } from '../logger.js';
import { Animation, createStill } from './animation.js';
import { LiveView, type Viewer } from './liveView.js';
import { Picture } from './picture.js';

/** Width, height and pictures per second. HomeKit requires all of them, the last one is for the Apple Watch. */
const RESOLUTIONS: [number, number, number][] = [
  [1920, 1080, 30],
  [1280, 960, 30],
  [1280, 720, 30],
  [1024, 768, 30],
  [640, 480, 30],
  [640, 360, 30],
  [480, 360, 30],
  [480, 270, 30],
  [320, 240, 30],
  [320, 180, 30],
  [320, 240, 15],
];

/** HomeKit requires that two can watch at the same time. */
const MAX_VIEWERS = 2;

/** In milliseconds. Viewers confirm every few seconds that they receive the video, but they can disappear without a word. */
const VIEWER_TIMEOUT = 60_000;

interface Session {
  viewer: Viewer;
  /** Receives the confirmations of the viewer. */
  socket: Socket;
  timeout: NodeJS.Timeout;
  liveView?: LiveView;
}

/**
 * HomeKit has nothing for electricity, but it can show the picture of a camera. This one draws its picture itself.
 */
export class EnergyCamera implements CameraStreamingDelegate {
  public readonly controller: CameraController;
  private readonly sessions = new Map<string, Session>();

  public constructor(
    private readonly api: API,
    private readonly logger: Logger,
    private readonly getState: () => State | undefined,
    private readonly timeZone?: string,
  ) {
    const { CameraController, H264Level, H264Profile, SRTPCryptoSuites } = api.hap;

    this.controller = new CameraController({
      cameraStreamCount: MAX_VIEWERS,
      delegate: this,
      streamingOptions: {
        supportedCryptoSuites: [SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
        video: {
          resolutions: RESOLUTIONS,
          codec: {
            profiles: [H264Profile.BASELINE, H264Profile.MAIN, H264Profile.HIGH],
            levels: [H264Level.LEVEL3_1, H264Level.LEVEL3_2, H264Level.LEVEL4_0],
          },
        },
      },
    });

    api.on('shutdown', () => this.sessions.forEach((session, id) => this.endSession(id)));
  }

  /**
   * Apple Home asks for a picture every few seconds as long as it shows the camera among the other accessories.
   */
  public async handleSnapshotRequest({ width, height }: SnapshotRequest, callback: SnapshotRequestCallback): Promise<void> {
    const picture = new Picture(width, height).draw(createStill(this.getState(), this.timeZone));

    callback(undefined, await picture.toJpeg());
  }

  public async prepareStream(request: PrepareStreamRequest, callback: PrepareStreamCallback): Promise<void> {
    const { sessionID, targetAddress, addressVersion, video: { port, srtp_key, srtp_salt } } = request;

    // It becomes a part of the arguments of FFmpeg
    if (!isIP(targetAddress)) {
      throw new Error(`there is no viewer at ${targetAddress}`);
    }

    const ssrc = this.api.hap.CameraController.generateSynchronisationSource();
    const socket = createSocket(addressVersion === 'ipv6' ? 'udp6' : 'udp4');

    socket.bind();
    await once(socket, 'listening');

    const timeout = setTimeout(() => {
      this.logger.debug('The viewer of the camera has disappeared');
      this.controller.forceStopStreamingSession(sessionID);
      this.endSession(sessionID);
    }, VIEWER_TIMEOUT);

    socket.on('message', () => timeout.refresh());
    socket.on('error', ({ message }) => this.logger.debug('The viewer of the camera cannot be heard:', message));

    this.sessions.set(sessionID, {
      viewer: { address: targetAddress, port, secret: Buffer.concat([srtp_key, srtp_salt]), ssrc },
      socket,
      timeout,
    });

    callback(undefined, { video: { port: socket.address().port, ssrc, srtp_key, srtp_salt } });
  }

  public async handleStreamRequest(request: StreamingRequest, callback: StreamRequestCallback): Promise<void> {
    const { StreamRequestTypes } = this.api.hap;

    try {
      if (request.type === StreamRequestTypes.START) {
        await this.startLiveView(request);
      } else if (request.type === StreamRequestTypes.STOP) {
        this.endSession(request.sessionID);
      }

      // HomeKit sometimes asks for another size or bit rate during the video, but also accepts that it stays the same
      callback();
    } catch (error) {
      callback(error as Error);
    }
  }

  private async startLiveView({ sessionID, video }: StartStreamRequest): Promise<void> {
    const session = this.sessions.get(sessionID);

    if (!session) {
      throw new Error('the live view has not been prepared');
    }

    this.logger.debug(`Live view: ${video.width} x ${video.height}, ${video.fps} pictures per second, up to ${video.max_bit_rate} kbit/s`);

    session.liveView = new LiveView(video, session.viewer, new Animation(this.getState, this.timeZone), (reason) => {
      this.logger.error('The live view of the camera has failed:', reason);
      this.controller.forceStopStreamingSession(sessionID);
    });

    try {
      await session.liveView.start();
    } catch (error) {
      this.logger.error(`The live view needs FFmpeg, which cannot be started (${(error as Error).message}). The README tells how to install it.`);
      throw error;
    }
  }

  private endSession(id: string): void {
    const session = this.sessions.get(id);

    if (session) {
      this.sessions.delete(id);
      clearTimeout(session.timeout);
      session.socket.close();
      session.liveView?.stop();
    }
  }
}
