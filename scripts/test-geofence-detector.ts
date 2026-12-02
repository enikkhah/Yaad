import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculateHaversineDistance,
  evaluateAllActiveGeofenceScenarios,
  getAdaptivePollingInterval,
  movingEvidence,
  resetGeofenceProximityState,
  shouldAcceptLocationUpdate,
} from '../src/utils/geofenceManager';
import { SavedLocation } from '../src/types';

// Deterministic PRNG + Box-Muller Gaussian for reproducible 15-minute correlated noise tests
function createRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function createGaussian(rng: () => number) {
  return (sigma: number) => {
    const u1 = Math.max(1e-9, rng());
    const u2 = rng();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return z * sigma;
  };
}

// Offset target coordinates north by `meters` along the meridian
const TARGET_LAT = 35.6892;
const TARGET_LON = 51.3890;
function pointAtDistanceNorth(meters: number): { latitude: number; longitude: number } {
  const latDelta = (meters / 6371e3) * (180 / Math.PI);
  return { latitude: TARGET_LAT + latDelta, longitude: TARGET_LON };
}

function makeExitLocation(id: string, radius: number): SavedLocation {
  return {
    id,
    title: `Test Exit ${id}`,
    latitude: TARGET_LAT,
    longitude: TARGET_LON,
    googleMapsUrl: `https://maps.google.com/?q=${TARGET_LAT},${TARGET_LON}`,
    createdAt: 1_700_000_000_000,
    geofence: {
      enabled: true,
      radius,
      triggerOn: 'exit',
      playAudio: false,
    },
  };
}

function makeEnterLocation(id: string, radius: number): SavedLocation {
  return {
    id,
    title: `Test Enter ${id}`,
    latitude: TARGET_LAT,
    longitude: TARGET_LON,
    googleMapsUrl: `https://maps.google.com/?q=${TARGET_LAT},${TARGET_LON}`,
    createdAt: 1_700_000_000_000,
    geofence: {
      enabled: true,
      radius,
      triggerOn: 'enter',
      playAudio: false,
    },
  };
}

// 1. Unit tests for movingEvidence(state, t, acc, disp)
{
  // Fresh Doppler (<= 5s): median >= 1.0 (default) / >= 0.8 (EXIT_CROSS)
  assert.equal(
    movingEvidence({ dopHist: [0.0, 0.0, 0.0], lastDopT: 10_000 }, 14_500, 10, 60, 1.0),
    false,
    'Fresh zero Doppler must block even if disp >= 60m'
  );
  assert.equal(
    movingEvidence({ dopHist: [0.2, 2.5, 0.3], lastDopT: 10_000 }, 12_000, 10, 50, 1.0),
    false,
    'Median of [0.2, 2.5, 0.3] is 0.3 < 1.0'
  );
  assert.equal(
    movingEvidence({ dopHist: [0.2, 1.05, 1.2], lastDopT: 10_000 }, 15_000, 10, 5, 1.0),
    true,
    'Fresh Doppler at exact 5s boundary with median >= 1.0 must pass'
  );
  assert.equal(
    movingEvidence({ dopHist: [0.85, 0.9, 0.7], lastDopT: 10_000 }, 13_000, 10, 5, 0.8),
    true,
    'EXIT_CROSS minDop=0.8 with median 0.85 must pass'
  );
  // Stale Doppler (> 5s): fallback to disp >= max(30, 3*acc)
  assert.equal(
    movingEvidence({ dopHist: [0.0, 0.0, 0.0], lastDopT: 10_000 }, 15_100, 12, 35, 1.0),
    false,
    'Stale Doppler with disp=35 < 3*12=36 must fail'
  );
  assert.equal(
    movingEvidence({ dopHist: [0.0, 0.0, 0.0], lastDopT: 10_000 }, 15_100, 12, 36, 1.0),
    true,
    'Stale Doppler with disp=36 >= max(30, 3*12) must pass'
  );
  // No Doppler at all
  assert.equal(
    movingEvidence({ dopHist: [], lastDopT: Number.NaN }, 20_000, 8, 29, 1.0),
    false,
    'No Doppler with disp=29 < 30 must fail'
  );
  assert.equal(
    movingEvidence({ dopHist: [], lastDopT: Number.NaN }, 20_000, 8, 30, 1.0),
    true,
    'No Doppler with disp=30 >= max(30, 24) must pass'
  );
  console.log('[PASS] movingEvidence unit assertions');
}

