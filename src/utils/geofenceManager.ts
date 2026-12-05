import { Reminder, SavedLocation } from '../types';
import {
  computeFivePercentZoneMeters,
  setSubmarineSonarMuted,
  SonarScenarioMode,
} from './audio';

// Storage key for user preference on background geofence tracking
export const GEOFENCE_TRACKING_ENABLED_KEY = 'yaad_geofence_tracking_enabled_v1';
export const LAST_KNOWN_POSITION_KEY = 'yaad_last_known_user_position_v1';
export const GEOFENCE_PROXIMITY_STATE_KEY = 'yaad_geofence_proximity_state_v2';

export interface UserPosition {
  latitude: number;
  longitude: number;
  accuracy: number;
  speed?: number | null;
  timestamp: number;
}

export type GeofenceScenarioPhase =
  | 'enter_approaching'        // Scenario 'enter': 10% center < d <= R (10/min sonar)
  | 'enter_center_5hz'         // Scenario 'enter': d <= 10% center for 10 seconds (5 Hz sonar)
  | 'enter_center_visual_10s'  // Scenario 'enter': after 10s of 5Hz, visual-only completion
  | 'exit_moving_out'          // Scenario 'exit': 0.85*R <= d <= R moving out (10/min deep sonar)
  | 'exit_border_5hz'          // Scenario 'exit': d > R for 10 seconds (5 Hz deep sonar)
  | 'exit_crossed_visual_10s'; // Scenario 'exit': after 10s of 5Hz, visual-only completion

export interface EvaluatedGeofenceAlertItem {
  id: string;
  targetType: 'location' | 'reminder';
  targetId: string;
  locationTitle: string;
  description?: string;
  triggerType: 'enter' | 'exit' | 'arrived_under_10m';
  triggerOn: 'enter' | 'exit';
  scenarioPhase: GeofenceScenarioPhase;
  sonarMode: SonarScenarioMode;
  sonarIntervalMs: number;
  isVisualOnly: boolean;
  customMessage?: string;
  visualBannerMessage?: string;
  phaseRemainingSeconds?: number;
  entryToastMessage?: string;
  entryToastRemainingSeconds?: number;
  isAudioMuted?: boolean;
  initialDistance: number;
  targetDistance: number;
  radius: number;
  latitude: number;
  longitude: number;
  playAudio: boolean;
}

interface DistanceSample {
  distance: number;
  accuracy: number;
  timestamp: number;
}

interface ItemScenarioRuntimeState {
  samples: DistanceSample[];
  trend: 'inward' | 'outward' | 'stationary';
  lastMoveRefDistance: number;
  lastSignificantMoveMs: number;
  lastInwardMoveMs: number;
  lastOutwardMoveMs: number;
  lastPhaseTransitionMs: number;
  // Directional extrema for strict Enter vs Exit discrimination
  minDistanceReachedInside: number;
  maxDistanceInApproach: number;
  startedOutsideBoundary?: boolean;
  // Scenario 'enter'
  enterAlertActive: boolean;
  enterCycleCompleted: boolean;
  center5HzStartMs: number;
  entryBannerStartMs: number;
  enterApproachStartMs: number;
  // Scenario 'exit' & fuzzy boundary phase lock
  wasInsideForExit: boolean;
  armedForExit: boolean;
  exitCycleCompleted: boolean;
  exitMovingOutStartMs: number;
  // Scenario 'both'
  wasInsideBorder?: boolean;
  bothDirectionLock: 'inward' | 'outward' | null;
  border5HzStartMs: number;
  // Shared visual completion banner timer
  visual10sStartMs: number;
  visualCrossingType: 'enter_center' | 'exit_crossed' | 'both_entered' | 'both_exited' | null;
  // Mute audio for current alert cycle ("قطع صدا")
  audioMutedForCycle: boolean;
  // Permanent cutoff of 6s sonar once 5 Hz 10s stage has finished in this cycle
  sonarFinishedForCycle: boolean;
  // Dismissed / acknowledged for current phase
  acknowledgedUntilExit: boolean;
  // Anti-Ping-Pong & Debounce / Cooldown state
  cooldownUntilMs: number;
  lastTriggerTimestampMs: number;
  consecutiveOutsideSamples: number;
  consecutiveInsideSamples: number;
  // Exit 15%-to-boundary & Speed-Adaptive GPS Anti-Bounce State
  wasInFivePercentZoneForExit: boolean;
  consecutiveExitOutwardSamples: number;
  consecutiveFivePercentInsideSamples: number;
  lastExitAlertEmittedMs: number;
  exitGpsAntiBounceUntilMs: number;
  exitBoundaryOscillationCount: number;
  lastEvaluatedDistanceMeters: number;
  lastEvaluatedSampleTimeMs: number;
  // Speed & ZoneDetector-harmonized EMA/confirmation state
  rawMedianWindow: number[];
  emaDistanceMeters: number;
  emaDistanceTimeMs: number;
  emaMaxMeters: number;
  speedHistory: number[];
  dopHist: number[];
  lastSpeedDistMeters: number;
  lastSpeedTimeMs: number;
  lastSpeedAccMeters: number;
  lastDopT: number;
  stillSinceMs: number;
  isStationaryMode: boolean;
  effectiveSpeedMps: number;
  exitStartFirstMs: number;
  exitCancelConsecutive: number;
  exitCancelFirstMs: number;
  exitBoundaryOutConsecutive: number;
  exitBoundaryOutFirstMs: number;
  lastBoundaryInMs: number;
  // Hybrid 20-second speed-proportional pre-entry & radial closing/outward speed tracking
  preEnterConsecutive: number;
  preEnterFirstMs: number;
  preEnterCancelConsecutive: number;
  preEnterCancelFirstMs: number;
  latchedPreEnterRadiusMeters: number;
  latchedExitWarnDistMeters: number;
  inwardRateHistory: number[];
  outwardRateHistory: number[];
  inwardClosingSpeedMps: number;
  outwardMovingSpeedMps: number;
  lastClosingDistMeters: number;
  lastClosingTimeMs: number;
  lastClosingAccMeters: number;
  lastFixTimestampMs: number;
  lastFixRawDistMeters: number;
}

export const GEOFENCE_PASS_THROUGH_SNOOZE_MS = 5 * 60 * 1000; // 5 minutes snooze ("الان نه (Snooze)") after which the alert process re-emits
export const GEOFENCE_ANTI_PINGPONG_COOLDOWN_MS = 3 * 60 * 1000; // 3 minutes minimum cooldown between same-phase triggers
export const GEOFENCE_IN_APP_VISUAL_MAX_MS = 10 * 1000; // 10 seconds auto-off for in-app full-screen visual alert

const scenarioRuntimeMap = new Map<string, ItemScenarioRuntimeState>();
const minimizedGeofenceMap = new Map<string, boolean>();

export function getGeofenceMinimizedState(itemId?: string): boolean {
  const cleanId = (itemId || '').replace(/^(loc_|rem_)/, '');
  if (typeof window !== 'undefined') {
    try {
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge && typeof bridge.isGeofenceMinimized === 'function') {
        const nativeMin = Boolean(bridge.isGeofenceMinimized(cleanId));
        if (nativeMin) {
          if (cleanId) minimizedGeofenceMap.set(cleanId, true);
          return true;
        }
      }
    } catch {
      // ignore
    }
  }
  if (cleanId) {
    if (minimizedGeofenceMap.has(cleanId)) {
      return Boolean(minimizedGeofenceMap.get(cleanId));
    }
    return Boolean(minimizedGeofenceMap.get('__global__'));
  }
  if (minimizedGeofenceMap.get('__global__')) {
    return true;
  }
  for (const val of minimizedGeofenceMap.values()) {
    if (val) return true;
  }
  return false;
}

export function setGeofenceMinimizedState(
  itemId: string | undefined,
  minimized: boolean,
  notifyNativeBridge: boolean = true
): void {
  const cleanId = (itemId || '').replace(/^(loc_|rem_)/, '');
  if (cleanId) {
    minimizedGeofenceMap.delete('__global__');
    if (minimized) {
      minimizedGeofenceMap.set(cleanId, true);
    } else {
      minimizedGeofenceMap.delete(cleanId);
    }
  } else if (minimized) {
    minimizedGeofenceMap.set('__global__', true);
  } else {
    minimizedGeofenceMap.clear();
  }

  if (notifyNativeBridge && typeof window !== 'undefined') {
    try {
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge && typeof bridge.setGeofenceMinimized === 'function') {
        bridge.setGeofenceMinimized(itemId || '', minimized);
      }
    } catch {
      // ignore
    }
  }
}

export function dismissActiveGeofenceStatusBarNotification(): void {
  if (typeof window === 'undefined') return;
  try {
    const bridge = (window as any).YaadGeofenceBridge;
    if (bridge && typeof bridge.dismissActiveGeofenceStatusBarNotification === 'function') {
      bridge.dismissActiveGeofenceStatusBarNotification();
    }
  } catch {
    // ignore
  }
}

function getOrCreateRuntimeState(key: string, nowMs: number = Date.now()): ItemScenarioRuntimeState {
  let st = scenarioRuntimeMap.get(key);
  if (!st) {
    st = {
      samples: [],
      trend: 'stationary',
      lastMoveRefDistance: Number.NaN,
      lastSignificantMoveMs: nowMs,
      lastInwardMoveMs: 0,
      lastOutwardMoveMs: 0,
      lastPhaseTransitionMs: 0,
      minDistanceReachedInside: Number.POSITIVE_INFINITY,
      maxDistanceInApproach: 0,
      startedOutsideBoundary: undefined,
      enterAlertActive: false,
      enterCycleCompleted: false,
      center5HzStartMs: 0,
      entryBannerStartMs: 0,
      enterApproachStartMs: 0,
      wasInsideForExit: false,
      armedForExit: false,
      exitCycleCompleted: false,
      exitMovingOutStartMs: 0,
      wasInsideBorder: undefined,
      bothDirectionLock: null,
      border5HzStartMs: 0,
      visual10sStartMs: 0,
      visualCrossingType: null,
      audioMutedForCycle: false,
      sonarFinishedForCycle: false,
      acknowledgedUntilExit: false,
      cooldownUntilMs: 0,
      lastTriggerTimestampMs: 0,
      consecutiveOutsideSamples: 0,
      consecutiveInsideSamples: 0,
      wasInFivePercentZoneForExit: false,
      consecutiveExitOutwardSamples: 0,
      consecutiveFivePercentInsideSamples: 0,
      lastExitAlertEmittedMs: 0,
      exitGpsAntiBounceUntilMs: 0,
      exitBoundaryOscillationCount: 0,
      lastEvaluatedDistanceMeters: Number.NaN,
      lastEvaluatedSampleTimeMs: 0,
      rawMedianWindow: [],
      emaDistanceMeters: Number.NaN,
      emaDistanceTimeMs: 0,
      emaMaxMeters: Number.NaN,
      speedHistory: [],
      dopHist: [],
      lastSpeedDistMeters: Number.NaN,
      lastSpeedTimeMs: 0,
      lastSpeedAccMeters: 100,
      lastDopT: Number.NaN,
      stillSinceMs: 0,
      isStationaryMode: false,
      effectiveSpeedMps: 0,
      exitStartFirstMs: 0,
      exitCancelConsecutive: 0,
      exitCancelFirstMs: 0,
      exitBoundaryOutConsecutive: 0,
      exitBoundaryOutFirstMs: 0,
      lastBoundaryInMs: nowMs - 20_000,
      preEnterConsecutive: 0,
      preEnterFirstMs: 0,
      preEnterCancelConsecutive: 0,
      preEnterCancelFirstMs: 0,
      latchedPreEnterRadiusMeters: 0,
      latchedExitWarnDistMeters: 0,
      inwardRateHistory: [],
      outwardRateHistory: [],
      inwardClosingSpeedMps: 0,
      outwardMovingSpeedMps: 0,
      lastClosingDistMeters: Number.NaN,
      lastClosingTimeMs: 0,
      lastClosingAccMeters: 100,
      lastFixTimestampMs: 0,
      lastFixRawDistMeters: Number.NaN,
    };
    scenarioRuntimeMap.set(key, st);
  }
  return st;
}

/**
 * Accuracy-Weighted Moving Average & Fuzzy Trend Detector:
 * Weights each GPS sample by 1 / max(5, accuracy)^2 so noisy fixes near the boundary
 * cannot flip inward/outward state, while firing immediately (< 2s) on the very first fix.
 */
