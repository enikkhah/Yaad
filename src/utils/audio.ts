// Web Audio API synthesizer for category ring tunes, phone alarm sounds, and TTS voice announcements
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Category, PhoneAlarmSound, TtsVoiceGender } from '../types';
import { isNativeAndroidApp } from './nativePermissions';
import { speakWithNativeAndroidTts, stopNativeAndroidTts } from './nativeVoiceRecognition';
import { getLocalTtsAudioUrl } from './localTtsBank';

export type SonarScenarioMode = 'enter' | 'exit' | 'both_enter' | 'both_exit';

let audioCtx: AudioContext | null = null;
let alarmIntervalId: number | null = null;
let activeAlarmAudio: HTMLAudioElement | null = null;
let previewAudio: HTMLAudioElement | null = null;
let isAlarmLooping: boolean = false;
let globalAlarmVolume: number = 0.85; // 0.0 to 1.0
let globalVibrationEnabled: boolean = true;

export const setGlobalVolume = (vol: number) => {
  globalAlarmVolume = Math.max(0, Math.min(1, vol));
  if (activeAlarmAudio) {
    try {
      activeAlarmAudio.volume = globalAlarmVolume;
    } catch {
      // ignore
    }
  }
};

export const setGlobalVibration = (enabled: boolean) => {
  globalVibrationEnabled = enabled;
  if (!enabled && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate(0);
    } catch {
      // ignore
    }
  }
};

export const getGlobalVibration = (): boolean => {
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem('fa_settings_app_data_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.vibrationEnabled === 'boolean') {
          return parsed.vibrationEnabled;
        }
      }
    } catch {
      // ignore
    }
  }
  return globalVibrationEnabled;
};

const getAudioContext = (): AudioContext => {
  if (!audioCtx) {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioCtx = new AudioContextClass();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
};

let hasUnlockedSpeechSynthesis = false;
let hasUnlockedHtmlAudio = false;

/**
 * Unlocks Web Audio API, shared HTMLAudioElement (once), and SpeechSynthesis on user touch/click
 * without interrupting or pausing active TTS playback.
 */
export const unlockAudio = () => {
  try {
    const ctx = getAudioContext();
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
  } catch {
    // Ignore
  }

  try {
    if (!hasUnlockedHtmlAudio) {
      hasUnlockedHtmlAudio = true;
      const unlockEl = new Audio(
        'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA'
      );
      unlockEl.volume = 0.01;
      const p = unlockEl.play();
      if (p) {
        p.then(() => {
          unlockEl.pause();
        }).catch(() => {});
      }
    }
  } catch {
    // Ignore
  }

  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.resume();
      if (!hasUnlockedSpeechSynthesis) {
        hasUnlockedSpeechSynthesis = true;
        window.speechSynthesis.getVoices();
      }
    }
  } catch {
    // Ignore
  }
};

export const SOUND_FILE_MAP: Record<string, string> = {
  digital_beep: 'digital_beep.wav',
  'digital-beep': 'digital_beep.wav',
  radar: 'radar.wav',
  marimba: 'marimba.wav',
  morning_chime: 'morning_chime.wav',
  'morning-chime': 'morning_chime.wav',
  urgent_bell: 'urgent_bell.wav',
  'urgent-bell': 'urgent_bell.wav',
  beep: 'beep.wav',
  'zen-bowl': 'zen_bowl.wav',
  zen_bowl: 'zen_bowl.wav',
  'soft-harp': 'soft_harp.wav',
  soft_harp: 'soft_harp.wav',
  'ocean-drop': 'ocean_drop.wav',
  ocean_drop: 'ocean_drop.wav',
  'wind-chimes': 'wind_chimes.wav',
  wind_chimes: 'wind_chimes.wav',
  'warm-pad': 'warm_pad.wav',
  warm_pad: 'warm_pad.wav',
  'calm-piano': 'calm_piano.wav',
  calm_piano: 'calm_piano.wav',
};

export const PHONE_ALARM_SOUNDS: {
  id: PhoneAlarmSound;
  label: string;
  labelEn: string;
  desc: string;
  descEn: string;
}[] = [
  {
    id: 'digital_beep',
    label: 'زنگ دیجیتال کلاسیک',
    labelEn: 'Classic Digital Beep',
    desc: 'بوق استاندارد ساعت‌های دیجیتال (پیشنهادی)',
    descEn: 'Standard digital clock beep (Recommended)',
  },
  {
    id: 'radar',
    label: 'آلارم پالس رادار',
    labelEn: 'Radar Pulse Alarm',
    desc: 'صدای موجی و ملایم مشابه هشدار گوشی‌های هوشمند',
    descEn: 'Smooth wave pulse similar to smartphone alerts',
  },
  {
    id: 'marimba',
    label: 'ملودی ماریمبا و چوب',
    labelEn: 'Warm Marimba Melody',
    desc: 'ریتم گرم و دلنشین چوبی با گام بالارونده',
    descEn: 'Pleasant wooden rhythm with ascending scale',
  },
  {
    id: 'morning_chime',
    label: 'زنگ ملایم صبحگاهی',
    labelEn: 'Gentle Morning Chime',
    desc: 'زنگ آرام و شفاف برای یادآوری بدون استرس',
    descEn: 'Clear, stress-free morning chime',
  },
  {
    id: 'urgent_bell',
    label: 'زنگ فوری و هشدار',
    labelEn: 'Urgent Bell Alert',
    desc: 'صدای زنگ پرانرژی و متناوب برای یادآوری‌های حساس',
    descEn: 'High-energy alternating bell for urgent reminders',
  },
  {
    id: 'beep',
    label: 'بوق ساده',
    labelEn: 'Simple Beep',
    desc: 'تک بوق تمیز و کوتاه برای اعلان‌های سریع',
    descEn: 'Clean short beep for quick alerts',
  },
  {
    id: 'zen-bowl',
    label: 'کاسه تبتی آرامش‌بخش',
    labelEn: 'Soothing Zen Bowl',
    desc: 'طنین عمیق، ملایم و آرامش‌بخش مدیتیشن',
    descEn: 'Deep, calming meditation bowl resonance',
  },
  {
    id: 'soft-harp',
    label: 'آرپژ چنگ ملایم',
    labelEn: 'Soft Harp Arpeggio',
    desc: 'نوازشگر، لطیف و رویایی با نت‌های نرم چنگ',
    descEn: 'Dreamy, delicate harp notes',
  },
  {
    id: 'ocean-drop',
    label: 'قطرات آرام آب',
    labelEn: 'Calm Water Drops',
    desc: 'صدای لطیف و طبیعی چکه آب در سکوت آرام',
    descEn: 'Natural, gentle water droplets in calm silence',
  },
  {
    id: 'wind-chimes',
    label: 'نسیم و زنگوله بادی',
    labelEn: 'Breeze & Wind Chimes',
    desc: 'طنین زنگوله‌های بادی کریستالی و بسیار ملایم',
    descEn: 'Soft crystalline wind chimes in the breeze',
  },
  {
    id: 'warm-pad',
    label: 'موج گرم و آرامش‌بخش',
    labelEn: 'Warm Ambient Pad',
    desc: 'پد صوتی نرم و تدریجی بدون هیچ‌گونه شوک صوتی',
    descEn: 'Gradual, soft ambient pad without sudden shock',
  },
  {
    id: 'calm-piano',
    label: 'پیانوی آرام شبانه',
    labelEn: 'Calm Evening Piano',
    desc: 'آکوردهای ملایم و دلنشین پیانو برای آرامش ذهن',
    descEn: 'Gentle piano chords for peace of mind',
  },
];