// 2. Stationary inside fence (0.8R and R-10), 15 minutes with correlated noise (sigma=3..8m, Doppler=0)
// Must emit ZERO EXIT_START ('exit_moving_out') and ZERO EXIT_CROSS ('exit_border_5hz')
{
  const scenarios = [
    { label: '0.8R (R=200, base=160m, sigma=3..8m)', radius: 200, baseDist: 160, seed: 101 },
    { label: 'R-10 (R=200, base=190m, sigma=3..8m)', radius: 200, baseDist: 190, seed: 202 },
    { label: '0.8R (R=500, base=400m, sigma=3..8m)', radius: 500, baseDist: 400, seed: 303 },
    { label: 'R-10 (R=500, base=490m, sigma=3..8m)', radius: 500, baseDist: 490, seed: 404 },
  ];

  for (const sc of scenarios) {
    resetGeofenceProximityState();
    const loc = makeExitLocation(`stat_${sc.seed}`, sc.radius);
    const rng = createRng(sc.seed);
    const randn = createGaussian(rng);
    const t0 = 1_700_000_000_000;
    const totalSeconds = 15 * 60; // 15 minutes
    const stepSeconds = 2;
    const rho = 0.85; // strong temporal correlation
    let corrNoise = 0;
    let maxObservedDist = 0;

    for (let s = 0; s <= totalSeconds; s += stepSeconds) {
      const sigma = 3 + rng() * 5; // sigma in [3, 8] meters
      const innovSigma = sigma * Math.sqrt(1 - rho * rho);
      corrNoise = rho * corrNoise + randn(innovSigma);
      const noisyDist = Math.max(1, sc.baseDist + corrNoise);
      if (noisyDist > maxObservedDist) maxObservedDist = noisyDist;

      const pt = pointAtDistanceNorth(noisyDist);
      const acc = Math.round(sigma * 2.0); // typical horizontal accuracy <= 16m (<= 55m)
      const nowMs = t0 + s * 1000;
      const alerts = evaluateAllActiveGeofenceScenarios(
        {
          latitude: pt.latitude,
          longitude: pt.longitude,
          accuracy: acc,
          speed: 0, // Doppler = 0
          timestamp: nowMs,
        },
        [],
        [loc],
        'en',
        undefined,
        nowMs
      );
      const exitAlerts = alerts.filter(
        (a) => a.scenarioPhase === 'exit_moving_out' || a.scenarioPhase === 'exit_border_5hz'
      );
      assert.equal(
        exitAlerts.length,
        0,
        `Expected 0 exit alerts in stationary ${sc.label} at t=${s}s (dist=${noisyDist.toFixed(1)}m), got ${exitAlerts.map((a) => a.scenarioPhase).join(',')}`
      );
    }
    console.log(
      `[PASS] Stationary 15m ${sc.label}: 0 EXIT_START/EXIT_CROSS (max noisy dist=${maxObservedDist.toFixed(1)}m)`
    );
  }
}