export function recordAndAnalyzeDistanceTrend(
  itemKey: string,
  distanceMeters: number,
  nowMs: number = Date.now(),
  accuracyMeters: number = 12
): 'inward' | 'outward' | 'stationary' {
  const st = getOrCreateRuntimeState(itemKey, nowMs);
  const safeAcc = Math.max(5, Math.min(100, accuracyMeters || 12));
  const lastSample = st.samples[st.samples.length - 1];

  if (Number.isNaN(st.lastMoveRefDistance)) {
    st.lastMoveRefDistance = distanceMeters;
    st.lastSignificantMoveMs = nowMs;
  } else {
    const moveThreshold = Math.max(2.0, Math.min(6.0, safeAcc * 0.2));
    const diffFromRef = distanceMeters - st.lastMoveRefDistance;
    if (Math.abs(diffFromRef) >= moveThreshold) {
      if (diffFromRef <= -moveThreshold) {
        st.lastInwardMoveMs = nowMs;
        st.trend = 'inward';
      } else if (diffFromRef >= moveThreshold) {
        st.lastOutwardMoveMs = nowMs;
        st.trend = 'outward';
      }
      st.lastMoveRefDistance = distanceMeters;
      st.lastSignificantMoveMs = nowMs;
    }
  }

  if (!lastSample || Math.abs(distanceMeters - lastSample.distance) >= 0.8) {
    st.samples.push({
      distance: distanceMeters,
      accuracy: safeAcc,
      timestamp: nowMs,
    });
    if (st.samples.length > 5) {
      st.samples.shift();
    }
  }

  if (st.samples.length < 2) {
    return st.trend;
  }

  const n = st.samples.length;
  const splitIdx = Math.max(1, Math.floor(n / 2));
  const olderSlice = st.samples.slice(0, splitIdx);
  const newerSlice = st.samples.slice(splitIdx);

  const weightedMean = (slice: DistanceSample[]) => {
    let wSum = 0;
    let dSum = 0;
    for (const s of slice) {
      const w = 1 / Math.pow(Math.max(5, s.accuracy || 12), 2);
      wSum += w;
      dSum += s.distance * w;
    }
    return wSum > 0 ? dSum / wSum : slice[slice.length - 1].distance;
  };

  const olderAvg = weightedMean(olderSlice);
  const newerAvg = weightedMean(newerSlice);
  const totalDelta = st.samples[n - 1].distance - st.samples[0].distance;
  const avgDelta = newerAvg - olderAvg;
  const jitterGuard = Math.max(1.5, Math.min(5.0, safeAcc * 0.18));

  if (avgDelta <= -jitterGuard || totalDelta <= -(jitterGuard * 1.4)) {
    st.trend = 'inward';
    st.lastInwardMoveMs = nowMs;
  } else if (avgDelta >= jitterGuard || totalDelta >= jitterGuard * 1.4) {
    st.trend = 'outward';
    st.lastOutwardMoveMs = nowMs;
  } else if (nowMs - st.lastSignificantMoveMs >= 15_000) {
    st.trend = 'stationary';
  }

  return st.trend;
}

interface SpeedTierProfile {
  confirmGoodMs: number;
  confirmPoorMs: number;
  minDwellMs: number;
  emaTauMs: number;
  cancelBlockMs: number;
  isSlowOrStill: boolean;
}

function computeSpeedTierProfile(effSpeedMps: number, isStationary: boolean): SpeedTierProfile {
  if (!isStationary && effSpeedMps > 7.0) {
    return {
      confirmGoodMs: 800,
      confirmPoorMs: 1000,
      minDwellMs: 3000,
      emaTauMs: 1800,
      cancelBlockMs: 15_000,
      isSlowOrStill: false,
    };
  }
  if (!isStationary && effSpeedMps >= 2.5) {
    return {
      confirmGoodMs: 1000,
      confirmPoorMs: 1500,
      minDwellMs: 5000,
      emaTauMs: 3000,
      cancelBlockMs: 15_000,
      isSlowOrStill: false,
    };
  }
  return {
    confirmGoodMs: 1500,
    confirmPoorMs: 2500,
    minDwellMs: 8000,
    emaTauMs: 3500,
    cancelBlockMs: 15_000,
    isSlowOrStill: true,
  };
}

export function movingEvidence(
  state: { dopHist: number[]; lastDopT: number },
  tMs: number,
  acc: number,
  disp: number,
  minDopMps: number = 1.0
): boolean {
  const hasFreshDop =
    Number.isFinite(state.lastDopT) &&
    state.dopHist.length > 0 &&
    tMs - state.lastDopT <= 5000 &&
    tMs - state.lastDopT >= -1000;
  if (hasFreshDop) {
    const sortedDop = [...state.dopHist].sort((a, b) => a - b);
    const medianDop = sortedDop[Math.floor(sortedDop.length / 2)];
    return medianDop >= minDopMps;
  }
  return disp >= Math.max(30, 3 * acc);
}

function updateRuntimeSpeedAndMedianEma(
  st: ItemScenarioRuntimeState,
  rawDistance: number,
  accuracy: number,
  sampleNowMs: number,
  gpsSpeedMps?: number | null,
  isNewFixSample: boolean = true
): {
  medianDm: number;
  emaDistance: number;
  effectiveSpeedMps: number;
  inwardClosingSpeedMps: number;
  outwardMovingSpeedMps: number;
  profile: SpeedTierProfile;
} {
  if (!isNewFixSample && st.rawMedianWindow.length > 0 && Number.isFinite(st.emaDistanceMeters)) {
    const cachedMedianDm =
      st.rawMedianWindow.length < 3
        ? st.rawMedianWindow[st.rawMedianWindow.length - 1]
        : [...st.rawMedianWindow].sort((a, b) => a - b)[1];
    return {
      medianDm: cachedMedianDm,
      emaDistance: st.emaDistanceMeters,
      effectiveSpeedMps: st.effectiveSpeedMps,
      inwardClosingSpeedMps: st.inwardClosingSpeedMps,
      outwardMovingSpeedMps: st.outwardMovingSpeedMps,
      profile: computeSpeedTierProfile(st.effectiveSpeedMps, st.isStationaryMode),
    };
  }

  const safeAcc = Math.max(5, Math.min(100, accuracy || 15));

  let candSpeed = Number.NaN;
  if (typeof gpsSpeedMps === 'number' && Number.isFinite(gpsSpeedMps) && gpsSpeedMps >= 0 && safeAcc <= 55) {
    candSpeed = Math.max(0, Math.min(65, gpsSpeedMps));
  } else if (
    Number.isFinite(st.lastSpeedDistMeters) &&
    st.lastSpeedTimeMs > 0 &&
    sampleNowMs - st.lastSpeedTimeMs >= 450 &&
    safeAcc <= 55 &&
    st.lastSpeedAccMeters <= 55
  ) {
    const dtSec = (sampleNowMs - st.lastSpeedTimeMs) / 1000;
    const v = Math.abs(rawDistance - st.lastSpeedDistMeters) / dtSec;
    if (v <= 60) {
      candSpeed = v;
    }
  }

  const hasValidGpsSpd =
    typeof gpsSpeedMps === 'number' &&
    Number.isFinite(gpsSpeedMps) &&
    gpsSpeedMps >= 0 &&
    safeAcc <= 55;

  if (hasValidGpsSpd) {
    const dopVal = Math.max(0, Math.min(65, gpsSpeedMps!));
    st.dopHist.push(dopVal);
    if (st.dopHist.length > 3) {
      st.dopHist.shift();
    }
    if (!Number.isFinite(st.lastDopT) || sampleNowMs >= st.lastDopT) {
      st.lastDopT = sampleNowMs;
    }
  }

  let rawClosingRate = Number.NaN;
  if (
    Number.isFinite(st.lastClosingDistMeters) &&
    st.lastClosingTimeMs > 0 &&
    sampleNowMs - st.lastClosingTimeMs >= 450 &&
    safeAcc <= 55 &&
    st.lastClosingAccMeters <= 55
  ) {
    const dtCloseSec = (sampleNowMs - st.lastClosingTimeMs) / 1000;
    const rate = (st.lastClosingDistMeters - rawDistance) / dtCloseSec;
    if (rate >= -60 && rate <= 60) {
      rawClosingRate = rate;
      const cappedIn =
        hasValidGpsSpd && rate > 0
          ? Math.min(rate, Math.max(gpsSpeedMps * 1.25 + 0.4, 1.15))
          : rate;
      st.inwardRateHistory.push(cappedIn);
      if (st.inwardRateHistory.length > 3) {
        st.inwardRateHistory.shift();
      }
      const rawOutRate = -rate;
      const cappedOut =
        hasValidGpsSpd && rawOutRate > 0
          ? Math.min(rawOutRate, Math.max(gpsSpeedMps * 1.25 + 0.4, 1.15))
          : rawOutRate;
      st.outwardRateHistory.push(cappedOut);
      if (st.outwardRateHistory.length > 3) {
        st.outwardRateHistory.shift();
      }
    }
  }

  if (safeAcc <= 55 && (st.lastSpeedTimeMs === 0 || sampleNowMs - st.lastSpeedTimeMs >= 300)) {
    st.lastSpeedDistMeters = rawDistance;
    st.lastSpeedTimeMs = sampleNowMs;
    st.lastSpeedAccMeters = safeAcc;
  }
  if (safeAcc <= 55 && (st.lastClosingTimeMs === 0 || sampleNowMs - st.lastClosingTimeMs >= 450)) {
    st.lastClosingDistMeters = rawDistance;
    st.lastClosingTimeMs = sampleNowMs;
    st.lastClosingAccMeters = safeAcc;
  }

  if (Number.isFinite(candSpeed)) {
    st.speedHistory.push(candSpeed);
    if (st.speedHistory.length > 3) {
      st.speedHistory.shift();
    }
    const stationaryClearThresh = hasValidGpsSpd ? 0.85 : 1.5;
    if (candSpeed <= 0.6) {
      if (st.stillSinceMs === 0) st.stillSinceMs = sampleNowMs;
      if (sampleNowMs - st.stillSinceMs >= 20_000) {
        st.isStationaryMode = true;
      }
    } else if (candSpeed > stationaryClearThresh) {
      st.stillSinceMs = 0;
      st.isStationaryMode = false;
    }
  }

  let effSpeed = 0;
  if (st.speedHistory.length > 0) {
    const sorted = [...st.speedHistory].sort((a, b) => a - b);
    effSpeed = sorted[Math.floor(sorted.length / 2)];
  }
  // Immediate GPS Doppler boost so start-of-motion isn't held back by stale 0 m/s history
  if (typeof gpsSpeedMps === 'number' && Number.isFinite(gpsSpeedMps) && gpsSpeedMps >= 1.5 && safeAcc <= 55) {
    effSpeed = Math.max(effSpeed, Math.min(65, gpsSpeedMps * 0.85));
  }
  st.effectiveSpeedMps = effSpeed;

  let inwardClosingSpeedMps = 0;
  if (st.inwardRateHistory.length >= 2) {
    const sortedRates = [...st.inwardRateHistory].sort((a, b) => a - b);
    inwardClosingSpeedMps = Math.max(0, sortedRates[Math.floor(sortedRates.length / 2)]);
  }
  if (
    hasValidGpsSpd &&
    gpsSpeedMps >= 1.2 &&
    Number.isFinite(rawClosingRate) &&
    rawClosingRate > 0.4 &&
    safeAcc <= 45
  ) {
    inwardClosingSpeedMps = Math.max(
      inwardClosingSpeedMps,
      Math.min(60, Math.min(gpsSpeedMps, rawClosingRate * 1.25))
    );
  }
  st.inwardClosingSpeedMps = inwardClosingSpeedMps;

  let outwardMovingSpeedMps = 0;
  if (st.outwardRateHistory.length >= 2) {
    const sortedOut = [...st.outwardRateHistory].sort((a, b) => a - b);
    outwardMovingSpeedMps = Math.max(0, sortedOut[Math.floor(sortedOut.length / 2)]);
  }
  if (
    hasValidGpsSpd &&
    gpsSpeedMps >= 1.2 &&
    Number.isFinite(rawClosingRate) &&
    rawClosingRate < -0.4 &&
    safeAcc <= 45
  ) {
    outwardMovingSpeedMps = Math.max(
      outwardMovingSpeedMps,
      Math.min(60, Math.min(gpsSpeedMps, (-rawClosingRate) * 1.25))
    );
  }
  st.outwardMovingSpeedMps = outwardMovingSpeedMps;

  const profile = computeSpeedTierProfile(effSpeed, st.isStationaryMode);

  st.rawMedianWindow.push(rawDistance);
  if (st.rawMedianWindow.length > 3) {
    st.rawMedianWindow.shift();
  }
  const medianDm =
    st.rawMedianWindow.length < 3
      ? rawDistance
      : [...st.rawMedianWindow].sort((a, b) => a - b)[1];

  if (!Number.isFinite(st.emaDistanceMeters) || st.emaDistanceTimeMs === 0) {
    st.emaDistanceMeters = medianDm;
    st.emaDistanceTimeMs = sampleNowMs;
    st.emaMaxMeters = medianDm;
  } else {
    const dtMs = Math.max(0, sampleNowMs - st.emaDistanceTimeMs);
    const alpha = dtMs > 0 ? 1 - Math.exp(-dtMs / profile.emaTauMs) : 0;
    st.emaDistanceMeters = st.emaDistanceMeters + alpha * (medianDm - st.emaDistanceMeters);
    st.emaDistanceTimeMs = sampleNowMs;
  }

  return {
    medianDm,
    emaDistance: st.emaDistanceMeters,
    effectiveSpeedMps: effSpeed,
    inwardClosingSpeedMps,
    outwardMovingSpeedMps,
    profile,
  };
}

