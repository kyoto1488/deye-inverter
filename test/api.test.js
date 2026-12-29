import assert from 'node:assert/strict';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import { sleep } from './environment.js';
import { ACCOUNT, simulateCloud } from './simulatedCloud.js';

const { default: DeyeAPI } = await import('../dist/deye/api.js');

const ALERT = { deviceSn: '2600000001', alertName: 'AC_NoUtillity_Fault F35', level: 2, status: 1 };

async function start(t, changes = {}, { account, serialNumber } = {}) {
  const cloud = Object.assign(await simulateCloud(t), changes);
  const log = { debug: [], info: [], warn: [], error: [] };
  const logger = Object.fromEntries(Object.entries(log).map(([level, lines]) => [level, (...text) => lines.push(text.join(' '))]));
  const device = new DeyeAPI(logger, { ...ACCOUNT, ...account }, serialNumber);

  t.after(() => device.stop());

  return { device, cloud, log, stopped: device.start() };
}

const getPaths = ({ requests }) => requests.map(({ path }) => path.replace('/v1.0', ''));

test('reads the inverter, and does nothing else', async (t) => {
  const { device, cloud, log } = await start(t);

  await once(device, 'change');
  await once(device, 'change');

  assert.deepEqual(device.getInfo(), { serialNumber: '2600000001', ratedPower: 6000, firmware: '4389-1516' });
  assert.equal(device.getState().battery.level, 80);
  assert.deepEqual(device.getState().problems, []);
  assert.deepEqual(log.info, ['Reading the inverter 2600000001 from Deye Cloud']);
  assert.deepEqual(log.warn, []);
  assert.deepEqual(getPaths(cloud), ['/account/token', '/station/listWithDevice', '/device/latest', '/device/latest']);
});

test('does not reveal the password and the secret', async (t) => {
  const { device, cloud, log } = await start(t);

  await once(device, 'change');

  assert.deepEqual(Object.keys(cloud.requests[0].body), ['appSecret', 'email', 'password']);
  assert.match(cloud.requests[0].body.password, /^[\da-f]{64}$/);

  for (const secret of [ACCOUNT.password, ACCOUNT.appSecret, cloud.requests[0].body.password, 'token-']) {
    assert.ok(!JSON.stringify(log).includes(secret));
  }
});

test('signs in with a user name as well', async (t) => {
  const { device, cloud } = await start(t, {}, { account: { login: 'someone' } });

  await once(device, 'change');
  assert.equal(cloud.requests[0].body.username, 'someone');
});

test('tells once what is wrong with the account, and asks less often', async (t) => {
  const { device, cloud, log } = await start(t, {}, { account: { password: 'wrong' } });

  await sleep(1_500);

  assert.equal(device.getState(), undefined);
  assert.deepEqual(log.warn, ['The inverter cannot be read (the cloud answers "auth invalid password", code 2101025). Still trying...']);
  // After 0, 100, 300, 700 and 1200 milliseconds
  assert.ok(cloud.requests.length >= 4 && cloud.requests.length <= 5, `${cloud.requests.length} requests`);
});

test('uses the inverter which has been chosen', async (t) => {
  const devices = ['2600000001', '2600000002'].map((deviceSn) => ({ deviceSn, deviceType: 'INVERTER' }));
  const { device } = await start(t, { devices }, { serialNumber: '2600000002' });

  await once(device, 'change');
  assert.equal(device.getInfo().serialNumber, '2600000002');
});

test('tells which inverters there are if the chosen one is not among them', async (t) => {
  const { log } = await start(t, {}, { serialNumber: '1234567890' });

  await sleep(200);
  assert.match(log.warn.join(), /does not contain the inverter, these are its inverters: 2600000001\)/);
});

test('shows open alerts of the inverter only', async (t) => {
  const old = Array.from({ length: 250 }, () => ({ ...ALERT, status: 0 }));
  const { device, cloud, log } = await start(t, { deviceState: 2, alerts: [...old, { ...ALERT, deviceSn: '1234567890' }, ALERT] });

  await once(device, 'change');
  assert.deepEqual(device.getState().problems, [{ name: 'AC_NoUtillity_Fault F35', failure: true }]);
  assert.deepEqual(log.warn, ['The inverter reports: AC_NoUtillity_Fault F35']);

  cloud.deviceState = 1;
  await once(device, 'change');
  assert.deepEqual(device.getState().problems, []);
  assert.equal(log.info.at(-1), 'The inverter does not report any problem anymore');
});

test('shows everything else if the alerts cannot be read', async (t) => {
  const { device, log } = await start(t, { deviceState: 2, broken: { '/v1.0/station/alertList': 500 } });

  await once(device, 'change');
  assert.equal(device.getState().problems, undefined);
  assert.equal(device.getState().battery.level, 80);
  assert.deepEqual(log.warn, []);
});

test('signs in again when the token is not valid anymore', async (t) => {
  const { device, cloud, log } = await start(t);

  await once(device, 'change');
  cloud.validToken = 2;
  cloud.values.SOC = '79 %';
  await once(device, 'change');

  assert.equal(device.getState().battery.level, 79);
  assert.equal(getPaths(cloud).filter((path) => path === '/account/token').length, 2);
  assert.deepEqual(log.warn, []);
});

test('keeps the last state for a while when the cloud fails, but not forever', async (t) => {
  const { device, cloud, log } = await start(t);

  await once(device, 'change');
  cloud.broken = { '/v1.0/device/latest': 429 };
  await sleep(400);
  assert.equal(device.getState().battery.level, 80);
  assert.deepEqual(log.warn, []);

  const { now } = Date;
  const clock = t.mock.method(Date, 'now', () => now() + 21 * 60_000);
  await once(device, 'change');
  assert.equal(device.getState(), undefined);
  assert.deepEqual(log.warn, ['The inverter cannot be read (the cloud answers with the HTTP status 429). Still trying...']);

  clock.mock.restore();
  cloud.broken = {};
  await once(device, 'change');
  assert.equal(device.getState().battery.level, 80);
});

test('does not show outdated data', async (t) => {
  const { device, cloud, log } = await start(t);

  await once(device, 'change');
  cloud.age = 21 * 60;
  const { now } = Date;
  t.mock.method(Date, 'now', () => now() + 21 * 60_000);
  await once(device, 'change');

  assert.equal(device.getState(), undefined);
  assert.match(log.warn.join(), /the inverter has not sent anything to the cloud since /);
});

test('tells that the cloud cannot be reached', async (t) => {
  const { cloud, log } = await start(t);

  // Before the first request has been answered
  cloud.stop();
  await sleep(200);
  assert.match(log.warn.join(), /^The inverter cannot be read \(the cloud cannot be reached: ECONN(REFUSED|RESET)\)\. Still trying\.\.\.$/);
});

test('stops at once, even if it is still waiting for an answer', async (t) => {
  const { device, cloud, log, stopped } = await start(t, { broken: { '/v1.0/account/token': 0 } });

  while (cloud.requests.length === 0) {
    await sleep(10);
  }

  const startedAt = performance.now();
  device.stop();
  await stopped;

  assert.ok(performance.now() - startedAt < 1_000);
  assert.deepEqual(log.warn, []);
});