const VALID_ALARM_SOUND_IDS = new Set<string>(PHONE_ALARM_SOUNDS.map((s) => s.id));

export const resolveAlarmSound = (
  ringTune?: string,
  fallbackAlarmSound?: PhoneAlarmSound
): PhoneAlarmSound => {
  const normalize = (val?: string): PhoneAlarmSound | undefined => {
    if (!val) return undefined;
    if (val === 'digital-beep') return 'digital_beep';
    if (val === 'morning-chime') return 'morning_chime';
    if (val === 'urgent-bell') return 'urgent_bell';
    const hyphenated = val.replace(/_/g, '-');
    if (VALID_ALARM_SOUND_IDS.has(val)) return val as PhoneAlarmSound;
    if (VALID_ALARM_SOUND_IDS.has(hyphenated)) return hyphenated as PhoneAlarmSound;
    return undefined;
  };

  const resolvedRingTune = normalize(ringTune);
  if (resolvedRingTune) return resolvedRingTune;

  const resolvedFallback = normalize(fallbackAlarmSound);
  if (resolvedFallback) return resolvedFallback;

  return 'digital_beep';
};

const playTone = (
  ctx: AudioContext,
  freq: number,
  startTime: number,
  duration: number,
  type: OscillatorType = 'sine',
  peakGain = 0.25,
  volumeMultiplier = 1.0
) => {
  const effectiveGain = Math.max(0.0005, peakGain * volumeMultiplier);
  if (volumeMultiplier <= 0.001) return;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startTime);

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(effectiveGain, startTime + Math.min(0.03, duration * 0.25));
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(startTime + duration + 0.02);
};

const playSoftTone = (
  ctx: AudioContext,
  freq: number,
  startTime: number,
  attackTime: number,
  duration: number,
  type: OscillatorType = 'sine',
  peakGain = 0.18,
  volumeMultiplier = 1.0
) => {
  const effectiveGain = Math.max(0.0005, peakGain * volumeMultiplier);
  if (volumeMultiplier <= 0.001) return;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startTime);

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(effectiveGain, startTime + attackTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(startTime + duration + 0.03);
};