function getSmoothedDistance(itemKey: string, rawDistance: number): number {
  const st = scenarioRuntimeMap.get(itemKey);
  if (!st || st.samples.length === 0) return rawDistance;
  let wSum = 0;
  let dSum = 0;
  for (let i = 0; i < st.samples.length; i++) {
    const s = st.samples[i];
    // Give newer samples and higher-accuracy fixes stronger weight
    const recencyFactor = 1 + i * 0.35;
    const w = recencyFactor / Math.pow(Math.max(5, s.accuracy || 12), 2);
    wSum += w;
    dSum += s.distance * w;
  }
  return wSum > 0 ? Math.round(dSum / wSum) : rawDistance;
}

// Memory + persisted tracking of notified status (true = inside & already notified for current stay, false = outside)
const proximityStateMap = new Map<string, boolean>();
const lastTransitionTimeMap = new Map<string, number>();

function loadProximityStateFromStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = localStorage.getItem(GEOFENCE_PROXIMITY_STATE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'boolean') {
          proximityStateMap.set(k, v);
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }
}

function saveProximityStateToStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    const obj: Record<string, boolean> = {};
    proximityStateMap.forEach((val, key) => {
      obj[key] = val;
    });
    localStorage.setItem(GEOFENCE_PROXIMITY_STATE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage write errors
  }
}

loadProximityStateFromStorage();

/**
 * Resets cached inside/outside proximity state for a specific location (or all items if omitted).
 * Must be called whenever a geofence is created, edited, radius-adjusted, or re-activated so that
 * if the user is currently inside the boundary, the alert triggers immediately (< 2s).
 */
export function resetGeofenceProximityState(itemId?: string): void {
  if (!itemId) {
    proximityStateMap.clear();
    lastTransitionTimeMap.clear();
    scenarioRuntimeMap.clear();
    pausedGeofenceItemsMap.clear();
    minimizedGeofenceMap.clear();
    lastAcceptedPosition = null;
    setSubmarineSonarMuted(false);
  } else {
    const cleanId = itemId.replace(/^(loc_|rem_)/, '');
    pausedGeofenceItemsMap.delete(cleanId);
    minimizedGeofenceMap.delete(cleanId);
    const keysToDelete = [
      cleanId,
      `loc_${cleanId}`,
      `rem_${cleanId}`,
      `u10m_loc_${cleanId}`,
      `u10m_rem_${cleanId}`,
    ];
    for (const k of keysToDelete) {
      proximityStateMap.delete(k);
      lastTransitionTimeMap.delete(k);
      scenarioRuntimeMap.delete(k);
    }
  }
  saveProximityStateToStorage();

  if (typeof window !== 'undefined') {
    try {
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge && typeof bridge.resetGeofenceState === 'function') {
        bridge.resetGeofenceState(itemId || '');
      }
    } catch {
      // Ignore bridge error on web
    }
  }
}

function pruneInactiveGeofenceStates(activeCleanIds: Set<string>, enabled: boolean): void {
  let proxModified = false;
  const extractCleanId = (rawKey: string) =>
    rawKey.replace(/^u10m_/, '').replace(/^(loc_|rem_)/, '');

  for (const k of Array.from(scenarioRuntimeMap.keys())) {
    if (!enabled || !activeCleanIds.has(extractCleanId(k))) {
      scenarioRuntimeMap.delete(k);
    }
  }
  for (const k of Array.from(proximityStateMap.keys())) {
    if (!enabled || !activeCleanIds.has(extractCleanId(k))) {
      proximityStateMap.delete(k);
      lastTransitionTimeMap.delete(k);
      proxModified = true;
    }
  }
  for (const k of Array.from(pausedGeofenceItemsMap.keys())) {
    if (!enabled || !activeCleanIds.has(k)) {
      pausedGeofenceItemsMap.delete(k);
    }
  }
  for (const k of Array.from(minimizedGeofenceMap.keys())) {
    if (!enabled || activeCleanIds.size === 0 || (k !== '__global__' && !activeCleanIds.has(k))) {
      minimizedGeofenceMap.delete(k);
    }
  }
  if (!enabled || activeCleanIds.size === 0) {
    setSubmarineSonarMuted(false);
  }
  if (proxModified) {
    saveProximityStateToStorage();
  }
}

/**
 * Marks a geofence item as acknowledged by the user ("توقف") for the current stay,
 * ensuring the alert process and submarine sonar stop completely.
 */
export function acknowledgeGeofenceAlert(
  itemId?: string,
  notifyNativeBridge: boolean = true
): void {
  setSubmarineSonarMuted(false);
  if (itemId) {
    const cleanId = itemId.replace(/^(loc_|rem_)/, '');
    const now = Date.now();
    pausedGeofenceItemsMap.delete(cleanId);
    setGeofenceMinimizedState(cleanId, false, notifyNativeBridge);
    proximityStateMap.set(`loc_${cleanId}`, true);
    proximityStateMap.set(`rem_${cleanId}`, true);
    proximityStateMap.set(`u10m_loc_${cleanId}`, true);
    proximityStateMap.set(`u10m_rem_${cleanId}`, true);
    lastTransitionTimeMap.set(`loc_${cleanId}`, now);
    lastTransitionTimeMap.set(`rem_${cleanId}`, now);

    for (const key of [`loc_${cleanId}`, `rem_${cleanId}`]) {
      const st = getOrCreateRuntimeState(key, now);
      st.acknowledgedUntilExit = true;
      st.enterAlertActive = false;
      st.enterCycleCompleted = true;
      st.exitCycleCompleted = true;
      st.sonarFinishedForCycle = true;
      st.cooldownUntilMs = now + GEOFENCE_ANTI_PINGPONG_COOLDOWN_MS;
      st.visual10sStartMs = 0;
      st.center5HzStartMs = 0;
      st.border5HzStartMs = 0;
      st.enterApproachStartMs = 0;
      st.exitMovingOutStartMs = 0;
      st.latchedPreEnterRadiusMeters = 0;
      st.latchedExitWarnDistMeters = 0;
    }

    saveProximityStateToStorage();
  }

  if (notifyNativeBridge && typeof window !== 'undefined') {
    try {
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge) {
        if (typeof bridge.acknowledgeGeofenceItem === 'function') {
          bridge.acknowledgeGeofenceItem(itemId || '');
        } else if (typeof bridge.stopGeofenceAlertAudio === 'function') {
          bridge.stopGeofenceAlertAudio();
        }
      }
    } catch {
      // Ignore bridge error on web
    }
  }
}

/**
 * Automatically turns off the in-app full-screen visual alert after 10 seconds for the current phase:
 * - If in `enter_approaching` or `exit_moving_out`, marks the 10s approach visual window as finished
 *   (while still allowing the 5% central zone arrival or outer border crossing stage to trigger when reached).
 * - If in the final `enter_center_*` or `exit_border_*` / `exit_crossed_*` stage, completes the cycle.
 */
export function expireInAppGeofenceVisualPhase(
  itemId?: string,
  phase?: GeofenceScenarioPhase
): void {
  if (!itemId) return;
  if (
    phase === 'enter_approaching' ||
    phase === 'exit_moving_out' ||
    phase === 'enter_center_5hz' ||
    phase === 'exit_border_5hz'
  ) {
    return;
  }
  const cleanId = itemId.replace(/^(loc_|rem_)/, '');
  for (const key of [`loc_${cleanId}`, `rem_${cleanId}`]) {
    const st = getOrCreateRuntimeState(key);
    st.enterCycleCompleted = true;
    st.exitCycleCompleted = true;
    st.enterAlertActive = false;
    st.sonarFinishedForCycle = true;
  }
}

/**
 * Snoozes a geofence alert when the user taps «الان نه (Snooze)».
 * - Stops sonar & vibration immediately and closes the full-screen alert for 5 minutes (300,000 ms).
 * - Keeps the geofence ENABLED and does NOT permanently lock the cycle, so after 5 minutes
 *   the geofence process automatically re-evaluates and re-emits the alert if still applicable!
 */
export function snoozeGeofenceAlertPassThrough(
  itemId?: string,
  durationMs: number = GEOFENCE_PASS_THROUGH_SNOOZE_MS,
  notifyNativeBridge: boolean = true
): void {
  setSubmarineSonarMuted(false);
  const now = Date.now();
  const safeDuration = Math.max(10_000, durationMs);

  if (itemId) {
    const cleanId = itemId.replace(/^(loc_|rem_)/, '');
    setGeofenceMinimizedState(cleanId, false, notifyNativeBridge);
    pausedGeofenceItemsMap.set(cleanId, {
      reason: 'snooze',
      pausedAt: now,
      resumeAt: now + safeDuration,
    });
    for (const key of [`loc_${cleanId}`, `rem_${cleanId}`]) {
      const st = getOrCreateRuntimeState(key, now);
      st.acknowledgedUntilExit = false;
      st.enterAlertActive = false;
      st.enterCycleCompleted = false;
      st.exitCycleCompleted = false;
      st.sonarFinishedForCycle = false;
      st.audioMutedForCycle = false;
      st.cooldownUntilMs = now + safeDuration;
      st.visual10sStartMs = 0;
      st.center5HzStartMs = 0;
      st.border5HzStartMs = 0;
      st.entryBannerStartMs = 0;
      st.enterApproachStartMs = 0;
      st.exitMovingOutStartMs = 0;
      st.consecutiveOutsideSamples = 0;
      st.latchedPreEnterRadiusMeters = 0;
      st.latchedExitWarnDistMeters = 0;
    }
    proximityStateMap.set(`loc_${cleanId}`, false);
    proximityStateMap.set(`rem_${cleanId}`, false);
    lastTransitionTimeMap.set(`loc_${cleanId}`, now);
    lastTransitionTimeMap.set(`rem_${cleanId}`, now);
    saveProximityStateToStorage();
  }

  if (notifyNativeBridge && typeof window !== 'undefined') {
    try {
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge) {
        if (typeof bridge.snoozeGeofenceItem === 'function') {
          bridge.snoozeGeofenceItem(itemId || '', safeDuration);
        } else if (typeof bridge.pauseGeofenceItemTemporarily === 'function') {
          bridge.pauseGeofenceItemTemporarily(itemId || '', safeDuration);
        } else if (typeof bridge.stopGeofenceAlertAudio === 'function') {
          bridge.stopGeofenceAlertAudio();
        }
      }
    } catch {
      // Ignore bridge error on web
    }
  }
}

interface PausedGeofenceEntry {
  reason: 'edit' | 'directions' | 'snooze';
  pausedAt: number;
  resumeAt: number;
}

const pausedGeofenceItemsMap = new Map<string, PausedGeofenceEntry>();

/**
 * Temporarily pauses geofence alert emission for an item when the user clicks
 * "ویرایش" (Edit), "مسیریابی" (Directions), or "الان نه (Snooze)".
 * - Does NOT disable the geofence or permanently acknowledge it.
 * - If no edit is saved or if navigation is canceled/returned from, the alert resumes automatically.
 */
export function pauseGeofenceAlertTemporarily(
  itemId?: string,
  reason: 'edit' | 'directions' | 'snooze' = 'edit'
): void {
  if (reason === 'snooze') {
    snoozeGeofenceAlertPassThrough(itemId, GEOFENCE_PASS_THROUGH_SNOOZE_MS);
    return;
  }
  const now = Date.now();
  const durationMs = 30 * 60_000; // 30 minutes pause while editing or navigating so locking screen never re-opens popup
  if (itemId) {
    const cleanId = itemId.replace(/^(loc_|rem_)/, '');
    pausedGeofenceItemsMap.set(cleanId, {
      reason,
      pausedAt: now,
      resumeAt: now + durationMs,
    });
  }

  if (typeof window !== 'undefined') {
    try {
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge) {
        if (typeof bridge.pauseGeofenceItemTemporarily === 'function') {
          bridge.pauseGeofenceItemTemporarily(itemId || '', durationMs);
        } else if (typeof bridge.stopGeofenceAlertAudio === 'function') {
          bridge.stopGeofenceAlertAudio();
        }
      }
    } catch {
      // Ignore bridge error on web
    }
  }
}

/**
 * Resumes any temporarily paused geofence alert(s) (e.g., when closing the Edit modal without
 * disabling the geofence, or when returning from / canceling Google Maps navigation).
 * Note: 'snooze' entries are NOT auto-resumed on modal close; they wait for their 5-minute timer.
 */
