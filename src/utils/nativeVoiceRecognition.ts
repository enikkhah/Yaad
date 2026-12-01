import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { isNativeAndroidApp, markPermissionGranted } from './nativePermissions';

export interface NativeVoiceRecognitionResult {
  ok: boolean;
  transcript?: string;
  matches?: string[];
  cancelled?: boolean;
  unavailable?: boolean;
  permissionDenied?: boolean;
  error?: string;
}

/**
 * Checks whether browser Web Speech API (SpeechRecognition / webkitSpeechRecognition) is supported.
 */
export function hasWebSpeechRecognitionSupport(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as any;
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

/**
 * Ensures runtime microphone permission on Android APK when available.
 */
export async function ensureMicrophonePermissionForVoice(): Promise<boolean> {
  if (!isNativeAndroidApp()) return true;
  try {
    const check = (await LocalNotifications.checkPermissions()) as any;
    if (check?.microphone === 'granted') {
      markPermissionGranted('microphone');
      return true;
    }
    const req = await (LocalNotifications.requestPermissions as any)({
      permissions: ['microphone'],
    });
    if (req?.microphone === 'granted') {
      markPermissionGranted('microphone');
      return true;
    }
  } catch {
    // Allow RecognizerIntent to handle system speech UI permission cleanly if needed
  }
  return false;
}

/**
 * Launches Android's built-in RecognizerIntent via the patched Capacitor LocalNotifications plugin.
 * Works inside Capacitor Android WebView where Web SpeechRecognition is unsupported.
 */
export async function startNativeAndroidVoiceRecognition(
  language: 'fa' | 'en' = 'fa',
  prompt?: string
): Promise<NativeVoiceRecognitionResult> {
  if (!isNativeAndroidApp()) {
    return { ok: false, unavailable: true, error: 'Not running inside native Android app' };
  }

  try {
    const plugin = (Capacitor as any)?.Plugins?.LocalNotifications;
    if (!plugin || typeof plugin.startVoiceRecognition !== 'function') {
      return {
        ok: false,
        unavailable: true,
        error: 'Native speech recognition bridge is not available in this build',
      };
    }

    await ensureMicrophonePermissionForVoice();

    const langTag = language === 'en' ? 'en-US' : 'fa-IR';
    const defaultPrompt =
      language === 'en'
        ? 'Speak your reminder, place, occasion, or idea...'
        : 'جمله خود را بگویید (یادآور، مکان، مناسبت یا ایده)...';

    const result = await plugin.startVoiceRecognition({
      language: langTag,
      prompt: prompt || defaultPrompt,
    });

    if (result && result.ok && typeof result.transcript === 'string' && result.transcript.trim()) {
      return {
        ok: true,
        transcript: result.transcript.trim(),
        matches: Array.isArray(result.matches) ? result.matches : [result.transcript.trim()],
      };
    }

    return {
      ok: false,
      cancelled: Boolean(result?.cancelled),
      unavailable: Boolean(result?.unavailable),
      error: result?.error,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Native voice recognition failed',
    };
  }
}

export async function speakWithNativeAndroidTts(params: {
  text: string;
  language: 'fa' | 'en';
  gender: 'female' | 'male';
  rate?: number;
}): Promise<boolean> {
  if (!isNativeAndroidApp()) return false;
  try {
    const plugin = (Capacitor as any)?.Plugins?.LocalNotifications;
    if (!plugin || typeof plugin.speakAssistantPrompt !== 'function') {
      return false;
    }
    const res = await plugin.speakAssistantPrompt({
      text: params.text,
      language: params.language === 'en' ? 'en-US' : 'fa-IR',
      gender: params.gender,
      rate: params.rate ?? 1.0,
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function stopNativeAndroidTts(): Promise<void> {
  if (!isNativeAndroidApp()) return;
  try {
    const plugin = (Capacitor as any)?.Plugins?.LocalNotifications;
    if (plugin && typeof plugin.stopAssistantSpeech === 'function') {
      await plugin.stopAssistantSpeech();
    }
  } catch {
    // ignore
  }
}