const scheduleSynthesizedTones = (ctx: AudioContext, sound: PhoneAlarmSound, vol: number) => {
  const norm = sound.replace(/_/g, '-');
  const now = ctx.currentTime + 0.015;

  if (norm === 'digital-beep') {
    const pulses = [0, 0.14, 0.28, 0.42];
    pulses.forEach((offset) => {
      playTone(ctx, 987.77, now + offset, 0.09, 'square', 0.18, vol);
    });
  } else if (norm === 'beep') {
    playTone(ctx, 880, now, 0.16, 'sine', 0.28, vol);
  } else if (norm === 'radar') {
    const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      playTone(ctx, freq, now + i * 0.12, 0.2, 'triangle', 0.28, vol);
    });
  } else if (norm === 'marimba') {
    const pattern = [
      { freq: 392.0, time: 0.0, dur: 0.18 },
      { freq: 493.88, time: 0.14, dur: 0.18 },
      { freq: 587.33, time: 0.28, dur: 0.18 },
      { freq: 783.99, time: 0.42, dur: 0.25 },
      { freq: 587.33, time: 0.6, dur: 0.18 },
      { freq: 783.99, time: 0.75, dur: 0.35 },
    ];
    pattern.forEach((n) => {
      playTone(ctx, n.freq, now + n.time, n.dur, 'sine', 0.32, vol);
    });
  } else if (norm === 'morning-chime') {
    const notes = [
      { freq: 440.0, time: 0.0, dur: 0.5 },
      { freq: 554.37, time: 0.2, dur: 0.5 },
      { freq: 659.25, time: 0.4, dur: 0.6 },
      { freq: 880.0, time: 0.65, dur: 0.8 },
    ];
    notes.forEach((n) => {
      playTone(ctx, n.freq, now + n.time, n.dur, 'sine', 0.25, vol);
    });
  } else if (norm === 'zen-bowl') {
    playSoftTone(ctx, 256.0, now, 0.12, 2.2, 'sine', 0.26, vol);
    playSoftTone(ctx, 512.0, now + 0.02, 0.15, 1.8, 'sine', 0.13, vol);
    playSoftTone(ctx, 768.0, now + 0.05, 0.18, 1.4, 'sine', 0.08, vol);
  } else if (norm === 'soft-harp') {
    const harpNotes = [349.23, 440.0, 523.25, 659.25, 880.0];
    harpNotes.forEach((freq, idx) => {
      playSoftTone(ctx, freq, now + idx * 0.15, 0.04, 1.2, 'sine', 0.2, vol);
    });
  } else if (norm === 'ocean-drop') {
    const drops = [
      { start: 0.0, f1: 520, f2: 1040 },
      { start: 0.42, f1: 620, f2: 1240 },
      { start: 0.92, f1: 480, f2: 960 },
    ];
    drops.forEach(({ start, f1, f2 }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f1, now + start);
      osc.frequency.exponentialRampToValueAtTime(f2, now + start + 0.11);
      gain.gain.setValueAtTime(0.0001, now + start);
      gain.gain.linearRampToValueAtTime(Math.max(0.0005, 0.24 * vol), now + start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + 0.38);
    });
  } else if (norm === 'wind-chimes') {
    const chimes = [
      { freq: 1046.5, time: 0.0, dur: 1.1 },
      { freq: 1174.66, time: 0.2, dur: 1.0 },
      { freq: 1318.51, time: 0.42, dur: 1.1 },
      { freq: 1567.98, time: 0.65, dur: 1.2 },
      { freq: 1318.51, time: 0.95, dur: 1.2 },
    ];
    chimes.forEach((c) => {
      playSoftTone(ctx, c.freq, now + c.time, 0.03, c.dur, 'sine', 0.16, vol);
    });
  } else if (norm === 'warm-pad') {
    const chord = [261.63, 329.63, 392.0, 493.88];
    chord.forEach((freq) => {
      playSoftTone(ctx, freq, now, 0.5, 2.2, 'sine', 0.13, vol);
    });
  } else if (norm === 'calm-piano') {
    const piano = [
      { freq: 293.66, time: 0.0, dur: 1.3 },
      { freq: 440.0, time: 0.25, dur: 1.2 },
      { freq: 587.33, time: 0.5, dur: 1.1 },
      { freq: 523.25, time: 0.8, dur: 1.3 },
    ];
    piano.forEach((p) => {
      playSoftTone(ctx, p.freq, now + p.time, 0.03, p.dur, 'sine', 0.22, vol);
      playSoftTone(ctx, p.freq * 2, now + p.time, 0.02, p.dur * 0.4, 'triangle', 0.05, vol);
    });
  } else if (norm === 'urgent-bell') {
    for (let i = 0; i < 6; i++) {
      const freq = i % 2 === 0 ? 880 : 1174.66;
      playTone(ctx, freq, now + i * 0.11, 0.1, 'sawtooth', 0.2, vol);
    }
  } else {
    const pulses = [0, 0.14, 0.28, 0.42];
    pulses.forEach((offset) => {
      playTone(ctx, 987.77, now + offset, 0.09, 'square', 0.18, vol);
    });
  }
};

const playSynthesizedSound = (sound: PhoneAlarmSound, vol: number) => {
  try {
    const ctx = getAudioContext();
    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          scheduleSynthesizedTones(ctx, sound, vol);
        })
        .catch(() => {
          scheduleSynthesizedTones(ctx, sound, vol);
        });
    } else {
      scheduleSynthesizedTones(ctx, sound, vol);
    }
  } catch (e) {
    console.warn('Synthesized sound error:', e);
  }
};

const playHtmlOrSynthesizedPreview = (
  sound: PhoneAlarmSound,
  soundFile: string | undefined,
  clampedVol: number
) => {
  if (typeof window !== 'undefined' && soundFile) {
    try {
      if (previewAudio) {
        try {
          previewAudio.pause();
          previewAudio.currentTime = 0;
        } catch {
          // ignore
        }
      }
      const audio = new Audio(`/${soundFile}`);
      previewAudio = audio;
      audio.volume = clampedVol;
      let fallbackDone = false;
      const runFallback = () => {
        if (!fallbackDone) {
          fallbackDone = true;
          playSynthesizedSound(sound, clampedVol);
        }
      };
      audio.onerror = runFallback;
      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise.catch(runFallback);
      }
      return;
    } catch {
      // Fallback to Web Audio synthesis
    }
  }
  playSynthesizedSound(sound, clampedVol);
};

export const stopPreviewSound = () => {
  if (previewAudio) {
    try {
      previewAudio.pause();
      previewAudio.currentTime = 0;
    } catch {
      // Ignore
    }
    previewAudio = null;
  }
  if (!isAlarmLooping && Capacitor.isNativePlatform()) {
    try {
      (LocalNotifications as any).stopNotificationSound().catch(() => {});
    } catch {
      // Ignore
    }
  }
};

export const playPhoneAlarmSound = (sound: PhoneAlarmSound, volumeOverride?: number) => {
  try {
    const effectiveSound = resolveAlarmSound(sound, 'digital_beep');
    const vol = volumeOverride !== undefined ? volumeOverride : globalAlarmVolume;
    const clampedVol = Math.max(0, Math.min(1, vol));
    if (clampedVol <= 0.001) return;

    const soundFile =
      SOUND_FILE_MAP[effectiveSound] ||
      SOUND_FILE_MAP[effectiveSound.replace(/-/g, '_')] ||
      SOUND_FILE_MAP[sound] ||
      'digital_beep.wav';

    if (Capacitor.isNativePlatform() && soundFile) {
      try {
        const res = (LocalNotifications as any).playNotificationSound({
          sound: soundFile,
          loop: false,
          volume: clampedVol,
        });
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            playHtmlOrSynthesizedPreview(effectiveSound, soundFile, clampedVol);
          });
          return;
        }
      } catch {
        // Fallback if plugin method unavailable
      }
    }

    playHtmlOrSynthesizedPreview(effectiveSound, soundFile, clampedVol);
  } catch (e) {
    console.warn('Audio play error:', e);
  }
};

let alarmAutoStopTimeoutId: number | null = null;

