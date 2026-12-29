import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { URL } from 'node:url';

export const ACCOUNT = { region: 'eu', appId: '202412010000001', appSecret: 'top-secret', login: 'someone@example.com', password: 'Pa$$word' };

/** An inverter at noon: the sun supplies the house, charges the battery, and the rest is sold. */
export const SINGLE_PHASE = {
  RatedPower: '6000.00 W', MAIN: '4389-1516', SOC: '80 %', 'Temperature- Battery': '23.50 ℃', 'AC Temperature': '41.00 ℃',
  // This one is always zero, only three-phase inverters use it
  TotalSolarPower: '0.00 W', TotalDCInputPower: '2100 W',
  TotalConsumptionPower: '850 W', TotalGridPower: '-150 W', BatteryPower: '-950 W',
  PVCumulativePowerGenerationActive: '9000.10 kWh', CumulativeConsumption: '14.0002 MWh',
  CumulativeEnergyPurchased: '7000.00 kWh', CumulativeGridFeedIn: '25.00 kWh',
  TotalChargeEnergy: '1234.50 kWh', TotalDischargeEnergy: '1100.00 kWh',
  GridRelayStatus: 'Pull-in', GridFrequency: '50.01 Hz', GridVoltageL1L2: '230.10 V',
};

export function toDataList(values) {
  return Object.entries(values).map(([key, text]) => {
    const [value, unit = ''] = text.split(' ');

    return { key, value, unit };
  });
}

/**
 * Deye Cloud with one account. Everything in the returned object can be changed while it is running.
 */
export async function simulateCloud(t, port = 0) {
  const cloud = {
    requests: [],
    values: { ...SINGLE_PHASE },
    deviceState: 1,
    /** How old the data is, in seconds. */
    age: 60,
    alerts: [],
    devices: [{ deviceSn: '1234567890', deviceType: 'COLLECTOR' }, { deviceSn: '2600000001', deviceType: 'INVERTER' }],
    validToken: 1,
    /** Paths which are answered with an HTTP status or not at all (0). */
    broken: {},
  };

  const now = () => Math.floor(Date.now() / 1000);
  const success = (content) => ({ code: '1000000', msg: 'success', success: true, requestId: 'x', ...content });
  const failure = (code, msg) => ({ code, msg, success: false, requestId: 'x' });

  const methods = {
    '/v1.0/account/token': (query, { appSecret, email, username, password }) => {
      if (query.get('appId') !== ACCOUNT.appId || appSecret !== ACCOUNT.appSecret) {
        return failure('2101021', 'auth invalid appId');
      }

      const correct = [email, username].includes(ACCOUNT.login) || username === 'someone';

      return correct && password === createHash('sha256').update(ACCOUNT.password).digest('hex')
        ? success({ accessToken: `Bearer token-${cloud.validToken}`, tokenType: 'bearer', expiresIn: '5183999' })
        : failure('2101025', 'auth invalid password');
    },
    '/v1.0/station/listWithDevice': () => success({ stationTotal: 1, stationList: [{ id: 42, name: 'Home', deviceListItems: cloud.devices }] }),
    '/v1.0/device/latest': (query, { deviceList: [deviceSn] }) => success({
      deviceDataList: [{
        deviceSn, deviceType: 'INVERTER', deviceState: cloud.deviceState, collectionTime: now() - cloud.age, dataList: toDataList(cloud.values),
      }],
    }),
    '/v1.0/station/alertList': (query, { stationId, startTimestamp, endTimestamp, page, size }) => {
      if (stationId !== 42 || endTimestamp - startTimestamp > 180 * 86400 || size > 200) {
        return failure('2101006', 'invalid parameter');
      }

      return success({ total: cloud.alerts.length, stationAlertItems: cloud.alerts.slice((page - 1) * size, page * size) });
    },
  };

  const server = http.createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://localhost');
    const body = JSON.parse(Buffer.concat(await request.toArray()).toString() || '{}');
    cloud.requests.push({ method: request.method, path: pathname, body });

    if (pathname in cloud.broken) {
      if (cloud.broken[pathname]) {
        response.writeHead(cloud.broken[pathname]).end();
      }

      return;
    }

    const authorized = pathname.endsWith('/token') || request.headers.authorization === `Bearer token-${cloud.validToken}`;
    const answer = authorized ? methods[pathname](searchParams, body) : failure('2101019', 'auth invalid token');
    response.setHeader('Content-Type', 'application/json').end(JSON.stringify(answer));
  });

  await once(server.listen(port, '127.0.0.1'), 'listening');

  const { fetch } = globalThis;
  const address = `http://127.0.0.1:${server.address().port}`;
  globalThis.fetch = (url, options) => fetch(url.replace('https://eu1-developer.deyecloud.com', address), options);

  cloud.stop = () => {
    server.close();
    server.closeAllConnections();
  };

  t?.after(() => {
    globalThis.fetch = fetch;
    cloud.stop();
  });

  return cloud;
}