export function resumeGeofenceAlertFromPause(
  itemId?: string,
  reasonFilter?: 'edit' | 'directions'
): boolean {
  const now = Date.now();
  let resumedAny = false;

  const refreshRuntimeTimers = (cleanId: string) => {
    for (const key of [`loc_${cleanId}`, `rem_${cleanId}`]) {
      const st = scenarioRuntimeMap.get(key);
      if (st) {
        st.lastSignificantMoveMs = now;
        st.lastInwardMoveMs = now;
        if (st.lastOutwardMoveMs > 0) {
          st.lastOutwardMoveMs = now;
        }
      }
    }
  };

  if (itemId) {
    const cleanId = itemId.replace(/^(loc_|rem_)/, '');
    const existing = pausedGeofenceItemsMap.get(cleanId);
    if (existing && existing.reason !== 'snooze' && (!reasonFilter || existing.reason === reasonFilter)) {
      pausedGeofenceItemsMap.delete(cleanId);
      refreshRuntimeTimers(cleanId);
      resumedAny = true;
    }
  } else {
    for (const [cleanId, entry] of Array.from(pausedGeofenceItemsMap.entries())) {
      if (entry.reason === 'snooze') continue;
      if (!reasonFilter || entry.reason === reasonFilter) {
        if (reasonFilter === 'directions' && now - entry.pausedAt < 1200) {
          continue;
        }
        pausedGeofenceItemsMap.delete(cleanId);
        refreshRuntimeTimers(cleanId);
        resumedAny = true;
      }
    }
  }

  if (resumedAny && typeof window !== 'undefined') {
    try {
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge && typeof bridge.resumeGeofenceItemFromPause === 'function') {
        bridge.resumeGeofenceItemFromPause(itemId || '');
      }
    } catch {
      // Ignore bridge error on web
    }
  }

  return resumedAny;
}

function isGeofenceItemTemporarilyPaused(rawId: string, now: number = Date.now()): boolean {
  const cleanId = rawId.replace(/^(loc_|rem_)/, '');
  const entry = pausedGeofenceItemsMap.get(cleanId);
  if (!entry) return false;
  if (now >= entry.resumeAt) {
    const wasSnooze = entry.reason === 'snooze';
    pausedGeofenceItemsMap.delete(cleanId);
    for (const key of [`loc_${cleanId}`, `rem_${cleanId}`]) {
      const st = scenarioRuntimeMap.get(key);
      if (st) {
        st.cooldownUntilMs = 0;
        st.acknowledgedUntilExit = false;
        st.lastSignificantMoveMs = now;
        st.lastInwardMoveMs = now;
        if (wasSnooze) {
          // Reset cycle and timers after 5-minute snooze so the alert & sonar immediately re-emit!
          st.enterAlertActive = false;
          st.enterCycleCompleted = false;
          st.exitCycleCompleted = false;
          st.sonarFinishedForCycle = false;
          st.audioMutedForCycle = false;
          st.wasInsideBorder = false;
          st.center5HzStartMs = 0;
          st.border5HzStartMs = 0;
          st.entryBannerStartMs = 0;
          st.enterApproachStartMs = 0;
          st.exitMovingOutStartMs = 0;
          st.visual10sStartMs = 0;
          st.wasInsideForExit = true;
          st.armedForExit = true;
          st.bothDirectionLock = 'outward';
          st.lastOutwardMoveMs = now;
          st.exitGpsAntiBounceUntilMs = 0;
          st.exitBoundaryOscillationCount = 0;
          st.latchedPreEnterRadiusMeters = 0;
          st.latchedExitWarnDistMeters = 0;
        } else if (st.lastOutwardMoveMs > 0) {
          st.lastOutwardMoveMs = now;
        }
      }
    }
    return false;
  }
  return true;
}

/**
 * Mutes or unmutes the submarine sonar audio for the current alert cycle ("قطع صدا" / "وصل صدا")
 * across BOTH the 10-times/min (6s) normal stage AND the 5 Hz (200ms) target stage.
 */
export function toggleGeofenceAlertMute(itemId?: string, forceMute?: boolean): boolean {
  let nextMute = true;
  if (itemId) {
    const cleanId = itemId.replace(/^(loc_|rem_)/, '');
    const locSt = getOrCreateRuntimeState(`loc_${cleanId}`);
    const remSt = getOrCreateRuntimeState(`rem_${cleanId}`);
    nextMute = typeof forceMute === 'boolean' ? forceMute : !locSt.audioMutedForCycle;
    locSt.audioMutedForCycle = nextMute;
    remSt.audioMutedForCycle = nextMute;
  } else {
    for (const st of scenarioRuntimeMap.values()) {
      nextMute = typeof forceMute === 'boolean' ? forceMute : !st.audioMutedForCycle;
      st.audioMutedForCycle = nextMute;
    }
  }

  // Immediately mute/unmute Web Audio + Native Bridge for both 6000ms (10/min) and 200ms (5 Hz) sonar
  setSubmarineSonarMuted(nextMute);

  if (typeof window !== 'undefined') {
    try {
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge) {
        if (typeof bridge.setGeofenceAudioMuted === 'function') {
          bridge.setGeofenceAudioMuted(itemId || '', nextMute);
        } else if (nextMute && typeof bridge.stopGeofenceAlertAudio === 'function') {
          bridge.stopGeofenceAlertAudio();
        }
      }
    } catch {
      // Ignore bridge error on web
    }
  }

  return nextMute;
}

/**
 * Evaluates a single SavedLocation or Reminder geofence item against 'enter' or 'exit'
 * with Fuzzy Boundary Hysteresis, <= 1s immediate activation, permanent sonar stop after 10s of 5 Hz,
 * 10s auto-off for in-app full-screen visual alerts, and strict directional discrimination.
 */