export const stopAlarmRinging = () => {
  const wasLooping =
    isAlarmLooping ||
    activeAlarmAudio !== null ||
    alarmIntervalId !== null ||
    alarmAutoStopTimeoutId !== null;

  isAlarmLooping = false;

  if (alarmAutoStopTimeoutId !== null) {
    clearTimeout(alarmAutoStopTimeoutId);
    alarmAutoStopTimeoutId = null;
  }
  if (alarmIntervalId !== null) {
    clearInterval(alarmIntervalId);
    alarmIntervalId = null;
  }
  if (activeAlarmAudio) {
    try {
      activeAlarmAudio.loop = false;
      activeAlarmAudio.pause();
      activeAlarmAudio.currentTime = 0;
    } catch {
      // Ignore
    }
    activeAlarmAudio = null;
  }
  stopSubmarineSonarLoop();

  if (Capacitor.isNativePlatform()) {
    try {
      (LocalNotifications as any).stopNotificationSound().catch(() => {});
    } catch {
      // Ignore
    }
  }

  if (!wasLooping) {
    return;
  }

  if ('vibrate' in navigator) {
    try {
      navigator.vibrate(0);
    } catch {
      // Ignore
    }
  }
};

// ============================================================================
// SUBMARINE SONAR RADAR AUDIO (3 SCENARIOS: ENTER, EXIT, BOTH + 5Hz FINAL STAGE)
// ============================================================================
let sonarLoopTimeoutId: number | null = null;
let isSonarActive = false;
let isSonarMuted = false;
let isSonarPausedForPhoneCall = false;
let wasSonarActiveBeforePhoneCall = false;
let currentSonarDistance = 150;
let currentSonarRadius = 200;
let currentSonarMode: SonarScenarioMode = 'enter';
let currentSonarVolumeOverride: number | undefined = undefined;
let lastSonarPingTime = 0;

if (typeof window !== 'undefined') {
  window.addEventListener('yaad:phone-call-state', (ev: Event) => {
    const detail = (ev as CustomEvent<{ active?: boolean }>).detail;
    const inCall = Boolean(detail?.active);
    if (inCall) {
      isSonarPausedForPhoneCall = true;
      if (isSonarActive) {
        wasSonarActiveBeforePhoneCall = true;
        if (sonarLoopTimeoutId !== null) {
          clearTimeout(sonarLoopTimeoutId);
          sonarLoopTimeoutId = null;
        }
      }
      if (activeAlarmAudio && !activeAlarmAudio.paused) {
        try {
          activeAlarmAudio.pause();
        } catch {
          // ignore
        }
      }
    } else if (isSonarPausedForPhoneCall) {
      isSonarPausedForPhoneCall = false;
      if (wasSonarActiveBeforePhoneCall && !isSonarMuted) {
        wasSonarActiveBeforePhoneCall = false;
        isSonarActive = true;
        runSonarTick();
      }
    }
  });
}

export const setSubmarineSonarMuted = (muted: boolean): void => {
  if (isSonarMuted === muted && !muted) return;
  isSonarMuted = muted;
  if (muted) {
    wasSonarActiveBeforePhoneCall = false;
    stopSubmarineSonarLoop();
    if (typeof window !== 'undefined') {
      try {
        const bridge = (window as any).YaadGeofenceBridge;
        if (bridge && typeof bridge.setGeofenceAudioMuted === 'function') {
          bridge.setGeofenceAudioMuted('', true);
        }
      } catch {
        // ignore
      }
    }
  }
};

/**
 * Computes the physical central zone threshold Rc = min(max(0.10*R, 40m), 0.35*R),
 * aligned with native ZoneDetector.computeZoneRc so in-app and background phases stay consistent.
 */
export const computeFivePercentZoneMeters = (radiusMeters: number = 200): number => {
  const safeRadius = Math.max(20, radiusMeters || 200);
  return Math.round(Math.min(safeRadius * 0.35, Math.max(40, safeRadius * 0.1)));
};

/**
 * Calculates the delay (ms) between submarine sonar pings and pulse beats across Enter and Exit scenarios:
 * - No gradual step-up/step-down:
 *   - Standard sonar rhythm: 10 times per minute = 6000 ms (every 6 seconds).
 *   - Distinct rapid target rhythm: 5 Hz = 200 ms (5 times per second for 10 seconds):
 *     * For 'enter' / 'both_enter': when inside the central 5% zone (d <= max(5% R, 15m)).
 *     * For 'exit' / 'both_exit': when crossing outside the boundary (d > 100% R).
 */
export const computeSubmarineSonarIntervalMs = (
  distanceMeters: number,
  radiusMeters: number = 200,
  mode: SonarScenarioMode = 'enter'
): number => {
  const safeRadius = Math.max(20, radiusMeters || 200);
  const clampedDist = Math.max(0, distanceMeters);
  const fivePctMeters = computeFivePercentZoneMeters(safeRadius);

  if (mode === 'exit' || mode === 'both_exit') {
    if (clampedDist > safeRadius) {
      return 200; // 5 Hz rapid exit sonar for 10s after crossing outside boundary
    }
    return 6000; // 10 times per minute (every 6 seconds) while moving toward exit
  }

  // 'enter' or 'both_enter'
  if (clampedDist <= fivePctMeters) {
    return 200; // 5 Hz rapid enter sonar for 10s in the central 5% zone
  }
  return 6000; // 10 times per minute (every 6 seconds) from 100% R down to 5% R
};

/**
 * Plays a single Submarine Sonar Ping:
 * - Enter mode ('enter' / 'both_enter'): Classic high-clarity metallic submarine sonar (1380 Hz / 1540 Hz at 5 Hz).
 * - Exit mode ('exit' / 'both_exit'): Distinct deeper, lower-pitched bass submarine sonar (680 Hz + 340 Hz sub-harmonic / 780 Hz at 5 Hz).
 * On Android native platform, delegates to YaadGeofenceBridge.playSonarPing so the sound
 * plays on Android's Notification stream (STREAM_NOTIFICATION) and is controlled by phone notification volume.
 */