// 3. Exiting user at 1.4 m/s and 12 m/s must still receive EXIT_START & EXIT_CROSS alerts
{
  const exitSpeedCases = [
    { speedMps: 1.4, radius: 200, startDist: 40, durationS: 160, acc: 10 },
    { speedMps: 12.0, radius: 300, startDist: 50, durationS: 40, acc: 10 },
  ];

  for (const ec of exitSpeedCases) {
    resetGeofenceProximityState();
    const loc = makeExitLocation(`exit_${ec.speedMps}`, ec.radius);
    const t0 = 1_700_100_000_000;
    let sawExitStart = false;
    let sawExitCross = false;

    for (let s = 0; s <= ec.durationS; s += 1) {
      const dist = ec.startDist + s * ec.speedMps;
      const pt = pointAtDistanceNorth(dist);
      const nowMs = t0 + s * 1000;
      const alerts = evaluateAllActiveGeofenceScenarios(
        {
          latitude: pt.latitude,
          longitude: pt.longitude,
          accuracy: ec.acc,
          speed: ec.speedMps,
          timestamp: nowMs,
        },
        [],
        [loc],
        'en',
        undefined,
        nowMs
      );
      for (const a of alerts) {
        if (a.scenarioPhase === 'exit_moving_out') sawExitStart = true;
        if (a.scenarioPhase === 'exit_border_5hz') sawExitCross = true;
      }
    }

    assert.equal(sawExitStart, true, `Exiting at ${ec.speedMps} m/s must trigger EXIT_START (exit_moving_out)`);
    assert.equal(sawExitCross, true, `Exiting at ${ec.speedMps} m/s must trigger EXIT_CROSS (exit_border_5hz)`);
    console.log(`[PASS] Exiting at ${ec.speedMps} m/s triggered both EXIT_START and EXIT_CROSS`);
  }
}

// 3b. EXIT 10% central zone rule: R = 1000m (rc = 100m)
// Silent inside <= 100m (stationary noise + Doppler=0), triggers EXIT_START promptly outside 100m (before 200m)
{
  resetGeofenceProximityState();
  const loc = makeExitLocation('exit_10pct_zone', 1000);
  const t0 = 1_700_150_000_000;

  // Phase A: stationary inside central 10% zone (~90m <= 100m) with correlated noise & Doppler=0
  for (let s = 0; s <= 15; s += 1) {
    const noisy = 90 + (s % 3) * 3; // <= 96m (< 100m)
    const pt = pointAtDistanceNorth(noisy);
    const nowMs = t0 + s * 1000;
    const alerts = evaluateAllActiveGeofenceScenarios(
      {
        latitude: pt.latitude,
        longitude: pt.longitude,
        accuracy: 10,
        speed: 0,
        timestamp: nowMs,
      },
      [],
      [loc],
      'en',
      undefined,
      nowMs
    );
    assert.equal(
      alerts.filter((a) => a.scenarioPhase === 'exit_moving_out' || a.scenarioPhase === 'exit_border_5hz').length,
      0,
      `Must stay silent inside 10% central zone (<=100m) at dist=${noisy}m`
    );
  }

  // Phase B: walk outward at 1.4 m/s starting from 95m; must trigger EXIT_START right outside 100m and before 200m
  let firstExitStartDist = Number.POSITIVE_INFINITY;
  for (let s = 16; s <= 90; s += 1) {
    const dist = 95 + (s - 15) * 1.4;
    const pt = pointAtDistanceNorth(dist);
    const nowMs = t0 + s * 1000;
    const alerts = evaluateAllActiveGeofenceScenarios(
      {
        latitude: pt.latitude,
        longitude: pt.longitude,
        accuracy: 10,
        speed: 1.4,
        timestamp: nowMs,
      },
      [],
      [loc],
      'en',
      undefined,
      nowMs
    );
    if (alerts.some((a) => a.scenarioPhase === 'exit_moving_out')) {
      firstExitStartDist = Math.min(firstExitStartDist, dist);
    }
  }
  assert.ok(
    firstExitStartDist > 100 && firstExitStartDist < 200,
    `Expected EXIT_START promptly outside 10% central zone (100m..200m for R=1000m), got ${firstExitStartDist.toFixed(1)}m`
  );
  console.log(`[PASS] EXIT 10% central zone (R=1000m, rc=100m) triggered promptly at ${firstExitStartDist.toFixed(1)}m`);
}