function evaluateSingleItemScenario(params: {
  itemKey: string;
  targetType: 'location' | 'reminder';
  targetId: string;
  title: string;
  description?: string;
  customMessage?: string;
  latitude: number;
  longitude: number;
  radius: number;
  triggerOn: 'enter' | 'exit';
  playAudio: boolean;
  distance: number;
  accuracy: number;
  speed?: number | null;
  fixTimestampMs?: number;
  now: number;
  isEn: boolean;
}): EvaluatedGeofenceAlertItem | null {
  const {
    itemKey,
    targetType,
    targetId,
    title,
    description,
    customMessage,
    latitude,
    longitude,
    radius,
    triggerOn: rawTriggerOn,
    playAudio,
    distance: rawDistance,
    accuracy,
    speed,
    fixTimestampMs,
    now,
    isEn,
  } = params;

  const triggerOn: 'enter' | 'exit' = rawTriggerOn === 'exit' ? 'exit' : 'enter';
  const safeRadius = Math.max(20, radius || 100);
  const st = getOrCreateRuntimeState(itemKey, now);
  const hasNewFixTime = typeof fixTimestampMs === 'number' && fixTimestampMs > 0 && fixTimestampMs > st.lastFixTimestampMs;
  const distChanged = Number.isNaN(st.lastFixRawDistMeters) || Math.abs(rawDistance - st.lastFixRawDistMeters) >= 0.5;
  const isNewFixSample = st.lastFixTimestampMs === 0 || hasNewFixTime || distChanged;
  const sampleClockMs = hasNewFixTime ? fixTimestampMs! : isNewFixSample ? now : st.lastFixTimestampMs;
  if (isNewFixSample) {
    st.lastFixTimestampMs = hasNewFixTime ? fixTimestampMs! : now;
    st.lastFixRawDistMeters = rawDistance;
  }
  const trend = isNewFixSample
    ? recordAndAnalyzeDistanceTrend(itemKey, rawDistance, sampleClockMs, accuracy)
    : st.trend;
  const speedAndEma = updateRuntimeSpeedAndMedianEma(
    st,
    rawDistance,
    accuracy,
    sampleClockMs,
    speed,
    isNewFixSample
  );
  const distance = Math.round(
    speedAndEma.profile.isSlowOrStill ? speedAndEma.medianDm : rawDistance
  );
  const legacySmoothed = getSmoothedDistance(itemKey, rawDistance);

  // Physical 10% central zone width (min 40m, capped at 35% R) — used ONLY for 'enter'
  const centerZoneMeters = computeFivePercentZoneMeters(safeRadius);

  // Speed-harmonized boundary hysteresis margin (5m .. 25m, <= 25% R) & deadband
  const fuzzyHysteresisMeters = Math.min(
    25,
    Math.min(Math.round(safeRadius * 0.25), Math.max(5, Math.round((accuracy || 15) * 0.75)))
  );
  const antiPingPongDeadbandMeters = Math.max(
    fuzzyHysteresisMeters,
    Math.min(80, Math.round(safeRadius * 0.15))
  );

  // Only increment sample counters when a genuinely new GPS fix or >=900ms tick arrives
  // so 500ms UI countdown ticks never artificially inflate consecutive sample counts
  const isDistinctEvalTick =
    Number.isNaN(st.lastEvaluatedDistanceMeters) ||
    Math.abs(rawDistance - st.lastEvaluatedDistanceMeters) >= 1 ||
    now - st.lastEvaluatedSampleTimeMs >= 900;

  if (triggerOn === 'enter' && isDistinctEvalTick) {
    st.lastEvaluatedDistanceMeters = rawDistance;
    st.lastEvaluatedSampleTimeMs = now;
  }

  // Track consecutive inside/outside samples relative to either R or latched expanded pre-entry border
  const effectiveOuterLimitForSamples =
    triggerOn === 'enter' && st.enterAlertActive && !st.wasInsideBorder && st.latchedPreEnterRadiusMeters > safeRadius
      ? Math.max(safeRadius + antiPingPongDeadbandMeters, st.latchedPreEnterRadiusMeters + Math.max(fuzzyHysteresisMeters, 20))
      : safeRadius + antiPingPongDeadbandMeters;

  if (distance > effectiveOuterLimitForSamples) {
    if (isDistinctEvalTick) {
      st.consecutiveOutsideSamples += 1;
    }
    st.consecutiveInsideSamples = 0;
  } else if (distance <= safeRadius) {
    if (isDistinctEvalTick) {
      st.consecutiveInsideSamples += 1;
    }
    st.consecutiveOutsideSamples = 0;
  } else if (
    triggerOn === 'enter' &&
    st.enterAlertActive &&
    !st.wasInsideBorder &&
    st.latchedPreEnterRadiusMeters > safeRadius &&
    distance <= st.latchedPreEnterRadiusMeters
  ) {
    st.consecutiveOutsideSamples = 0;
  }

  // Respect active pass-through Snooze / Cooldown window
  if (st.cooldownUntilMs > now && st.acknowledgedUntilExit) {
    return null;
  }

  // Once the 10s 5Hz stage finishes (`sonarFinishedForCycle`), 6s sonar is permanently cut off for the rest of this cycle
  const effectivePlayAudio = playAudio && !st.audioMutedForCycle && !st.sonarFinishedForCycle;

  // Concise core status phrases (prefer user customMessage if provided)
  const customPhrase = (customMessage || '').trim();
  const msgEntered = customPhrase || (isEn ? `Entered «${title}»` : `ورود به حصار مکانی «${title}»`);
  const msgCenter =
    customPhrase ||
    (isEn ? `Arrived at central zone of «${title}»` : `رسیدن به ناحیه مرکزی «${title}»`);
  const msgExiting = customPhrase || (isEn ? `Exiting «${title}»` : `در حال خروج از حصار مکانی «${title}»`);
  const msgExited = customPhrase || (isEn ? `Exited geofence «${title}»` : `خارج شدن از حصار مکانی «${title}»`);

  const directionConfirmMeters = Math.max(4, Math.min(12, Math.round((accuracy || 12) * 0.35)));

  if (st.startedOutsideBoundary === undefined) {
    st.startedOutsideBoundary = distance > safeRadius;
  }
  if (triggerOn === 'enter') {
    if (distance <= safeRadius + antiPingPongDeadbandMeters) {
      if (distance < st.minDistanceReachedInside) {
        st.minDistanceReachedInside = distance;
      }
      if (distance > st.maxDistanceInApproach) {
        st.maxDistanceInApproach = distance;
      }
    } else if (st.consecutiveOutsideSamples >= 3) {
      st.startedOutsideBoundary = true;
      st.maxDistanceInApproach = distance;
    }
  }

  // True when user is moving away from their closest point to the center (exiting)
  const isConfirmedExitingDirection =
    trend === 'outward' ||
    (Number.isFinite(st.minDistanceReachedInside) &&
      distance >= st.minDistanceReachedInside + directionConfirmMeters &&
      st.lastOutwardMoveMs >= st.lastInwardMoveMs &&
      now - st.lastOutwardMoveMs <= 60_000);

  // =========================================================================
  // SCENARIO 1: ENTER ONLY ('enter')
  // Hybrid Combined:
  // 1A-Pre: 20-second speed-proportional inward approach before border (TTC <= 20s, capped at 500m),
  //         latched like an expanded boundary so traffic/stops/curves inside never cause flickering.
  // 1B: Immediate border trigger upon crossing real boundary R (no R - hb penalty).
  // 1A: Central 10% zone (`centerZoneMeters`) 5 Hz sonar + 10s visual window.
  // =========================================================================
  if (triggerOn === 'enter') {
    const safeAccEnter = Math.max(5, Math.min(100, accuracy || 15));
    const reachBoundaryMeters = safeRadius - 2 * Math.min(fuzzyHysteresisMeters, 10);
    const enterRawAccLimit = Math.min(65, Math.max(35, Math.round(safeRadius * 0.05)));
    const insidePhysicalBoundary =
      distance <= reachBoundaryMeters ||
      (rawDistance <= reachBoundaryMeters && safeAccEnter <= enterRawAccLimit);
    const maxPreLookahead = Math.min(1000, Math.max(500, Math.round(safeRadius * 0.25)));
    const inwardMps = speedAndEma.inwardClosingSpeedMps;
    const preEntryMarginMeters =
      inwardMps >= 1.2 ? Math.min(maxPreLookahead, Math.round(inwardMps * 20)) : 0;
    const enterResetSamplesNeeded = !st.isStationaryMode && st.effectiveSpeedMps > 7.0 ? 2 : 3;
    const enterEvalDist = !st.isStationaryMode && st.effectiveSpeedMps > 7.0 ? distance : legacySmoothed;
    const inPreEntryCorridor =
      rawDistance > safeRadius &&
      preEntryMarginMeters >= 20 &&
      rawDistance <= safeRadius + preEntryMarginMeters &&
      safeAccEnter <= 65 &&
      trend !== 'outward';

    if (st.enterAlertActive && !st.wasInsideBorder && st.latchedPreEnterRadiusMeters > safeRadius) {
      // Allow latched expanded boundary to grow monotonically if speed rises before entering R, never shrink
      if (preEntryMarginMeters >= 20) {
        st.latchedPreEnterRadiusMeters = Math.max(
          st.latchedPreEnterRadiusMeters,
          Math.min(safeRadius + maxPreLookahead, safeRadius + preEntryMarginMeters)
        );
      }
      const latchedOuterLimit = st.latchedPreEnterRadiusMeters + Math.max(fuzzyHysteresisMeters, 20);
      // Only cancel PRE_ACTIVE if user genuinely leaves the latched expanded boundary (not on stops/traffic/curves!)
      if (
        rawDistance > latchedOuterLimit &&
        distance > latchedOuterLimit &&
        st.consecutiveOutsideSamples >= enterResetSamplesNeeded
      ) {
        st.enterAlertActive = false;
        st.enterCycleCompleted = false;
        st.wasInsideBorder = false;
        st.center5HzStartMs = 0;
        st.entryBannerStartMs = 0;
        st.enterApproachStartMs = 0;
        st.visual10sStartMs = 0;
        st.visualCrossingType = null;
        st.audioMutedForCycle = false;
        st.sonarFinishedForCycle = false;
        st.acknowledgedUntilExit = false;
        st.cooldownUntilMs = 0;
        st.minDistanceReachedInside = Number.POSITIVE_INFINITY;
        st.maxDistanceInApproach = enterEvalDist;
        st.startedOutsideBoundary = true;
        st.preEnterConsecutive = 0;
        st.preEnterFirstMs = 0;
        st.latchedPreEnterRadiusMeters = 0;
        setGeofenceMinimizedState(targetId, false, false);
        return null;
      }
    } else if (st.enterAlertActive && rawDistance > safeRadius + antiPingPongDeadbandMeters) {
      const movedAwayFromBoundary =
        rawDistance > safeRadius + antiPingPongDeadbandMeters + 20 &&
        enterEvalDist > safeRadius + antiPingPongDeadbandMeters;
      if (movedAwayFromBoundary && st.consecutiveOutsideSamples >= enterResetSamplesNeeded) {
        st.enterAlertActive = false;
        st.enterCycleCompleted = false;
        st.wasInsideBorder = false;
        st.center5HzStartMs = 0;
        st.entryBannerStartMs = 0;
        st.enterApproachStartMs = 0;
        st.visual10sStartMs = 0;
        st.visualCrossingType = null;
        st.audioMutedForCycle = false;
        st.sonarFinishedForCycle = false;
        st.acknowledgedUntilExit = false;
        st.cooldownUntilMs = 0;
        st.minDistanceReachedInside = Number.POSITIVE_INFINITY;
        st.maxDistanceInApproach = enterEvalDist;
        st.startedOutsideBoundary = true;
        st.preEnterConsecutive = 0;
        st.preEnterFirstMs = 0;
        st.latchedPreEnterRadiusMeters = 0;
        setGeofenceMinimizedState(targetId, false, false);
        return null;
      }
    } else if (
      !st.enterAlertActive &&
      !inPreEntryCorridor &&
      !insidePhysicalBoundary &&
      enterEvalDist > safeRadius + antiPingPongDeadbandMeters
    ) {
      if (st.consecutiveOutsideSamples >= enterResetSamplesNeeded) {
        st.enterAlertActive = false;
        st.enterCycleCompleted = false;
        st.wasInsideBorder = false;
        st.center5HzStartMs = 0;
        st.entryBannerStartMs = 0;
        st.enterApproachStartMs = 0;
        st.visual10sStartMs = 0;
        st.visualCrossingType = null;
        st.audioMutedForCycle = false;
        st.sonarFinishedForCycle = false;
        st.acknowledgedUntilExit = false;
        st.cooldownUntilMs = 0;
        st.minDistanceReachedInside = Number.POSITIVE_INFINITY;
        st.maxDistanceInApproach = enterEvalDist;
        st.startedOutsideBoundary = true;
        st.preEnterConsecutive = 0;
        st.preEnterFirstMs = 0;
        st.latchedPreEnterRadiusMeters = 0;
        setGeofenceMinimizedState(targetId, false, false);
      }
      return null;
    }

    if (st.acknowledgedUntilExit || st.enterCycleCompleted) {
      return null;
    }

    // Confirm 20-second speed-proportional pre-entry over >= 2 inward samples & 1.0s-1.5s
    if (!st.enterAlertActive && inPreEntryCorridor) {
      if (isDistinctEvalTick) {
        if (st.preEnterConsecutive === 0) st.preEnterFirstMs = now;
        st.preEnterConsecutive += 1;
      }
      const preReqMs = safeAccEnter > 28 ? 1500 : 1000;
      if (st.preEnterConsecutive >= 2 && now - st.preEnterFirstMs >= preReqMs) {
        st.enterAlertActive = true;
        st.latchedPreEnterRadiusMeters = Math.max(
          safeRadius + 20,
          Math.min(safeRadius + maxPreLookahead, safeRadius + preEntryMarginMeters)
        );
        st.preEnterConsecutive = 0;
        st.preEnterFirstMs = 0;
        if (st.entryBannerStartMs === 0) {
          st.entryBannerStartMs = now;
        }
      }
    } else if (!inPreEntryCorridor && rawDistance > safeRadius) {
      st.preEnterConsecutive = 0;
      st.preEnterFirstMs = 0;
    }

    if (!insidePhysicalBoundary && !st.enterAlertActive) {
      return null;
    }

    // Latch Enter alert immediately upon entering physical radius R
    if (insidePhysicalBoundary) {
      st.enterAlertActive = true;
      st.latchedPreEnterRadiusMeters = 0;
      if (!st.wasInsideBorder) {
        st.wasInsideBorder = true;
        st.entryBannerStartMs = now;
      }
    }

    const msgApproachingEarly =
      customPhrase ||
      (isEn
        ? `Approaching «${title}» (~20s to border)`
        : `نزدیک شدن به «${title}» (حدود ۲۰ ثانیه تا مرز)`);
    const activeApproachPhrase = insidePhysicalBoundary ? msgEntered : msgApproachingEarly;

    let entryToastMessage: string | undefined = undefined;
    let entryToastRemainingSeconds: number | undefined = undefined;
    if (st.entryBannerStartMs > 0) {
      const elapsedEntryBanner = now - st.entryBannerStartMs;
      if (elapsedEntryBanner < 10_000) {
        entryToastMessage = activeApproachPhrase;
        entryToastRemainingSeconds = Math.max(1, Math.ceil((10_000 - elapsedEntryBanner) / 1000));
      } else {
        st.entryBannerStartMs = 0;
      }
    }

    // 1A. Central 10% target zone:
    // - 0..10s: 5 Hz sonar + visual arrival message
    // - Next 10s: audio cuts off, visual arrival message continues for 10 seconds
    // - After 10s visual window: all alerts stop and cycle completes
    if (distance <= centerZoneMeters || st.center5HzStartMs > 0) {
      st.enterAlertActive = true;
      if (st.center5HzStartMs === 0) {
        st.center5HzStartMs = now;
      }
      const elapsedCenter = now - st.center5HzStartMs;

      if (elapsedCenter < 10_000) {
        const remSec = Math.max(1, Math.ceil((10_000 - elapsedCenter) / 1000));
        return {
          id: `alert_${itemKey}`,
          targetType,
          targetId,
          locationTitle: title,
          description,
          triggerType: 'arrived_under_10m',
          triggerOn: 'enter',
          scenarioPhase: 'enter_center_5hz',
          sonarMode: 'enter',
          sonarIntervalMs: 200,
          isVisualOnly: false,
          customMessage: customPhrase || undefined,
          visualBannerMessage: msgCenter,
          phaseRemainingSeconds: remSec,
          entryToastMessage,
          entryToastRemainingSeconds,
          isAudioMuted: st.audioMutedForCycle,
          initialDistance: distance,
          targetDistance: distance,
          radius: safeRadius,
          latitude,
          longitude,
          playAudio: effectivePlayAudio,
        };
      }

      st.sonarFinishedForCycle = true;

      if (st.visual10sStartMs === 0) {
        st.visual10sStartMs = now;
      }
      const elapsedVisual = now - st.visual10sStartMs;

      // Visual-only continuation window for 10 seconds (`GEOFENCE_IN_APP_VISUAL_MAX_MS = 10_000`)
      if (elapsedVisual < GEOFENCE_IN_APP_VISUAL_MAX_MS) {
        const remVisualSec = Math.max(
          1,
          Math.ceil((GEOFENCE_IN_APP_VISUAL_MAX_MS - elapsedVisual) / 1000)
        );
        return {
          id: `alert_${itemKey}`,
          targetType,
          targetId,
          locationTitle: title,
          description,
          triggerType: 'arrived_under_10m',
          triggerOn: 'enter',
          scenarioPhase: 'enter_center_visual_10s',
          sonarMode: 'enter',
          sonarIntervalMs: 6000,
          isVisualOnly: true,
          customMessage: customPhrase || undefined,
          visualBannerMessage: msgCenter,
          phaseRemainingSeconds: remVisualSec,
          entryToastMessage,
          entryToastRemainingSeconds,
          isAudioMuted: st.audioMutedForCycle,
          initialDistance: distance,
          targetDistance: distance,
          radius: safeRadius,
          latitude,
          longitude,
          playAudio: false,
        };
      }

      // 10 seconds of visual central-zone alert have completed -> stop all alerts for this cycle!
      st.enterCycleCompleted = true;
      st.enterAlertActive = false;
      st.sonarFinishedForCycle = true;
      setGeofenceMinimizedState(targetId, false, false);
      if (typeof window !== 'undefined') {
        try {
          const bridge = (window as any).YaadGeofenceBridge;
          if (bridge && typeof bridge.acknowledgeGeofenceItem === 'function') {
            bridge.acknowledgeGeofenceItem(targetId);
          }
        } catch {
          // ignore
        }
      }
      return null;
    }

    // 1B. Approaching inside geofence boundary (or 1-minute speed-proportional pre-entry corridor)
    if (!st.sonarFinishedForCycle && (st.enterAlertActive || insidePhysicalBoundary)) {
      st.enterAlertActive = true;
      if (st.enterApproachStartMs === 0) {
        st.enterApproachStartMs = now;
      }

      return {
        id: `alert_${itemKey}`,
        targetType,
        targetId,
        locationTitle: title,
        description,
        triggerType: 'enter',
        triggerOn: 'enter',
        scenarioPhase: 'enter_approaching',
        sonarMode: 'enter',
        sonarIntervalMs: 6000,
        isVisualOnly: false,
        customMessage: customPhrase || undefined,
        visualBannerMessage: entryToastMessage || activeApproachPhrase,
        entryToastMessage,
        entryToastRemainingSeconds,
        isAudioMuted: st.audioMutedForCycle,
        initialDistance: distance,
        targetDistance: distance,
        radius: safeRadius,
        latitude,
        longitude,
        playAudio: effectivePlayAudio,
      };
    }

    return null;
  }

  // =========================================================================
  // SCENARIO 2: EXIT ONLY ('exit')
  // 10% Central Zone Trigger:
  // 1. Arms whenever user is inside boundary (d <= R).
  // 2. Starts `exit_moving_out` immediately outside the 10% central zone (`d > rc`)
  //    once real outward movement/displacement is evidenced (no 50% R stall).
  // 3. Upon crossing outside boundary (d >= R + min(hb, 10)) while armed/active:
  //    - Plays 5 Hz Exit sonar for 10s (`exit_border_5hz`), then 10s visual banner.
  // =========================================================================
  const exitWarnMeters = centerZoneMeters;
  const outwardMps = speedAndEma.outwardMovingSpeedMps;
  const effectiveExitWarnMeters = exitWarnMeters;
  const safeAcc = Math.max(5, Math.min(100, accuracy || 15));
  const exitConfirmMs = safeAcc > 28 ? speedAndEma.profile.confirmPoorMs : speedAndEma.profile.confirmGoodMs;

  if (distance <= safeRadius - fuzzyHysteresisMeters && !st.wasInsideForExit) {
    st.wasInsideForExit = true;
    st.armedForExit = true;
    st.exitCycleCompleted = false;
    st.lastBoundaryInMs = st.startedOutsideBoundary ? now : now - 10_000;
    st.minDistanceReachedInside = distance;
    st.emaMaxMeters = speedAndEma.emaDistance;
    st.latchedExitWarnDistMeters = 0;
  } else if (distance <= safeRadius && rawDistance <= safeRadius + fuzzyHysteresisMeters && !st.exitCycleCompleted && !st.armedForExit && !st.wasInsideForExit) {
    st.wasInsideForExit = true;
    st.armedForExit = true;
    st.lastBoundaryInMs = st.startedOutsideBoundary ? now : now - 10_000;
    st.minDistanceReachedInside = distance;
    st.emaMaxMeters = speedAndEma.emaDistance;
    st.latchedExitWarnDistMeters = 0;
  }

  // Re-enter cleanly from outside after a completed exit cycle
  if (st.exitCycleCompleted && distance <= safeRadius - fuzzyHysteresisMeters) {
    st.exitCycleCompleted = false;
    st.sonarFinishedForCycle = false;
    st.audioMutedForCycle = false;
    st.acknowledgedUntilExit = false;
    st.wasInsideForExit = true;
    st.armedForExit = true;
    st.bothDirectionLock = null;
    st.exitMovingOutStartMs = 0;
    st.border5HzStartMs = 0;
    st.visual10sStartMs = 0;
    st.latchedExitWarnDistMeters = 0;
    st.lastBoundaryInMs = now;
    st.minDistanceReachedInside = distance;
    st.emaMaxMeters = speedAndEma.emaDistance;
  }

  if (
    distance > safeRadius + antiPingPongDeadbandMeters &&
    st.consecutiveOutsideSamples >= (!st.isStationaryMode && st.effectiveSpeedMps > 7.0 ? 2 : 3) &&
    st.exitCycleCompleted
  ) {
    st.wasInsideForExit = false;
    st.armedForExit = false;
    st.bothDirectionLock = null;
    st.exitMovingOutStartMs = 0;
    st.border5HzStartMs = 0;
    st.latchedExitWarnDistMeters = 0;
    st.minDistanceReachedInside = Number.POSITIVE_INFINITY;
  }

  if (distance > safeRadius && !st.armedForExit && !st.wasInsideForExit && st.border5HzStartMs === 0) {
    if (isDistinctEvalTick) {
      st.lastEvaluatedDistanceMeters = rawDistance;
      st.lastEvaluatedSampleTimeMs = now;
    }
    return null;
  }

  // Update conservative inside anchor for Exit mode ONLY while inside interior & before warning starts
  if (distance <= safeRadius && st.bothDirectionLock !== 'outward' && st.border5HzStartMs === 0) {
    if (!Number.isFinite(st.minDistanceReachedInside)) {
      st.minDistanceReachedInside = distance;
    } else if (safeAcc <= 35 && distance < effectiveExitWarnMeters && distance < st.minDistanceReachedInside) {
      st.minDistanceReachedInside = distance;
    } else if (safeAcc <= 35 && !st.isStationaryMode && distance < st.minDistanceReachedInside) {
      st.minDistanceReachedInside = distance;
    }
  }

  const exitCrossMargin = Math.min(fuzzyHysteresisMeters, 10);
  const exitStartedFromInterior =
    Number.isFinite(st.minDistanceReachedInside) &&
    st.minDistanceReachedInside <= effectiveExitWarnMeters + Math.min(fuzzyHysteresisMeters, 8);
  const movedOutwardEnough =
    Number.isFinite(st.minDistanceReachedInside) &&
    rawDistance - st.minDistanceReachedInside >= Math.max(10, Math.round(0.9 * safeAcc));
  const dispForLeave = Number.isFinite(st.minDistanceReachedInside)
    ? distance - st.minDistanceReachedInside
    : 0;
  const leaveMovingOk = movingEvidence(st, sampleClockMs, safeAcc, dispForLeave, 0.8);
  const canLeaveBoundary =
    (st.armedForExit || st.wasInsideForExit) &&
    (st.bothDirectionLock === 'outward' || leaveMovingOk);

  if (
    canLeaveBoundary &&
    distance >= safeRadius + exitCrossMargin &&
    !st.exitCycleCompleted &&
    !st.acknowledgedUntilExit &&
    st.border5HzStartMs === 0
  ) {
    if (isDistinctEvalTick) {
      if (st.exitBoundaryOutConsecutive === 0) {
        st.exitBoundaryOutFirstMs = now;
      }
      st.exitBoundaryOutConsecutive += 1;
    }
  } else if (st.border5HzStartMs === 0) {
    st.exitBoundaryOutConsecutive = 0;
    st.exitBoundaryOutFirstMs = 0;
  }

  const crossConfirmMs =
    exitStartedFromInterior || movedOutwardEnough || leaveMovingOk || st.bothDirectionLock === 'outward'
      ? (safeAcc > 28 ? 1200 : 800)
      : exitConfirmMs;
  const confirmedBoundaryCrossed =
    st.border5HzStartMs > 0 ||
    (st.exitBoundaryOutConsecutive >= 2 && now - st.exitBoundaryOutFirstMs >= crossConfirmMs);

  if (
    !st.exitCycleCompleted &&
    !st.acknowledgedUntilExit &&
    confirmedBoundaryCrossed &&
    (st.armedForExit || st.wasInsideForExit || st.border5HzStartMs > 0)
  ) {
    st.bothDirectionLock = 'outward';
    st.lastExitAlertEmittedMs = now;
    if (st.border5HzStartMs === 0) {
      st.border5HzStartMs = now;
    }
    const elapsedExit = now - st.border5HzStartMs;

    if (elapsedExit < 10_000) {
      const remSec = Math.max(1, Math.ceil((10_000 - elapsedExit) / 1000));
      return {
        id: `alert_${itemKey}`,
        targetType,
        targetId,
        locationTitle: title,
        description,
        triggerType: 'exit',
        triggerOn: 'exit',
        scenarioPhase: 'exit_border_5hz',
        sonarMode: 'exit',
        sonarIntervalMs: 200,
        isVisualOnly: false,
        customMessage: customPhrase || undefined,
        visualBannerMessage: msgExited,
        phaseRemainingSeconds: remSec,
        isAudioMuted: st.audioMutedForCycle,
        initialDistance: distance,
        targetDistance: 0,
        radius: safeRadius,
        latitude,
        longitude,
        playAudio: effectivePlayAudio,
      };
    }

    st.sonarFinishedForCycle = true;

    if (st.visual10sStartMs === 0) {
      st.visual10sStartMs = now;
    }
    const elapsedVisual = now - st.visual10sStartMs;

    if (elapsedVisual < GEOFENCE_IN_APP_VISUAL_MAX_MS) {
      const remVisualSec = Math.max(
        1,
        Math.ceil((GEOFENCE_IN_APP_VISUAL_MAX_MS - elapsedVisual) / 1000)
      );
      return {
        id: `alert_${itemKey}`,
        targetType,
        targetId,
        locationTitle: title,
        description,
        triggerType: 'exit',
        triggerOn: 'exit',
        scenarioPhase: 'exit_crossed_visual_10s',
        sonarMode: 'exit',
        sonarIntervalMs: 6000,
        isVisualOnly: true,
        customMessage: customPhrase || undefined,
        visualBannerMessage: msgExited,
        phaseRemainingSeconds: remVisualSec,
        isAudioMuted: st.audioMutedForCycle,
        initialDistance: distance,
        targetDistance: 0,
        radius: safeRadius,
        latitude,
        longitude,
        playAudio: false,
      };
    }

    // 10 seconds of visual exit banner have completed -> finish operation until re-entry!
    st.exitCycleCompleted = true;
    st.sonarFinishedForCycle = true;
    st.bothDirectionLock = null;
    st.armedForExit = false;
    st.wasInsideForExit = false;
    st.exitBoundaryOutConsecutive = 0;
    st.exitBoundaryOutFirstMs = 0;
    setGeofenceMinimizedState(targetId, false, false);
    if (typeof window !== 'undefined') {
      try {
        const bridge = (window as any).YaadGeofenceBridge;
        if (bridge && typeof bridge.acknowledgeGeofenceItem === 'function') {
          bridge.acknowledgeGeofenceItem(targetId);
        }
      } catch {
        // ignore
      }
    }
    return null;
  }

  const exitGuard = evaluateExitFivePercentAndGpsJitterGuard({
    st,
    rawDistance,
    smoothedDistance: distance,
    safeRadius,
    centerZoneMeters,
    accuracy,
    trend,
    isConfirmedExitingDirection,
    now,
    sampleClockMs,
    emaDistance: speedAndEma.emaDistance,
    effectiveSpeedMps: speedAndEma.effectiveSpeedMps,
    outwardMovingSpeedMps: outwardMps,
    effectiveExitWarnMeters,
    isSlowOrStill: speedAndEma.profile.isSlowOrStill,
    confirmMs: exitConfirmMs,
    cancelBlockMs: speedAndEma.profile.cancelBlockMs,
    hysteresisMeters: fuzzyHysteresisMeters,
  });

  if (exitGuard.suppressAlert) {
    return null;
  }

  // 2B. Outside 10% central zone warning (keep active across boundary-cross confirmation):
  if ((distance <= safeRadius || st.bothDirectionLock === 'outward') && st.border5HzStartMs === 0) {
    st.wasInsideForExit = true;
    st.armedForExit = true;
    st.exitCycleCompleted = false;

    if (st.acknowledgedUntilExit || st.sonarFinishedForCycle) {
      return null;
    }

    st.bothDirectionLock = 'outward';
    if (st.latchedExitWarnDistMeters <= 0) {
      st.latchedExitWarnDistMeters = Math.min(exitWarnMeters, effectiveExitWarnMeters);
    }
    st.lastExitAlertEmittedMs = now;
    if (st.exitMovingOutStartMs === 0) {
      st.exitMovingOutStartMs = now;
    }
    const distToBorder = Math.max(0, safeRadius - distance);

    return {
      id: `alert_${itemKey}`,
      targetType,
      targetId,
      locationTitle: title,
      description,
      triggerType: 'exit',
      triggerOn: 'exit',
      scenarioPhase: 'exit_moving_out',
      sonarMode: 'exit',
      sonarIntervalMs: 6000,
      isVisualOnly: false,
      customMessage: customPhrase || undefined,
      visualBannerMessage: msgExiting,
      isAudioMuted: st.audioMutedForCycle,
      initialDistance: distance,
      targetDistance: distToBorder,
      radius: safeRadius,
      latitude,
      longitude,
      playAudio: effectivePlayAudio,
    };
  }

  return null;
}