export const playSubmarineSonarPing = (
  distanceMeters: number = 100,
  radiusMeters: number = 200,
  volumeOverride?: number,
  mode: SonarScenarioMode = 'enter'
) => {
  if (isSonarMuted) return;
  try {
    const intervalMs = computeSubmarineSonarIntervalMs(distanceMeters, radiusMeters, mode);
    const is5Hz = intervalMs <= 200;
    const isExitTone = mode === 'exit' || mode === 'both_exit';

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('yaad:sonar-ping', {
          detail: {
            distanceMeters,
            radiusMeters,
            intervalMs,
            is5Hz,
            mode,
          },
        })
      );

      // Route through Native Android Notification Stream (USAGE_NOTIFICATION / STREAM_NOTIFICATION)
      // when running inside the Android app so the phone's Notification volume slider controls sonar volume.
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge && typeof bridge.playSonarPing === 'function') {
        const effectiveDistForNative = isExitTone
          ? is5Hz
            ? Math.round(radiusMeters + 50)
            : Math.round(radiusMeters * 0.5)
          : is5Hz
          ? 0
          : Math.max(Math.round(radiusMeters * 0.5), Math.round(distanceMeters));
        try {
          bridge.playSonarPing(effectiveDistForNative, Math.round(radiusMeters), mode);
        } catch {
          bridge.playSonarPing(effectiveDistForNative, Math.round(radiusMeters));
        }
        return;
      }
    }

    const vol = Math.max(
      0,
      Math.min(1, volumeOverride !== undefined ? volumeOverride : globalAlarmVolume)
    );
    if (vol <= 0.001) return;
    const ctx = getAudioContext();
    const now = ctx.currentTime + 0.008;

    if (isExitTone) {
      // Deeper, lower-pitched bass Submarine Sonar for Exit scenario ("تن متفاوت و بم‌تر")
      const baseExitFreq = is5Hz ? 780 : 680;
      if (is5Hz) {
        // 5 Hz rapid deep exit sonar (after crossing outside the boundary)
        playSoftTone(ctx, baseExitFreq, now, 0.005, 0.12, 'sine', 0.4, vol);
        playSoftTone(ctx, baseExitFreq * 0.5, now, 0.005, 0.1, 'triangle', 0.24, vol);
        playSoftTone(ctx, baseExitFreq * 1.498, now + 0.055, 0.005, 0.08, 'sine', 0.16, vol);
      } else {
        // 10/min (every 6s) deep resonant exit sonar while moving outward from 5% center to border
        playSoftTone(ctx, baseExitFreq, now, 0.008, 0.48, 'sine', 0.4, vol);
        playSoftTone(ctx, baseExitFreq * 0.5, now, 0.01, 0.36, 'triangle', 0.25, vol);
        playSoftTone(ctx, baseExitFreq * 0.992, now + 0.15, 0.014, 0.52, 'sine', 0.18, vol);
      }
    } else {
      // Classic Submarine Sonar for Enter scenario
      const pingFreq = is5Hz ? 1540 : 1380;
      if (is5Hz) {
        // 5 Hz rapid submarine sonar ping in central 5% zone (200ms cycle)
        playSoftTone(ctx, pingFreq, now, 0.004, 0.11, 'sine', 0.36, vol);
        playSoftTone(ctx, pingFreq * 1.5, now, 0.004, 0.06, 'sine', 0.12, vol);
        playSoftTone(ctx, pingFreq * 0.995, now + 0.055, 0.005, 0.08, 'sine', 0.15, vol);
      } else {
        // Standard 10/min (every 6s) Submarine Ping from 100% R down to 5% R
        playSoftTone(ctx, pingFreq, now, 0.006, 0.42, 'sine', 0.36, vol);
        playSoftTone(ctx, pingFreq * 1.5, now, 0.008, 0.18, 'sine', 0.12, vol);
        playSoftTone(ctx, pingFreq * 0.995, now + 0.13, 0.012, 0.48, 'sine', 0.15, vol);
      }
    }
  } catch {
    // Ignore audio context errors
  }
};

let currentScheduledIntervalMs = 6000;

const runSonarTick = () => {
  if (!isSonarActive || isSonarMuted) return;
  lastSonarPingTime = Date.now();
  playSubmarineSonarPing(
    currentSonarDistance,
    currentSonarRadius,
    currentSonarVolumeOverride,
    currentSonarMode
  );
  const nextInterval = computeSubmarineSonarIntervalMs(
    currentSonarDistance,
    currentSonarRadius,
    currentSonarMode
  );
  currentScheduledIntervalMs = nextInterval;
  if (getGlobalVibration() && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate(nextInterval <= 200 ? 40 : 80);
    } catch {
      // ignore
    }
  }
  sonarLoopTimeoutId = window.setTimeout(runSonarTick, nextInterval);
};

/**
 * Starts a continuous Submarine Sonar loop whose rhythm dynamically adapts to the active priority scenario
 * and continues until the scenario transitions to visual-only or the user clicks "توقف عملیات".
 */
export const startSubmarineSonarLoop = (
  initialDistanceMeters: number,
  radiusMeters: number = 200,
  volumeOverride?: number,
  mode: SonarScenarioMode = 'enter'
) => {
  if (isSonarMuted) {
    stopSubmarineSonarLoop();
    return;
  }
  stopSubmarineSonarLoop();
  isSonarActive = true;
  currentSonarDistance = initialDistanceMeters;
  currentSonarRadius = radiusMeters || 200;
  currentSonarMode = mode;
  currentSonarVolumeOverride = volumeOverride;
  runSonarTick();
};

/**
 * Updates the live distance & scenario mode of the active submarine sonar loop so its rhythm immediately adapts.
 * If the loop is not active yet, starts it automatically.
 */