// 4. ENTER reach threshold R - 2*min(hb, 10)
{
  resetGeofenceProximityState();
  // R=200, acc=10 => hb = round(10*0.75) = 8 => reach = 200 - 16 = 184m
  const enterLoc = makeEnterLocation('enter_reach', 200);
  const t0 = 1_700_200_000_000;

  // Hover just inside R at 192m (> 184m) with low speed (0.2 m/s, so no pre-entry corridor)
  for (let s = 0; s <= 10; s += 1) {
    const pt = pointAtDistanceNorth(192);
    const nowMs = t0 + s * 1000;
    const alerts = evaluateAllActiveGeofenceScenarios(
      {
        latitude: pt.latitude,
        longitude: pt.longitude,
        accuracy: 10,
        speed: 0.2,
        timestamp: nowMs,
      },
      [],
      [enterLoc],
      'en',
      undefined,
      nowMs
    );
    assert.equal(
      alerts.length,
      0,
      `Distance 192m > reach(184m) with 0.2 m/s must NOT trigger enter at t=${s}s`
    );
  }

  // Move clearly inside reach (178m <= 184m)
  let sawEnter = false;
  for (let s = 11; s <= 18; s += 1) {
    const pt = pointAtDistanceNorth(178);
    const nowMs = t0 + s * 1000;
    const alerts = evaluateAllActiveGeofenceScenarios(
      {
        latitude: pt.latitude,
        longitude: pt.longitude,
        accuracy: 10,
        speed: 1.4,
        timestamp: nowMs,
      },
      [],
      [enterLoc],
      'en',
      undefined,
      nowMs
    );
    if (alerts.some((a) => a.scenarioPhase === 'enter_approaching')) {
      sawEnter = true;
    }
  }
  assert.equal(sawEnter, true, 'Distance <= R - 2*min(hb,10) must trigger enter_approaching');
  console.log('[PASS] ENTER reach hysteresis R - 2*min(hb, 10)');
}

// 5. Verify Kotlin YaadGeofenceService implementation markers in scripts/patch-capacitor-notifications.mjs
{
  const patchScriptPath = path.resolve(process.cwd(), 'scripts', 'patch-capacitor-notifications.mjs');
  const patchSrc = fs.readFileSync(patchScriptPath, 'utf8');
  const requiredSnippets = [
    'val dopHist: MutableList<Double> = ArrayList()',
    'var lastDopT: Double = Double.NaN',
    'private fun movingEvidence(',
    'val stationaryClearThresh = if (isDopplerSpeed) 0.85 else 1.5',
    'val leaveMovingOk = movingEvidence(state, sampleSec, acc, dispForLeave, 0.8)',
    'val reachRadius = rMeters - 2.0 * minOf(hb, 10.0)',
    'val movingOk = movingEvidence(state, sampleSec, acc, dispFromAnchor, 1.0)',
    'private const val EXIT_WARN_FRAC = 0.10',
    'val exitWarn = rc',
    'val clearDeepEnter = matchEnter',
  ];
  for (const snippet of requiredSnippets) {
    assert.ok(patchSrc.includes(snippet), `Missing Kotlin snippet in patch-capacitor-notifications.mjs: ${snippet}`);
  }
  // Sanity check distance conversion helper wasn't far off
  const p = pointAtDistanceNorth(200);
  const d = calculateHaversineDistance(TARGET_LAT, TARGET_LON, p.latitude, p.longitude);
  assert.ok(Math.abs(d - 200) <= 1, `Haversine distance sanity check failed: ${d}`);
  console.log('[PASS] YaadGeofenceService Kotlin zoneDetectorStep snippets verified');
}