/**
 * Exit Guard anchored to the 10% central zone (`centerZoneMeters`) & Anti-Drift Filter:
 * - Only inside the 10% central zone (`d <= centerZoneMeters`) is silent by distance.
 * - As soon as the user moves outside the 10% central zone (`d > centerZoneMeters`),
 *   triggers `EXIT_START` promptly once real outward movement is confirmed by Doppler or displacement.
 * - Stationary correlated-noise drift with Doppler = 0 remains strictly suppressed.
 */
export function evaluateExitFivePercentAndGpsJitterGuard(params: {
  st: ItemScenarioRuntimeState;
  rawDistance: number;
  smoothedDistance: number;
  safeRadius: number;
  centerZoneMeters: number;
  accuracy: number;
  trend: 'inward' | 'outward' | 'stationary';
  isConfirmedExitingDirection: boolean;
  now: number;
  sampleClockMs?: number;
  emaDistance?: number;
  effectiveSpeedMps?: number;
  outwardMovingSpeedMps?: number;
  effectiveExitWarnMeters?: number;
  isSlowOrStill?: boolean;
  confirmMs?: number;
  cancelBlockMs?: number;
  hysteresisMeters?: number;
}): { suppressAlert: boolean } {
  const {
    st,
    rawDistance,
    smoothedDistance,
    safeRadius,
    centerZoneMeters,
    accuracy,
    now,
    sampleClockMs,
    emaDistance = smoothedDistance,
    effectiveSpeedMps = st.effectiveSpeedMps || 0,
    outwardMovingSpeedMps = st.outwardMovingSpeedMps || 0,
    effectiveExitWarnMeters,
    isSlowOrStill = st.isStationaryMode || effectiveSpeedMps < 2.5,
    confirmMs,
    cancelBlockMs,
    hysteresisMeters,
  } = params;
  const evalClockMs = typeof sampleClockMs === 'number' && Number.isFinite(sampleClockMs) ? sampleClockMs : now;

  const safeAcc = Math.max(5, Math.min(100, accuracy || 15));
  const baseExitWarnMeters = Math.max(20, centerZoneMeters);
  const exitWarnMeters =
    effectiveExitWarnMeters && effectiveExitWarnMeters > 0
      ? Math.min(baseExitWarnMeters, effectiveExitWarnMeters)
      : baseExitWarnMeters;
  const hb =
    hysteresisMeters ??
    Math.min(25, Math.min(Math.round(safeRadius * 0.25), Math.max(5, Math.round(safeAcc * 0.75))));
  const reqConfirmMs = confirmMs ?? (safeAcc > 28 ? 2500 : 1500);
  const baseBlockMs = cancelBlockMs ?? 15_000;

  const isNewSampleTick =
    Number.isNaN(st.lastEvaluatedDistanceMeters) ||
    Math.abs(rawDistance - st.lastEvaluatedDistanceMeters) >= 1 ||
    now - st.lastEvaluatedSampleTimeMs >= 950;

  if (isNewSampleTick) {
    st.lastEvaluatedDistanceMeters = rawDistance;
    st.lastEvaluatedSampleTimeMs = now;
  }

  const isAlreadyLatchedOutward =
    st.bothDirectionLock === 'outward' || st.border5HzStartMs > 0;

  // 1. Short cooldown guard after recent turn-back cancellation (does NOT block actual d > R crossing)
  if (!isAlreadyLatchedOutward && now < st.exitGpsAntiBounceUntilMs && smoothedDistance <= safeRadius) {
    st.consecutiveExitOutwardSamples = 0;
    st.exitStartFirstMs = 0;
    return { suppressAlert: true };
  }

  // 2. While Exit ACTIVE (`bothDirectionLock === 'outward'`) and not yet crossed: handle turn-back cancellation
  if (isAlreadyLatchedOutward && st.border5HzStartMs === 0 && smoothedDistance <= safeRadius) {
    if (!Number.isFinite(st.emaMaxMeters) || emaDistance > st.emaMaxMeters) {
      st.emaMaxMeters = emaDistance;
    }
    const latchedRef =
      st.latchedExitWarnDistMeters > 0
        ? Math.min(baseExitWarnMeters, st.latchedExitWarnDistMeters)
        : exitWarnMeters;
    const backThresh = Math.max(25, 2.0 * safeAcc, 0.05 * safeRadius);
    const dropFromMax = st.emaMaxMeters - emaDistance;
    const tbCond = smoothedDistance < latchedRef - Math.min(hb, 12) || dropFromMax >= backThresh;

    if (tbCond) {
      if (isNewSampleTick) {
        if (st.exitCancelConsecutive === 0) st.exitCancelFirstMs = now;
        st.exitCancelConsecutive += 1;
      }
      if (st.exitCancelConsecutive >= 2 && now - st.exitCancelFirstMs >= reqConfirmMs) {
        st.bothDirectionLock = null;
        st.exitMovingOutStartMs = 0;
        st.latchedExitWarnDistMeters = 0;
        st.consecutiveExitOutwardSamples = 0;
        st.exitStartFirstMs = 0;
        st.exitCancelConsecutive = 0;
        st.exitCancelFirstMs = 0;
        st.minDistanceReachedInside = rawDistance;
        st.emaMaxMeters = emaDistance;
        st.exitBoundaryOscillationCount = Math.min(1, st.exitBoundaryOscillationCount + 1);
        st.exitGpsAntiBounceUntilMs = Math.max(st.exitGpsAntiBounceUntilMs, now + Math.min(30_000, baseBlockMs));
        return { suppressAlert: true };
      }
    } else {
      st.exitCancelConsecutive = 0;
      st.exitCancelFirstMs = 0;
    }
    return { suppressAlert: false };
  }

  // 3. Silent ONLY inside the 10% central zone (`d <= centerZoneMeters`)
  const evalOutwardDist = Math.max(smoothedDistance, rawDistance);
  if (!isAlreadyLatchedOutward && evalOutwardDist <= exitWarnMeters) {
    st.consecutiveExitOutwardSamples = 0;
    st.exitStartFirstMs = 0;
    return { suppressAlert: true };
  }

  // 4. Outside 10% central zone (`d > centerZoneMeters`): confirm real outward movement quickly without delay
  if (!isAlreadyLatchedOutward && smoothedDistance <= safeRadius) {
    const hasFreshDop =
      Number.isFinite(st.lastDopT) &&
      st.dopHist.length > 0 &&
      evalClockMs - st.lastDopT <= 5000 &&
      evalClockMs - st.lastDopT >= -1000;
    const startedFromInterior =
      Number.isFinite(st.minDistanceReachedInside) &&
      st.minDistanceReachedInside <= exitWarnMeters + Math.min(hb, 8);
    const evalDistForDisp =
      isSlowOrStill && !startedFromInterior && !hasFreshDop && safeAcc > 20
        ? emaDistance
        : smoothedDistance;
    const dispFromAnchor = Number.isFinite(st.minDistanceReachedInside)
      ? evalDistForDisp - st.minDistanceReachedInside
      : 0;
    const movingOk = movingEvidence(st, evalClockMs, safeAcc, dispFromAnchor, 1.0);
    const outwardProgressOk = hasFreshDop
      ? dispFromAnchor >= Math.max(4, Math.round(0.4 * safeAcc)) ||
        outwardMovingSpeedMps >= 0.6 ||
        (startedFromInterior && smoothedDistance > exitWarnMeters)
      : dispFromAnchor >= Math.max(12, Math.min(35, Math.round(0.04 * safeRadius)), Math.round(1.2 * safeAcc));

    const startConfirmMs = movingOk
      ? safeAcc > 28
        ? 1200
        : 800
      : reqConfirmMs;

    if (outwardProgressOk && movingOk) {
      if (isNewSampleTick) {
        if (st.consecutiveExitOutwardSamples === 0) {
          st.exitStartFirstMs = now;
        }
        st.consecutiveExitOutwardSamples += 1;
      }
      if (st.consecutiveExitOutwardSamples >= 2 && now - st.exitStartFirstMs >= startConfirmMs) {
        st.emaMaxMeters = emaDistance;
        st.latchedExitWarnDistMeters = Math.min(baseExitWarnMeters, exitWarnMeters);
        st.exitCancelConsecutive = 0;
        st.exitCancelFirstMs = 0;
        return { suppressAlert: false };
      }
    } else {
      st.consecutiveExitOutwardSamples = 0;
      st.exitStartFirstMs = 0;
    }
    return { suppressAlert: true };
  }

  return { suppressAlert: false };
}