export const updateSubmarineSonarDistance = (
  distanceMeters: number,
  radiusMeters?: number,
  mode?: SonarScenarioMode
) => {
  if (isSonarMuted) {
    stopSubmarineSonarLoop();
    return;
  }
  const prevMode = currentSonarMode;
  currentSonarDistance = distanceMeters;
  if (radiusMeters && radiusMeters > 0) {
    currentSonarRadius = radiusMeters;
  }
  if (mode) {
    currentSonarMode = mode;
  }
  if (!isSonarActive) {
    startSubmarineSonarLoop(
      currentSonarDistance,
      currentSonarRadius,
      currentSonarVolumeOverride,
      currentSonarMode
    );
    return;
  }

  const newInterval = computeSubmarineSonarIntervalMs(
    currentSonarDistance,
    currentSonarRadius,
    currentSonarMode
  );
  const elapsed = Date.now() - lastSonarPingTime;

  // Only interrupt and reschedule the timer if the rhythm changed (6000ms <-> 200ms), mode changed,
  // or if the scheduled interval has already elapsed.
  if (
    newInterval !== currentScheduledIntervalMs ||
    prevMode !== currentSonarMode ||
    elapsed >= newInterval ||
    sonarLoopTimeoutId === null
  ) {
    if (sonarLoopTimeoutId !== null) {
      clearTimeout(sonarLoopTimeoutId);
      sonarLoopTimeoutId = null;
    }
    currentScheduledIntervalMs = newInterval;
    if (elapsed >= newInterval) {
      runSonarTick();
    } else {
      sonarLoopTimeoutId = window.setTimeout(runSonarTick, Math.max(20, newInterval - elapsed));
    }
  }
};

/**
 * Stops the active submarine sonar loop immediately.
 */
export const stopSubmarineSonarLoop = () => {
  isSonarActive = false;
  if (sonarLoopTimeoutId !== null) {
    clearTimeout(sonarLoopTimeoutId);
    sonarLoopTimeoutId = null;
  }
  if ('vibrate' in navigator) {
    try {
      navigator.vibrate(0);
    } catch {
      // ignore
    }
  }
};

const FEMALE_VOICE_NAME_RE =
  /(female|woman|girl|sara|darya|mina|parisa|leila|zahra|samantha|victoria|karen|zira|aria|jenny|susan|helena|salma|fatima|noura|laila|fiona|moira|tessa|banu|hazel|libby|sonia|natasha|kate|ava|allison|google us english|en-us-x-tpf|en-us-x-sfg|en-us-x-iob|en-us-x-tpc|en-gb-x-gba|en-gb-x-gbb|امیره|مریم|سارا|فاطمه|-f-|_f_|#female)/i;
const MALE_VOICE_NAME_RE =
  /(male|man|boy|dariush|reza|ali|david|mark|alex|daniel|guy|christopher|ryan|thomas|george|fred|aaron|arthur|oliver|ralph|bruce|junior|albert|rishi|andrew|brian|eric|roger|steffan|liam|william|james|tarek|hamza|omar|shakir|hamed|en-us-x-tpd|en-us-x-iom|en-us-x-iol|en-gb-x-rjs|en-gb-x-gbd|ماجد|رضا|علی|داریوش|-m-|_m_|#male)/i;

function pickSpeechSynthesisVoice(
  voices: SpeechSynthesisVoice[],
  lang: 'fa' | 'en',
  gender: TtsVoiceGender
): { voice?: SpeechSynthesisVoice; matchedGender: boolean } {
  if (!voices || voices.length === 0) return { matchedGender: false };

  const primaryLangVoices = voices.filter((v) =>
    lang === 'en' ? v.lang.toLowerCase().startsWith('en') : v.lang.toLowerCase().startsWith('fa')
  );
  const pool =
    primaryLangVoices.length > 0
      ? primaryLangVoices
      : lang === 'fa'
      ? voices.filter((v) => v.lang.toLowerCase().startsWith('ar'))
      : [];

  if (pool.length === 0) return { matchedGender: false };

  if (gender === 'male') {
    const maleMatch = pool.find(
      (v) => MALE_VOICE_NAME_RE.test(v.name) && !/female|woman|girl/i.test(v.name)
    );
    if (maleMatch) {
      return { voice: maleMatch, matchedGender: true };
    }
    const nonFemaleFallback = pool.find((v) => !FEMALE_VOICE_NAME_RE.test(v.name));
    if (nonFemaleFallback) {
      return { voice: nonFemaleFallback, matchedGender: false };
    }
  } else {
    const femaleMatch = pool.find((v) => FEMALE_VOICE_NAME_RE.test(v.name));
    if (femaleMatch) {
      return { voice: femaleMatch, matchedGender: true };
    }
  }

  return { voice: pool[0], matchedGender: false };
}

let activeAssistantSpeechCancelToken = 0;
let activeAssistantEndTimer: number | null = null;
let activeAssistantFetchController: AbortController | null = null;
let activeAssistantHtmlAudio: HTMLAudioElement | null = null;
let activeAssistantBufferSource: AudioBufferSourceNode | null = null;
let serverTtsBlockedUntil = 0;

const ttsBase64Cache = new Map<string, string>();
const MAX_TTS_CACHE_ITEMS = 24;

function cacheTtsAudio(key: string, base64: string) {
  if (ttsBase64Cache.has(key)) {
    ttsBase64Cache.delete(key);
  }
  ttsBase64Cache.set(key, base64);
  if (ttsBase64Cache.size > MAX_TTS_CACHE_ITEMS) {
    const oldest = ttsBase64Cache.keys().next().value;
    if (oldest) ttsBase64Cache.delete(oldest);
  }
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export const stopAssistantSpeech = () => {
  activeAssistantSpeechCancelToken += 1;
  if (activeAssistantFetchController) {
    try {
      activeAssistantFetchController.abort();
    } catch {
      // ignore
    }
    activeAssistantFetchController = null;
  }
  if (activeAssistantEndTimer !== null) {
    clearTimeout(activeAssistantEndTimer);
    activeAssistantEndTimer = null;
  }
  if (activeAssistantBufferSource) {
    try {
      activeAssistantBufferSource.onended = null;
      activeAssistantBufferSource.stop();
      activeAssistantBufferSource.disconnect();
    } catch {
      // ignore
    }
    activeAssistantBufferSource = null;
  }
  if (activeAssistantHtmlAudio) {
    try {
      activeAssistantHtmlAudio.onended = null;
      activeAssistantHtmlAudio.onerror = null;
      activeAssistantHtmlAudio.pause();
      activeAssistantHtmlAudio.currentTime = 0;
    } catch {
      // ignore
    }
    activeAssistantHtmlAudio = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
  if (isNativeAndroidApp()) {
    stopNativeAndroidTts().catch(() => {});
  }
};

const localTtsArrayBufferCache = new Map<string, ArrayBuffer>();

async function playAudioArrayBuffer(
  rawBuffer: ArrayBuffer,
  mimeType: string,
  rate: number,
  token: number,
  applyBrightDetune = true
): Promise<boolean> {
  if (token !== activeAssistantSpeechCancelToken) return false;

  // Prefer unlocked Web Audio API AudioBufferSourceNode so async playback after fetch
  // never gets blocked by mobile browser autoplay policies.
  try {
    const ctx = getAudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    if (token !== activeAssistantSpeechCancelToken) return false;

    const audioBuffer = await ctx.decodeAudioData(rawBuffer.slice(0));
    if (token !== activeAssistantSpeechCancelToken) return false;

    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (activeAssistantEndTimer !== null) {
          clearTimeout(activeAssistantEndTimer);
          activeAssistantEndTimer = null;
        }
        activeAssistantBufferSource = null;
        resolve(ok);
      };

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      const targetRate = applyBrightDetune
        ? Math.max(1.0, Math.min(1.18, rate * 1.05))
        : Math.max(0.9, Math.min(1.18, rate));
      source.playbackRate.value = targetRate;
      const detuneCents = applyBrightDetune ? 100 : 0;
      if (detuneCents !== 0 && 'detune' in source && source.detune) {
        source.detune.value = detuneCents;
      }
      source.connect(ctx.destination);
      activeAssistantBufferSource = source;

      source.onended = () => done(true);
      const effectiveRate = targetRate * Math.pow(2, detuneCents / 1200);
      const estMs = Math.max(1500, Math.round((audioBuffer.duration / effectiveRate) * 1000) + 1200);
      activeAssistantEndTimer = window.setTimeout(() => done(true), estMs);
      source.start(0);
    });
  } catch {
    // Fallback to HTMLAudioElement if Web Audio decodeAudioData fails
  }

  if (token !== activeAssistantSpeechCancelToken) return false;

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let objectUrl: string | null = null;
    const cleanup = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (activeAssistantEndTimer !== null) {
        clearTimeout(activeAssistantEndTimer);
        activeAssistantEndTimer = null;
      }
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
      }
      activeAssistantHtmlAudio = null;
      resolve(ok);
    };

    try {
      objectUrl = URL.createObjectURL(new Blob([rawBuffer], { type: mimeType }));
      const audio = new Audio(objectUrl);
      audio.playbackRate = applyBrightDetune
        ? Math.max(1.0, Math.min(1.18, rate * 1.05))
        : Math.max(0.9, Math.min(1.18, rate));
      activeAssistantHtmlAudio = audio;
      audio.onended = () => cleanup(true);
      audio.onerror = () => cleanup(false);
      activeAssistantEndTimer = window.setTimeout(() => cleanup(true), 22000);
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => cleanup(false));
      }
    } catch {
      cleanup(false);
    }
  });
}

