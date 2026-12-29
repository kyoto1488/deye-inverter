import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeState, Measurements } from '../dist/deye/measurements.js';
import { SINGLE_PHASE, toDataList } from './simulatedCloud.js';

function decode(values) {
  const measurements = new Measurements(toDataList(values));

  return { state: decodeState(measurements, { collectionTime: 1_796_239_372 }, []), missing: measurements.missing };
}

test('decodes a single-phase inverter', () => {
  const { state, missing } = decode(SINGLE_PHASE);

  assert.deepEqual(missing, []);
  assert.deepEqual(state, {
    measuredAt: 1_796_239_372_000,
    problems: [],
    gridConnected: true,
    battery: { level: 80, temperature: 23.5 },
    temperature: 41,
    power: { solar: 2100, house: 850, grid: -150, battery: -950 },
    energy: { solar: 9_000_100, house: 14_000_200, gridImport: 7_000_000, gridExport: 25_000, batteryCharge: 1_234_500, batteryDischarge: 1_100_000 },
  });
});

test('decodes what a real SUN-6K-SG06LP1-EU-BM2 has reported at night', () => {
  const { state, missing } = decode({
    RatedPower: '6000.00 W', PVCumulativePowerGenerationActive: '0.00 kWh', DCPowerPV1: '0 W', DCPowerPV2: '0 W', TotalDCInputPower: '0.00 W',
    TotalActiveProduction: '0.00 kWh', GridVoltageL1L2: '221.90 V', GridFrequency: '49.93 Hz', TotalGridPower: '398 W',
    CumulativeGridFeedIn: '0.00 kWh', CumulativeEnergyPurchased: '11.40 kWh', TotalConsumptionPower: '349 W', CumulativeConsumption: '7.80 kWh',
    BatteryPower: '-66 W', SOC: '100 %', TotalChargeEnergy: '3.70 kWh', TotalDischargeEnergy: '0.30 kWh', BMSTemperature: '24.00 ℃', BMSSOC: '100 %',
    'Temperature- Battery': '24.00 ℃', 'DC Temperature': '-27.30 ℃', 'AC Temperature': '37.20 ℃', GridRelayStatus: 'Pull-in',
  });

  assert.deepEqual(missing, []);
  assert.equal(state.gridConnected, true);
  assert.deepEqual(state.battery, { level: 100, temperature: 24 });
  assert.equal(state.temperature, 37.2);
  assert.deepEqual(state.power, { solar: 0, house: 349, grid: 398, battery: -66 });
  assert.deepEqual(state.energy, { solar: 0, house: 7800, gridImport: 11_400, gridExport: 0, batteryCharge: 3700, batteryDischarge: 300 });
});

test('decodes what a real three-phase inverter has reported during a power outage', () => {
  // From https://github.com/vsguts/powerbot/pull/25
  const { state, missing } = decode({
    RatedPower: '12000.00 W', TotalSolarPower: '0.00 W', TotalActiveProduction: '0.00 kWh', GridVoltageL1: '0.00 V', GridStatus: 'Static',
    GridFrequency: '0.00 Hz', TotalGridPower: '0 W', TotalEnergyBuy: '101.30 kWh', TotalEnergySell: '0.00 kWh', TotalConsumptionPower: '1871 W',
    TotalConsumption: '95.10 kWh', BatteryPower: '2002 W', SOC: '49 %', TotalChargeEnergy: '20.10 kWh', TotalDischargeEnergy: '17.90 kWh',
    'Temperature- Battery': '11.00 ℃', 'AC Temperature': '30.50 ℃', GridRelayStatus: 'Break',
  });

  assert.deepEqual(missing, []);
  assert.equal(state.gridConnected, false);
  assert.deepEqual(state.battery, { level: 49, temperature: 11 });
  assert.deepEqual(state.power, { solar: 0, house: 1871, grid: 0, battery: 2002 });
  assert.equal(state.energy.gridImport, 101_300);
});

test('notices a power outage by the relay or by the frequency', () => {
  const { GridRelayStatus, GridFrequency, ...others } = SINGLE_PHASE;

  assert.equal(decode({ ...others, GridRelayStatus }).state.gridConnected, true);
  assert.equal(decode({ ...others, GridRelayStatus: 'Break' }).state.gridConnected, false);
  assert.equal(decode({ ...others, GridFrequency }).state.gridConnected, true);
  assert.equal(decode({ ...others, GridFrequency: '0.00 Hz' }).state.gridConnected, false);
  assert.equal(decode(others).state.gridConnected, undefined);
});

test('does not invent values which the cloud does not deliver', () => {
  const { state, missing } = decode({ SOC: '80 %', BatteryPower: '', TotalGridPower: '-- W' });

  assert.equal(state.battery.level, 80);
  assert.deepEqual(state.power, { solar: NaN, house: NaN, grid: NaN, battery: NaN });
  assert.ok(missing.includes('BatteryPower') && missing.includes('TotalGridPower') && !missing.includes('SOC'));
});