/**
 * Evaluates active Saved Locations (`locations`) AND location-enabled Reminders (`reminders`)
 * across both scenarios ('enter' and 'exit') in <= 1s.
 */
export function evaluateAllActiveGeofenceScenarios(
  userPos: { latitude: number; longitude: number; accuracy?: number; speed?: number | null; timestamp?: number },
  reminders: Reminder[] = [],
  locations: SavedLocation[] = [],
  language: 'fa' | 'en' = 'fa',
  formatLocTitle?: (title: string, lang?: 'fa' | 'en') => string,
  nowMsOverride?: number
): EvaluatedGeofenceAlertItem[] {
  const now = typeof nowMsOverride === 'number' && Number.isFinite(nowMsOverride) ? nowMsOverride : Date.now();
  const isEn = language === 'en';
  const activeAlerts: EvaluatedGeofenceAlertItem[] = [];
  const accuracy = userPos.accuracy && userPos.accuracy > 0 ? userPos.accuracy : 12;
  const speed = typeof userPos.speed === 'number' && Number.isFinite(userPos.speed) ? userPos.speed : null;
  const fixTimestampMs = typeof userPos.timestamp === 'number' && userPos.timestamp > 0 ? userPos.timestamp : undefined;

  for (const loc of locations) {
    if (loc.deletedAt || !loc.geofence || !loc.geofence.enabled) continue;
    if (isGeofenceItemTemporarilyPaused(loc.id, now)) continue;
    const distance = calculateHaversineDistance(
      userPos.latitude,
      userPos.longitude,
      loc.latitude,
      loc.longitude
    );
    const displayTitle = formatLocTitle ? formatLocTitle(loc.title, language) : loc.title;
    const normalizedTriggerOn: 'enter' | 'exit' =
      loc.geofence.triggerOn === 'exit' ? 'exit' : 'enter';

    const evaluated = evaluateSingleItemScenario({
      itemKey: `loc_${loc.id}`,
      targetType: 'location',
      targetId: loc.id,
      title: displayTitle,
      description: loc.description || loc.geofence.customMessage,
      customMessage: loc.geofence.customMessage?.trim() || undefined,
      latitude: loc.latitude,
      longitude: loc.longitude,
      radius: loc.geofence.radius || 100,
      triggerOn: normalizedTriggerOn,
      playAudio: loc.geofence.playAudio !== false,
      distance,
      accuracy,
      speed,
      fixTimestampMs,
      now,
      isEn,
    });

    if (evaluated) {
      activeAlerts.push(evaluated);
    }
  }

  for (const rem of reminders) {
    if (
      rem.deletedAt ||
      rem.status === 'completed' ||
      !rem.geofence ||
      !rem.geofence.enabled ||
      typeof rem.geofence.latitude !== 'number' ||
      typeof rem.geofence.longitude !== 'number'
    ) {
      continue;
    }
    if (isGeofenceItemTemporarilyPaused(rem.id, now)) continue;
    const distance = calculateHaversineDistance(
      userPos.latitude,
      userPos.longitude,
      rem.geofence.latitude,
      rem.geofence.longitude
    );
    const rawRemTitle = rem.geofence.locationName || rem.title;
    const displayTitle = formatLocTitle ? formatLocTitle(rawRemTitle, language) : rawRemTitle;
    const normalizedTriggerOn: 'enter' | 'exit' =
      rem.geofence.triggerOn === 'exit' ? 'exit' : 'enter';

    const evaluated = evaluateSingleItemScenario({
      itemKey: `rem_${rem.id}`,
      targetType: 'reminder',
      targetId: rem.id,
      title: displayTitle,
      description: rem.description || rem.title,
      latitude: rem.geofence.latitude,
      longitude: rem.geofence.longitude,
      radius: rem.geofence.radius || 200,
      triggerOn: normalizedTriggerOn,
      playAudio: true,
      distance,
      accuracy,
      speed,
      fixTimestampMs,
      now,
      isEn,
    });

    if (evaluated) {
      activeAlerts.push(evaluated);
    }
  }

  // Sort by shortest targetDistance (center for 'enter', boundary for 'exit')
  activeAlerts.sort((a, b) => {
    if (a.targetDistance !== b.targetDistance) {
      return a.targetDistance - b.targetDistance;
    }
    return a.initialDistance - b.initialDistance;
  });

  return activeAlerts;
}

/**
 * Opens Google Maps turn-by-turn directions to the target coordinates.
 * Uses Native Android Intent when running in the Android app, or standard Google Maps URL in browser.
 */