async function playWavBase64Audio(
  base64Wav: string,
  rate: number,
  token: number
): Promise<boolean> {
  const bytes = base64ToArrayBuffer(base64Wav);
  return await playAudioArrayBuffer(bytes, 'audio/wav', rate, token, true);
}

async function tryLocalBundledTts(
  text: string,
  lang: 'fa' | 'en',
  gender: TtsVoiceGender,
  rate: number,
  token: number
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const assetUrl = getLocalTtsAudioUrl(text, lang, gender);
  if (!assetUrl) return false;

  const cachedBuf = localTtsArrayBufferCache.get(assetUrl);
  if (cachedBuf) {
    return await playAudioArrayBuffer(cachedBuf, 'audio/mpeg', rate, token, false);
  }

  try {
    const controller = new AbortController();
    activeAssistantFetchController = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 5000);
    const res = await fetch(assetUrl, { signal: controller.signal });
    window.clearTimeout(timeoutId);
    if (activeAssistantFetchController === controller) {
      activeAssistantFetchController = null;
    }
    if (token !== activeAssistantSpeechCancelToken) return false;
    if (!res.ok) return false;

    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength < 256) return false;
    localTtsArrayBufferCache.set(assetUrl, buf);
    return await playAudioArrayBuffer(buf, 'audio/mpeg', rate, token, false);
  } catch {
    activeAssistantFetchController = null;
    return false;
  }
}

const TTS_BROWSER_CACHE_NAME = 'yaad-tts-cache-v2';

async function readBrowserTtsCache(key: string): Promise<string | null> {
  if (typeof window === 'undefined' || !('caches' in window)) return null;
  try {
    const cache = await window.caches.open(TTS_BROWSER_CACHE_NAME);
    const match = await cache.match(new Request(`https://yaad-tts.local/${encodeURIComponent(key)}`));
    if (!match) return null;
    const text = await match.text();
    return text || null;
  } catch {
    return null;
  }
}

async function writeBrowserTtsCache(key: string, base64: string): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const cache = await window.caches.open(TTS_BROWSER_CACHE_NAME);
    await cache.put(
      new Request(`https://yaad-tts.local/${encodeURIComponent(key)}`),
      new Response(base64, { headers: { 'Content-Type': 'text/plain' } })
    );
  } catch {
    // ignore quota errors
  }
}