// 6. High-speed ENTER at R = 5000m, speed ~110 km/h (~30.56 m/s) must trigger promptly near/at boundary (not delayed to ~2.5km!)
{
  // Case A: Doppler present (30.56 m/s), acc=15m
  resetGeofenceProximityState();
  const loc = makeEnterLocation('enter_highway_5km', 5000);
  const t0 = 1_700_300_000_000;
  let firstEnterDist = -1;
  const speedMps = 30.56;
  for (let s = 0; s <= 100; s += 1) {
    const dist = 6200 - s * speedMps;
    const pt = pointAtDistanceNorth(dist);
    const nowMs = t0 + s * 1000;
    const alerts = evaluateAllActiveGeofenceScenarios(
      {
        latitude: pt.latitude,
        longitude: pt.longitude,
        accuracy: 15,
        speed: speedMps,
        timestamp: nowMs,
      },
      [],
      [loc],
      'en',
      undefined,
      nowMs
    );
    if (alerts.some((a) => a.scenarioPhase === 'enter_approaching')) {
      firstEnterDist = dist;
      break;
    }
  }
  assert.ok(
    firstEnterDist >= 4900,
    `High-speed ENTER (R=5000m, 110km/h) must trigger near/before boundary (>=4900m), got ${firstEnterDist.toFixed(1)}m`
  );

  // Case B: speed=null + acc=50m (missing Doppler & medium highway accuracy) must STILL trigger right at border (~4980m), never delayed by legacySmoothed!
  resetGeofenceProximityState();
  const locNoDop = makeEnterLocation('enter_highway_5km_nodop', 5000);
  let firstBorderEnterNoDop = -1;
  for (let s = 0; s <= 120; s += 2) {
    const dist = 5600 - s * speedMps;
    const pt = pointAtDistanceNorth(dist);
    const nowMs = t0 + s * 1000;
    const alerts = evaluateAllActiveGeofenceScenarios(
      {
        latitude: pt.latitude,
        longitude: pt.longitude,
        accuracy: 50,
        speed: null,
        timestamp: nowMs,
      },
      [],
      [locNoDop],
      'en',
      undefined,
      nowMs
    );
    if (alerts.some((a) => a.scenarioPhase === 'enter_approaching')) {
      firstBorderEnterNoDop = dist;
      break;
    }
  }
  assert.ok(
    firstBorderEnterNoDop >= 4800,
    `Highway ENTER without Doppler & acc=50m (R=5000m) must trigger near border (>=4800m), got ${firstBorderEnterNoDop.toFixed(1)}m`
  );

  // Case C: Adaptive polling switches to 1000ms for highway speed (~30.56 m/s) at 3km before boundary (8km from center)
  const pollPt = pointAtDistanceNorth(8000);
  const pollMs = getAdaptivePollingInterval(
    { latitude: pollPt.latitude, longitude: pollPt.longitude, speed: speedMps },
    [],
    [loc]
  );
  assert.equal(pollMs, 1000, `Expected 1000ms polling at 110 km/h (~98s TTC to border), got ${pollMs}ms`);

  // Case D: shouldAcceptLocationUpdate must accept 110 km/h highway updates with accuracy=70m
  const p0 = pointAtDistanceNorth(5200);
  const p1 = pointAtDistanceNorth(5200 - 46); // ~1.5s at 30.56 m/s
  const baseNow = Date.now();
  assert.equal(
    shouldAcceptLocationUpdate({ latitude: p0.latitude, longitude: p0.longitude, accuracy: 20, timestamp: baseNow }),
    true
  );
  assert.equal(
    shouldAcceptLocationUpdate({ latitude: p1.latitude, longitude: p1.longitude, accuracy: 70, timestamp: baseNow + 1500 }),
    true,
    'Highway fix after 1.5s (~46m) with acc=70m must NOT be rejected'
  );

  console.log(
    `[PASS] High-speed R=5000m 110km/h ENTER triggers: withDop=${firstEnterDist.toFixed(1)}m, noDopAcc50=${firstBorderEnterNoDop.toFixed(1)}m, poll=${pollMs}ms`
  );
}