export function openGoogleMapsDirections(
  latitude: number,
  longitude: number,
  label?: string
): void {
  if (typeof window === 'undefined') return;
  try {
    const bridge = (window as any).YaadGeofenceBridge;
    if (bridge && typeof bridge.openGoogleMapsNavigation === 'function') {
      bridge.openGoogleMapsNavigation(latitude, longitude, label || '');
      return;
    }
  } catch {
    // Fallback to URL below
  }

  const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}&travelmode=driving`;
  try {
    const link = document.createElement('a');
    link.href = navUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } catch {
    window.location.href = navUrl;
  }
}

/**
 * Calculates distance between two coordinates in meters using the Haversine formula
 */
export function calculateHaversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371e3; // Earth radius in meters
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
}

/**
 * Checks if geofence tracking is enabled in localStorage
 */
export function isGeofenceTrackingEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const bridge = (window as any).YaadGeofenceBridge;
    if (bridge && typeof bridge.isRadarDisabledFromBackground === 'function' && bridge.isRadarDisabledFromBackground()) {
      localStorage.setItem(GEOFENCE_TRACKING_ENABLED_KEY, JSON.stringify(false));
      return false;
    }
    const val = localStorage.getItem(GEOFENCE_TRACKING_ENABLED_KEY);
    if (val === null) return false;
    return JSON.parse(val) === true;
  } catch {
    return false;
  }
}

/**
 * Sets geofence tracking toggle in localStorage
 */
export function setGeofenceTrackingEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(GEOFENCE_TRACKING_ENABLED_KEY, JSON.stringify(enabled));
  } catch {
    // Ignore
  }
}

/**
 * Logarithmic Geofence Radius Slider Mapping (20m to 25km, with 5km at exact 50% midpoint):
 * Slider position is 0..1000:
 * - 0 -> 20 meters
 * - 500 (50% midpoint) -> 5,000 meters (5 km)
 * - 1000 (100% end) -> 25,000 meters (25 km)
 */
export function radiusToLogSliderPosition(radiusMeters: number): number {
  const r = Math.max(20, Math.min(25000, radiusMeters || 100));
  if (r <= 5000) {
    const ratio = Math.log(r / 20) / Math.log(250);
    return Math.round(Math.max(0, Math.min(500, ratio * 500)));
  } else {
    const ratio = Math.log(r / 5000) / Math.log(5);
    return Math.round(Math.max(500, Math.min(1000, 500 + ratio * 500)));
  }
}

export function logSliderPositionToRadius(sliderPos: number): number {
  const pos = Math.max(0, Math.min(1000, sliderPos));
  if (pos === 0) return 20;
  if (pos === 500) return 5000;
  if (pos === 1000) return 25000;

  let rawRadius: number;
  if (pos < 500) {
    const t = pos / 500;
    rawRadius = 20 * Math.pow(250, t);
  } else {
    const u = (pos - 500) / 500;
    rawRadius = 5000 * Math.pow(5, u);
  }

  if (rawRadius < 100) {
    return Math.max(20, Math.round(rawRadius / 5) * 5);
  } else if (rawRadius < 1000) {
    return Math.round(rawRadius / 10) * 10;
  } else if (rawRadius < 5000) {
    return Math.round(rawRadius / 50) * 50;
  } else {
    return Math.min(25000, Math.round(rawRadius / 100) * 100);
  }
}

// High-accuracy GPS stabilizer to prevent live distance from jumping back and forth
// between fine satellite GPS fixes and coarse cell-tower/network fixes.
let lastAcceptedPosition: UserPosition | null = null;

export function shouldAcceptLocationUpdate(newPos: UserPosition): boolean {
  if (
    !newPos ||
    typeof newPos.latitude !== 'number' ||
    typeof newPos.longitude !== 'number' ||
    Number.isNaN(newPos.latitude) ||
    Number.isNaN(newPos.longitude)
  ) {
    return false;
  }

  const now = Date.now();
  const normalizedPos: UserPosition = {
    latitude: newPos.latitude,
    longitude: newPos.longitude,
    accuracy: newPos.accuracy && newPos.accuracy > 0 ? newPos.accuracy : 15,
    timestamp: newPos.timestamp && newPos.timestamp > 0 ? newPos.timestamp : now,
  };

  if (!lastAcceptedPosition) {
    lastAcceptedPosition = normalizedPos;
    return true;
  }

  if (normalizedPos.timestamp < lastAcceptedPosition.timestamp - 1500) {
    return false;
  }

  const ageSinceLastMs = Math.max(0, now - lastAcceptedPosition.timestamp);
  const jumpMeters = calculateHaversineDistance(
    lastAcceptedPosition.latitude,
    lastAcceptedPosition.longitude,
    normalizedPos.latitude,
    normalizedPos.longitude
  );

  const hasMovingSpeed =
    typeof newPos.speed === 'number' && Number.isFinite(newPos.speed) && newPos.speed >= 2.0;
  const deltaSec = Math.max(
    0.5,
    (normalizedPos.timestamp - lastAcceptedPosition.timestamp) / 1000
  );
  const plausibleMovingStep =
    jumpMeters >= 20 && jumpMeters <= Math.max(120, deltaSec * 45 + normalizedPos.accuracy);

  // Allow stepping out from indoor Wi-Fi into open street / vehicle without 35s-45s lockout;
  // only reject brief stationary coarse network jitter or implausible single-sample spikes.
  if (
    ageSinceLastMs < 10_000 &&
    lastAcceptedPosition.accuracy <= 30 &&
    normalizedPos.accuracy > 75 &&
    !hasMovingSpeed &&
    !plausibleMovingStep &&
    jumpMeters < normalizedPos.accuracy + lastAcceptedPosition.accuracy + 25
  ) {
    return false;
  }

  const plausibleHighwayJumpM = Math.max(
    120,
    Math.max(ageSinceLastMs / 1000, deltaSec) * 45 + normalizedPos.accuracy
  );
  if (
    ageSinceLastMs < 8_000 &&
    lastAcceptedPosition.accuracy <= 30 &&
    normalizedPos.accuracy > 85 &&
    (jumpMeters > plausibleHighwayJumpM || normalizedPos.accuracy > 120)
  ) {
    return false;
  }

  const maxSpeedPlausibleGapM = Math.max(
    250,
    Math.max(ageSinceLastMs / 1000, deltaSec) * 55 + normalizedPos.accuracy
  );
  if (
    ageSinceLastMs < 4_000 &&
    jumpMeters > maxSpeedPlausibleGapM &&
    normalizedPos.accuracy > lastAcceptedPosition.accuracy * 1.5
  ) {
    return false;
  }

  lastAcceptedPosition = normalizedPos;
  return true;
}

/**
 * Saves last known position to localStorage for quick restore
 */
export function saveLastKnownPosition(pos: UserPosition): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LAST_KNOWN_POSITION_KEY, JSON.stringify(pos));
    const bridge = (window as any).YaadGeofenceBridge;
    if (bridge && typeof bridge.updateUserPosition === 'function') {
      bridge.updateUserPosition(
        pos.latitude,
        pos.longitude,
        pos.accuracy || 15,
        pos.timestamp || Date.now()
      );
    }
  } catch {
    // Ignore
  }
}

/**
 * Retrieves last known position
 */
export function getLastKnownPosition(): UserPosition | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LAST_KNOWN_POSITION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Syncs active SavedLocation geofences AND location-enabled Reminders with the native Android background service (YaadGeofenceService)
 * so geofence monitoring responds in < 2s whether the app is open, backgrounded, or killed.
 */
export function syncGeofencesWithNativeAndroid(
  enabled: boolean,
  reminders: Reminder[] = [],
  locations: SavedLocation[] = [],
  language: 'fa' | 'en' = 'fa'
): void {
  if (typeof window === 'undefined') return;

  const isEn = language === 'en';
  const items: Array<{
    id: string;
    type: 'location' | 'reminder';
    title: string;
    description: string;
    latitude: number;
    longitude: number;
    radius: number;
    triggerOn: 'enter' | 'exit';
    customMessage: string;
    playAudio: boolean;
    cooldownMs: number;
  }> = [];
  const activeCleanIds = new Set<string>();

  for (const loc of locations) {
    if (loc.deletedAt || !loc.geofence || !loc.geofence.enabled) continue;
    activeCleanIds.add(loc.id.replace(/^(loc_|rem_)/, ''));
    items.push({
      id: `loc_${loc.id}`,
      type: 'location',
      title: loc.title || (isEn ? 'Saved Location' : 'مکان ذخیره‌شده'),
      description: loc.description || '',
      latitude: loc.latitude,
      longitude: loc.longitude,
      radius: loc.geofence.radius || 100,
      triggerOn: loc.geofence.triggerOn === 'exit' ? 'exit' : 'enter',
      customMessage: loc.geofence.customMessage || '',
      playAudio: loc.geofence.playAudio !== false,
      cooldownMs: 1000,
    });
  }

  for (const rem of reminders) {
    if (
      rem.deletedAt ||
      rem.status === 'completed' ||
      !rem.geofence ||
      !rem.geofence.enabled ||
      typeof rem.geofence.latitude !== 'number' ||
      typeof rem.geofence.longitude !== 'number'
    ) {
      continue;
    }
    activeCleanIds.add(rem.id.replace(/^(loc_|rem_)/, ''));
    items.push({
      id: `rem_${rem.id}`,
      type: 'reminder',
      title: rem.geofence.locationName || rem.title || (isEn ? 'Reminder' : 'یادآور'),
      description: rem.description || rem.title || '',
      latitude: rem.geofence.latitude,
      longitude: rem.geofence.longitude,
      radius: rem.geofence.radius || 200,
      triggerOn: rem.geofence.triggerOn === 'exit' ? 'exit' : 'enter',
      customMessage: rem.title || '',
      playAudio: true,
      cooldownMs: 1000,
    });
  }

  // Always prune deleted/disabled/completed/restored geofence runtime states on both Web and Native
  pruneInactiveGeofenceStates(activeCleanIds, Boolean(enabled));

  const bridge = (window as any).YaadGeofenceBridge;
  if (!bridge || typeof bridge.syncGeofences !== 'function') return;

  try {
    const gpsOn = typeof bridge.isLocationEnabled === 'function' ? Boolean(bridge.isLocationEnabled()) : true;
    const rawLastPos = gpsOn ? (lastAcceptedPosition || getLastKnownPosition()) : null;
    const isFreshPos =
      rawLastPos &&
      typeof rawLastPos.latitude === 'number' &&
      typeof rawLastPos.longitude === 'number' &&
      !Number.isNaN(rawLastPos.latitude) &&
      !Number.isNaN(rawLastPos.longitude) &&
      (!rawLastPos.timestamp || Date.now() - rawLastPos.timestamp <= 3 * 60 * 1000);
    const lastPos = isFreshPos ? rawLastPos : null;
    const payload = JSON.stringify({
      enabled: Boolean(enabled && items.length > 0),
      language,
      items,
      lastPosition: lastPos
        ? {
            latitude: lastPos.latitude,
            longitude: lastPos.longitude,
            accuracy: lastPos.accuracy || 15,
            timestamp: lastPos.timestamp || Date.now(),
          }
        : null,
    });
    bridge.syncGeofences(payload);
  } catch {
    // Ignore bridge errors on web
  }
}

/**
 * Adaptive Speed-Aware (Time-To-Crossing) GPS Polling Interval:
 * Harmonized with native YaadGeofenceService:
 * - No active geofences: 60,000ms (Idle)
 * - Uses minimum margin to outer boundary R and either 0.50*R (exit) or 10% rc (enter),
 *   combined with Time-To-Boundary (`margin / max(speedMps, 1.0)`).
 */
export function getAdaptivePollingInterval(
  userPos: { latitude: number; longitude: number; speed?: number | null },
  reminders: Reminder[] = [],
  locations: SavedLocation[] = []
): number {
  let minMarginMeters = Number.POSITIVE_INFINITY;
  let hasAny = false;
  let hasArmedInsideExit = false;
  let maxObservedRuntimeSpeed = 0;

  for (const st of scenarioRuntimeMap.values()) {
    if (st.effectiveSpeedMps > maxObservedRuntimeSpeed) {
      maxObservedRuntimeSpeed = st.effectiveSpeedMps;
    }
  }

  const updateMinMargin = (d: number, rawRadius: number, triggerOn?: string) => {
    hasAny = true;
    const r = Math.max(20, rawRadius || 200);
    const mode = triggerOn === 'exit' ? 'exit' : triggerOn === 'both' ? 'both' : 'enter';
    const rc = computeFivePercentZoneMeters(r);
    const exitWarn = rc;
    let margin = Math.abs(d - r);
    if ((mode === 'exit' || mode === 'both') && d <= r) {
      hasArmedInsideExit = true;
    }
    if (mode === 'exit') {
      margin = Math.min(Math.abs(d - exitWarn), Math.abs(d - r));
    } else if (mode === 'enter') {
      margin = Math.min(Math.abs(d - rc), Math.abs(d - r));
    } else {
      margin = Math.min(Math.abs(d - rc), Math.abs(d - exitWarn), Math.abs(d - r));
    }
    if (margin < minMarginMeters) {
      minMarginMeters = margin;
    }
  };

  for (const l of locations) {
    if (l.deletedAt || !l.geofence || !l.geofence.enabled) continue;
    const d = calculateHaversineDistance(userPos.latitude, userPos.longitude, l.latitude, l.longitude);
    updateMinMargin(d, l.geofence.radius || 100, l.geofence.triggerOn);
  }

  for (const rem of reminders) {
    if (
      rem.deletedAt ||
      rem.status === 'completed' ||
      !rem.geofence ||
      !rem.geofence.enabled ||
      typeof rem.geofence.latitude !== 'number' ||
      typeof rem.geofence.longitude !== 'number'
    ) {
      continue;
    }
    const d = calculateHaversineDistance(
      userPos.latitude,
      userPos.longitude,
      rem.geofence.latitude,
      rem.geofence.longitude
    );
    updateMinMargin(d, rem.geofence.radius || 200, rem.geofence.triggerOn);
  }

  if (!hasAny || !Number.isFinite(minMarginMeters)) {
    return 60000;
  }

  const rawPosSpeed =
    typeof userPos.speed === 'number' && Number.isFinite(userPos.speed) && userPos.speed >= 0
      ? userPos.speed
      : 0;
  const effSpeedMps = Math.max(rawPosSpeed, maxObservedRuntimeSpeed);
  const ttcSec = minMarginMeters / Math.max(effSpeedMps, 1.0);

  if (hasArmedInsideExit || minMarginMeters <= 120 || ttcSec <= 75 || (effSpeedMps >= 15 && ttcSec <= 120)) {
    return 1000;
  }
  if (minMarginMeters <= 350 || ttcSec <= 110) {
    return 2000;
  }
  if (minMarginMeters <= 1200 || ttcSec <= 180) {
    return 4000;
  }
  return 10000;
}