async function tryServerNeuralTts(
  text: string,
  lang: 'fa' | 'en',
  gender: TtsVoiceGender,
  rate: number,
  token: number
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (isNativeAndroidApp()) return false;
  if (window.location.hostname.includes('github.io')) return false;

  const cacheKey = `v2:${lang}:${gender}:${text}`;
  const cachedMem = ttsBase64Cache.get(cacheKey);
  if (cachedMem) {
    return await playWavBase64Audio(cachedMem, rate, token);
  }

  const cachedDisk = await readBrowserTtsCache(cacheKey);
  if (token !== activeAssistantSpeechCancelToken) return false;
  if (cachedDisk) {
    cacheTtsAudio(cacheKey, cachedDisk);
    return await playWavBase64Audio(cachedDisk, rate, token);
  }

  if (Date.now() < serverTtsBlockedUntil) return false;

  try {
    const controller = new AbortController();
    activeAssistantFetchController = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 12000);

    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ text, language: lang, gender }),
    });
    window.clearTimeout(timeoutId);
    if (activeAssistantFetchController === controller) {
      activeAssistantFetchController = null;
    }

    if (token !== activeAssistantSpeechCancelToken) return false;

    if (res.status === 429) {
      serverTtsBlockedUntil = Date.now() + 10 * 60 * 1000;
      return false;
    }
    if (res.status === 503 || res.status === 404) {
      serverTtsBlockedUntil = Date.now() + 30000;
      return false;
    }
    if (!res.ok) return false;

    const payload = await res.json();
    if (!payload?.ok || typeof payload?.audioBase64 !== 'string' || !payload.audioBase64) {
      return false;
    }

    cacheTtsAudio(cacheKey, payload.audioBase64);
    writeBrowserTtsCache(cacheKey, payload.audioBase64).catch(() => {});
    return await playWavBase64Audio(payload.audioBase64, rate, token);
  } catch {
    activeAssistantFetchController = null;
    return false;
  }
}

export const speakAssistantQuestion = async (
  text: string,
  options?: {
    language?: 'fa' | 'en';
    gender?: TtsVoiceGender;
    rate?: number;
    onStart?: () => void;
    onEnd?: () => void;
  }
): Promise<boolean> => {
  const cleanText = (text || '').trim();
  if (!cleanText) {
    options?.onEnd?.();
    return false;
  }

  stopAssistantSpeech();
  const token = activeAssistantSpeechCancelToken;
  const lang: 'fa' | 'en' = options?.language === 'en' ? 'en' : 'fa';
  const gender: TtsVoiceGender = options?.gender === 'male' ? 'male' : 'female';
  const rate = Math.max(0.75, Math.min(1.25, options?.rate ?? 0.96));

  options?.onStart?.();

  // 1. Local bundled neural voice pack (/public/tts/*.mp3 — 100% offline, instant, Web + PWA + Android APK)
  const spokeLocalPack = await tryLocalBundledTts(cleanText, lang, gender, rate, token);
  if (token !== activeAssistantSpeechCancelToken) {
    return false;
  }
  if (spokeLocalPack) {
    options?.onEnd?.();
    return true;
  }

  // 2. Native Android APK path via android.speech.tts.TextToSpeech (for dynamic titles/questions)
  if (isNativeAndroidApp()) {
    const spokeNative = await speakWithNativeAndroidTts({
      text: cleanText,
      language: lang,
      gender,
      rate,
    });
    if (token !== activeAssistantSpeechCancelToken) {
      return false;
    }
    if (spokeNative) {
      options?.onEnd?.();
      return true;
    }
  }

  // 3. Cloud Neural TTS (/api/tts with Gemini TTS) for dynamic Web/PWA text when online
  const spokeCloud = await tryServerNeuralTts(cleanText, lang, gender, rate, token);
  if (token !== activeAssistantSpeechCancelToken) {
    return false;
  }
  if (spokeCloud) {
    options?.onEnd?.();
    return true;
  }

  // 4. Offline / Static Web SpeechSynthesis fallback
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    options?.onEnd?.();
    return false;
  }

  try {
    let voices = window.speechSynthesis.getVoices();
    if (voices.length === 0) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        const t = window.setTimeout(finish, 750);
        const handler = () => {
          window.clearTimeout(t);
          window.speechSynthesis.removeEventListener?.('voiceschanged', handler);
          finish();
        };
        window.speechSynthesis.addEventListener?.('voiceschanged', handler);
      });
      if (token !== activeAssistantSpeechCancelToken) {
        options?.onEnd?.();
        return false;
      }
      voices = window.speechSynthesis.getVoices();
    }

    const picked = pickSpeechSynthesisVoice(voices, lang, gender);
    if (lang === 'fa' && !picked.voice) {
      options?.onEnd?.();
      return false;
    }

    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (activeAssistantEndTimer !== null) {
          clearTimeout(activeAssistantEndTimer);
          activeAssistantEndTimer = null;
        }
        options?.onEnd?.();
        resolve(ok);
      };

      const utterance = new SpeechSynthesisUtterance(cleanText);
      if (picked.voice) {
        utterance.voice = picked.voice;
        utterance.lang = picked.voice.lang || (lang === 'en' ? 'en-US' : 'fa-IR');
      } else {
        utterance.lang = lang === 'en' ? 'en-US' : 'fa-IR';
      }

      if (gender === 'male') {
        utterance.pitch = picked.matchedGender ? 1.08 : 0.96;
        utterance.rate = Math.max(0.85, rate);
      } else {
        utterance.pitch = picked.matchedGender ? 1.24 : 1.36;
        utterance.rate = Math.max(0.9, rate * 1.02);
      }

      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);

      const estMs = Math.max(3000, Math.min(18000, cleanText.length * 140 + 2000));
      activeAssistantEndTimer = window.setTimeout(() => finish(true), estMs);

      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    });
  } catch (e) {
    console.warn('Assistant TTS failed:', e);
    options?.onEnd?.();
    return false;
  }
};

export const speakReminderText = (
  title: string,
  category?: Category,
  rate = 1.0,
  lang: 'fa' | 'en' = 'fa',
  gender: TtsVoiceGender = 'female'
) => {
  let text = '';
  if (lang === 'en') {
    if (category) {
      const categoryLabel =
        category === 'work' ? 'Work' : category === 'family' ? 'Family' : 'General';
      text = `Reminder for ${categoryLabel}: ${title}`;
    } else {
      text = title;
    }
  } else {
    if (category) {
      const categoryLabel =
        category === 'work' ? 'کاری' : category === 'family' ? 'خانوادگی' : 'عمومی';
      text = `یادآورِ ${categoryLabel}: ${title}`;
    } else {
      text = title;
    }
  }

  speakAssistantQuestion(text, { language: lang, gender, rate }).catch(() => {});
};
