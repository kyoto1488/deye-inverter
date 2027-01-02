import { createHash } from 'node:crypto';

import { startStopwatch, type Logger } from '../../logger.js';

/**
 * The official API of Deye Cloud, see https://developer.deyecloud.com/api. Only methods for reading are used.
 */

export const REGIONS = {
  eu: 'https://eu1-developer.deyecloud.com/v1.0',
  us: 'https://us1-developer.deyecloud.com/v1.0',
  india: 'https://india-developer.deyecloud.com/v1.0',
};

/** How long to wait for an answer, in milliseconds. */
const TIMEOUT = 20_000;

/** How many alerts and stations the cloud lists at once, more is not allowed. */
const ALERTS_PER_PAGE = 200;
const STATIONS_PER_PAGE = 50;

/** In seconds, like all timestamps of the cloud. */
const ALERT_PERIOD = 30 * 24 * 60 * 60;

/** People show their log to others when they need help. The name is the one of the station, which can be an address. */
const PRIVATE_FIELDS = /"(appSecret|email|username|password|accessToken|refreshToken|name|(?:location|owner|contact)\w*)"\s*:\s*("(?:\\.|[^"\\])*"|[^\s,}]+)/g;

export interface Account {
  region: keyof typeof REGIONS;
  appId: string;
  appSecret: string;
  /** The email address or the user name. */
  login: string;
  password: string;
}

export interface Inverter {
  serialNumber: string;
  stationId: number;
}

export interface Measurement {
  key: string;
  value: string;
  unit?: string;
}

export enum DeviceState {
  ONLINE = 1,
  ALERT,
  OFFLINE,
}

export interface DeviceData {
  deviceState: DeviceState;
  collectionTime: number;
  dataList: Measurement[];
}

export interface Alert {
  deviceSn: string;
  /** For example "AC_NoUtillity_Fault F35", which is a power outage. */
  alertName: string;
  alertStartTime?: number;
  /** 1 as long as the alert is open. */
  status: number;
}

interface StationList {
  stationList?: { id: number; deviceListItems?: { deviceSn: string; deviceType: string }[] }[];
}

function hidePrivateFields(message: string): string {
  return message.replace(PRIVATE_FIELDS, '"$1":"***"').replace(/(?<=appId=)[^\s&]+/, '***');
}

export class DeyeCloud {
  /** It is valid for 60 days, unless the password is changed. */
  private token?: string;

  public constructor(
    private readonly logger: Logger,
    private readonly account: Account,
    private readonly lifetime: AbortSignal,
  ) {}

  /**
   * Finds an inverter of the account. The serial number is only needed if there are several.
   */
  public async findInverter(serialNumber?: string): Promise<Inverter> {
    const { stationList } = await this.read<StationList>('/station/listWithDevice', { page: 1, size: STATIONS_PER_PAGE });

    const inverters = (stationList ?? []).flatMap(({ id, deviceListItems }) => (deviceListItems ?? [])
      .filter(({ deviceType }) => deviceType === 'INVERTER')
      .map(({ deviceSn }) => ({ serialNumber: deviceSn, stationId: id })));

    const inverter = inverters.find((candidate) => !serialNumber || candidate.serialNumber === serialNumber);

    if (!inverter) {
      const known = inverters.map((candidate) => candidate.serialNumber).join(', ') || 'none';
      throw new Error(`the account does not contain the inverter, these are its inverters: ${known}`);
    }

    return inverter;
  }

  public async getData({ serialNumber }: Inverter): Promise<DeviceData> {
    const { deviceDataList } = await this.read<{ deviceDataList?: DeviceData[] }>('/device/latest', { deviceList: [serialNumber] });
    const data = deviceDataList?.[0];

    if (!data?.dataList?.length) {
      throw new Error('the cloud has no data of the inverter');
    }

    return data;
  }

  public async getOpenAlerts({ serialNumber, stationId }: Inverter): Promise<Alert[]> {
    const endTimestamp = Math.floor(Date.now() / 1000);
    const period = { startTimestamp: endTimestamp - ALERT_PERIOD, endTimestamp };
    const alerts: Alert[] = [];
    let isLastPage = false;

    for (let page = 1; !isLastPage; page++) {
      const { stationAlertItems = [] } = await this.read<{ stationAlertItems?: Alert[] }>(
        '/station/alertList',
        { stationId, ...period, page, size: ALERTS_PER_PAGE },
      );

      alerts.push(...stationAlertItems);
      isLastPage = stationAlertItems.length < ALERTS_PER_PAGE;
    }

    return alerts.filter(({ deviceSn, status }) => deviceSn === serialNumber && status === 1);
  }

  /**
   * During a power outage, the inverter switches off at this charge. It is one of its settings, in percent.
   */
  public async getShutdownLevel({ serialNumber }: Inverter): Promise<number> {
    const { battShutDownCapacity } = await this.read<{ battShutDownCapacity?: number }>('/config/battery', { deviceSn: serialNumber });

    if (!battShutDownCapacity) {
      throw new Error('the setting is missing');
    }

    return battShutDownCapacity;
  }

  /**
   * Signs in first if necessary. That is also done after every failure, because the token may be the reason for it.
   */
  private async read<T>(path: string, request: object): Promise<T> {
    try {
      this.token ??= await this.signIn();

      return await this.send<T>(path, request, { Authorization: `Bearer ${this.token}` });
    } catch (error) {
      this.token = undefined;
      throw error;
    }
  }

  private async signIn(): Promise<string> {
    const { appId, appSecret, login, password } = this.account;

    const { accessToken } = await this.send<{ accessToken: string }>(`/account/token?appId=${encodeURIComponent(appId)}`, {
      appSecret,
      [login.includes('@') ? 'email' : 'username']: login,
      password: createHash('sha256').update(password).digest('hex'),
    });

    return accessToken.replace(/^bearer /i, '');
  }

  private async send<T>(path: string, request: object, headers = {}): Promise<T> {
    const url = REGIONS[this.account.region] + path;
    const body = JSON.stringify(request);
    const getDuration = startStopwatch();
    this.logger.debug(hidePrivateFields(`Deye Cloud → POST ${url} ${body}`));

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
      signal: AbortSignal.any([this.lifetime, AbortSignal.timeout(TIMEOUT)]),
    }).catch(({ message, cause }) => {
      throw new Error(`the cloud cannot be reached: ${cause?.code ?? cause?.message ?? message}`);
    });

    const text = await response.text();
    this.logger.debug(hidePrivateFields(`Deye Cloud ← HTTP ${response.status} after ${getDuration()}: ${text}`));

    if (!response.ok) {
      throw new Error(`the cloud answers with the HTTP status ${response.status}`);
    }

    const answer = JSON.parse(text) as T & { success: boolean; code: string; msg: string };

    if (!answer.success) {
      throw new Error(`the cloud answers "${answer.msg}", code ${answer.code}`);
    }

    return answer;
  }
}
