import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bell,
  Cake,
  Check,
  Edit3,
  Lightbulb,
  Loader2,
  MapPin,
  Mic,
  MicOff,
  Navigation,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Category, GeofenceTriggerType, SavedLocation, TtsVoiceGender } from '../types';
import { AppLanguage } from '../utils/i18n';
import {
  formatJalaliFull,
  getDaysInGregorianMonth,
  getDaysInJalaliMonth,
  getGregorianComponents,
  getJalaliComponents,
  GREGORIAN_MONTHS,
  PERSIAN_MONTHS,
  toPersianDigits,
} from '../utils/jalali';
import { OCCASION_TYPES } from '../utils/occasionUtils';
import { ProBadge } from './ProBadge';
import { ProFeatureId } from '../utils/proEntitlement';
import { isNativeAndroidApp, openAndroidSettings } from '../utils/nativePermissions';
import { saveLastKnownPosition } from '../utils/geofenceManager';
import {
  hasWebSpeechRecognitionSupport,
  startNativeAndroidVoiceRecognition,
} from '../utils/nativeVoiceRecognition';
import { speakAssistantQuestion, stopAssistantSpeech } from '../utils/audio';
import { appendWithoutDuplicate, safeAbortSpeechRecognition } from '../utils/speechDeduplication';
import {
  analyzeVoiceTranscriptHybrid,
  applyQuickOptionToDraft,
  buildMissingFieldsAndQuestions,
  VoiceAssistantIntent,
  VoiceConversationTurn,
  VoiceIntentDraft,
  VoiceQuickOption,
} from '../utils/voiceAssistantNlu';

interface VoiceAssistantModalProps {
  isOpen: boolean;
  onClose: () => void;
  language: AppLanguage;
  savedLocations: SavedLocation[];
  hasProAccess: boolean;
  ttsVoiceGender?: TtsVoiceGender;
  ttsVoiceRate?: number;
  onRequirePro: (feature: ProFeatureId) => void;
  onSaveDirect: (draft: VoiceIntentDraft) => void;
  onOpenFullForm: (draft: VoiceIntentDraft) => void;
}

interface SpeechWindow extends Window {
  SpeechRecognition?: any;
  webkitSpeechRecognition?: any;
}

const RADIUS_PRESETS = [50, 100, 150, 250, 500];

export const VoiceAssistantModal: React.FC<VoiceAssistantModalProps> = ({
  isOpen,
  onClose,
  language,
  savedLocations,
  hasProAccess,
  ttsVoiceGender = 'female',
  ttsVoiceRate = 0.95,
  onRequirePro,
  onSaveDirect,
  onOpenFullForm,
}) => {
  const isEn = language === 'en';
  const langCode: 'fa' | 'en' = isEn ? 'en' : 'fa';

  const [transcriptInput, setTranscriptInput] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [draft, setDraft] = useState<VoiceIntentDraft | null>(null);
  const [conversationHistory, setConversationHistory] = useState<VoiceConversationTurn[]>([]);
  const [isAssistantSpeaking, setIsAssistantSpeaking] = useState(false);
  const [isSpeechMuted, setIsSpeechMuted] = useState(false);

  // Follow-up occasion date mini-selector state
  const currentCalNow = isEn ? getGregorianComponents(Date.now()) : getJalaliComponents(Date.now());
  const [occMonthPick, setOccMonthPick] = useState<number>(currentCalNow.month);
  const [occDayPick, setOccDayPick] = useState<number>(currentCalNow.day);

  // GPS acquisition state for location intent
  const [isLocatingGps, setIsLocatingGps] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [isGpsOff, setIsGpsOff] = useState(false);

  // Virtual keyboard height tracking
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);

  // Web Speech API refs
  const recognitionRef = useRef<any>(null);
  const shouldKeepListeningRef = useRef(false);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processedFinalIndicesRef = useRef<Set<number>>(new Set());
  const lastFinalChunkRef = useRef('');
  const transcriptLatestRef = useRef('');
  const captureModeRef = useRef<'initial' | 'followup'>('initial');
  const draftRef = useRef<VoiceIntentDraft | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastSpokenQuestionKeyRef = useRef<string>('');

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return;
    const handleResize = () => {
      if (window.visualViewport) {
        setViewportHeight(window.visualViewport.height);
      }
    };
    window.visualViewport.addEventListener('resize', handleResize);
    window.visualViewport.addEventListener('scroll', handleResize);
    handleResize();
    return () => {
      window.visualViewport?.removeEventListener('resize', handleResize);
      window.visualViewport?.removeEventListener('scroll', handleResize);
    };
  }, []);

  const stopAllListening = () => {
    shouldKeepListeningRef.current = false;
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    safeAbortSpeechRecognition(recognitionRef.current);
    recognitionRef.current = null;
    setIsListening(false);
    setInterimTranscript('');
    stopAssistantSpeech();
    setIsAssistantSpeaking(false);
  };

  useEffect(() => {
    const handleForceStop = () => stopAllListening();
    window.addEventListener('yaad:stop-all-microphones', handleForceStop);
    return () => {
      window.removeEventListener('yaad:stop-all-microphones', handleForceStop);
      stopAllListening();
    };
  }, []);

  const acquireCurrentGps = (targetDraft?: VoiceIntentDraft | null) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError(
        isEn ? 'GPS is not supported on this device.' : 'مرورگر یا دستگاه شما از GPS پشتیبانی نمی‌کند.'
      );
      return;
    }

    setIsLocatingGps(true);
    setGpsError(null);
    setIsGpsOff(false);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const acc = Math.round(position.coords.accuracy);

        saveLastKnownPosition({
          latitude: lat,
          longitude: lng,
          accuracy: acc,
          timestamp: Date.now(),
        });

        setIsLocatingGps(false);
        setDraft((prev) => {
          const base = targetDraft || prev;
          if (!base) return prev;
          const updated: VoiceIntentDraft = {
            ...base,
            location: {
              ...base.location,
              useCurrentGps: true,
              latitude: lat,
              longitude: lng,
              accuracy: acc,
            },
          };
          return buildMissingFieldsAndQuestions(updated, langCode, savedLocations);
        });
      },
      (err) => {
        setIsLocatingGps(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError(
            isEn
              ? 'Location permission denied. Enable it in settings.'
              : 'دسترسی به موقعیت مکانی مسدود است. لطفاً مجوز GPS را فعال کنید.'
          );
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setIsGpsOff(true);
          setGpsError(
            isEn
              ? 'Device GPS is turned off. Please turn on Location.'
              : 'مکان‌یاب (GPS) گوشی خاموش است. لطفاً آن را روشن کنید.'
          );
        } else {
          setGpsError(
            isEn ? 'Could not acquire GPS signal. Try again.' : 'دریافت سیگنال GPS ناموفق بود. دوباره تلاش کنید.'
          );
        }
      },
      { enableHighAccuracy: true, timeout: 14000, maximumAge: 5000 }
    );
  };

  const runAnalysis = async (text: string, isFollowUp: boolean) => {
    const cleaned = text.trim();
    if (!cleaned) return;

    setIsAnalyzing(true);
    setVoiceError(null);

    const activeDraft = isFollowUp ? draftRef.current : null;
    const nextHistory: VoiceConversationTurn[] = isFollowUp
      ? [...conversationHistory, { role: 'user', text: cleaned }]
      : [{ role: 'user', text: cleaned }];

    try {
      const result = await analyzeVoiceTranscriptHybrid({
        transcript: cleaned,
        language: langCode,
        savedLocations,
        currentDraft: activeDraft,
        conversationHistory: nextHistory,
      });

      const updatedHistory = result.followUpQuestion
        ? [...nextHistory, { role: 'assistant' as const, text: result.followUpQuestion }]
        : nextHistory;

      setConversationHistory(updatedHistory);
      setDraft(result);

      if (result.intent === 'occasion') {
        if (result.occasion.solarMonth) setOccMonthPick(result.occasion.solarMonth);
        if (result.occasion.solarDay) setOccDayPick(result.occasion.solarDay);
      }

      if (
        result.intent === 'location' &&
        (result.location.latitude == null || result.location.longitude == null)
      ) {
        acquireCurrentGps(result);
      }
    } catch {
      setVoiceError(
        isEn
          ? 'Could not process that phrase. You can edit the text below.'
          : 'پردازش متن با مشکل مواجه شد. می‌توانید متن را ویرایش کرده و دوباره بررسی کنید.'
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  const startVoiceCapture = async (mode: 'initial' | 'followup') => {
    stopAllListening();
    captureModeRef.current = mode;
    setVoiceError(null);
    setInterimTranscript('');

    if (mode === 'initial') {
      transcriptLatestRef.current = '';
    }

    // 1. Native Android APK RecognizerIntent path
    if (isNativeAndroidApp()) {
      setIsListening(true);
      const prompt =
        mode === 'followup' && draftRef.current?.followUpQuestion
          ? draftRef.current.followUpQuestion
          : isEn
          ? 'Speak your reminder, place, occasion, or idea...'
          : 'جمله خود را بگویید (یادآور، مکان، مناسبت یا ایده)...';

      const nativeRes = await startNativeAndroidVoiceRecognition(langCode, prompt);
      setIsListening(false);

      if (nativeRes.ok && nativeRes.transcript) {
        const spoken = nativeRes.transcript.trim();
        if (mode === 'initial') {
          setTranscriptInput(spoken);
          transcriptLatestRef.current = spoken;
        }
        await runAnalysis(spoken, mode === 'followup');
        return;
      }

      if (nativeRes.unavailable) {
        setVoiceError(
          isEn
            ? 'Voice service unavailable on this device. Please type below.'
            : 'سرویس تشخیص گفتار گوگل روی این دستگاه فعال نیست؛ می‌توانید متن را تایپ کنید.'
        );
        setTimeout(() => inputRef.current?.focus(), 60);
      } else if (!nativeRes.cancelled && nativeRes.error) {
        setVoiceError(
          isEn
            ? 'Did not catch that. Tap mic or type below.'
            : 'صدایی دریافت نشد. دوباره میکروفون را بزنید یا بنویسید.'
        );
      }
      return;
    }

    // 2. Web / PWA SpeechRecognition path
    if (!hasWebSpeechRecognitionSupport()) {
      setVoiceError(
        isEn
          ? 'Browser voice input is unavailable here. Type your request below.'
          : 'ورودی صوتی مستقیم در این مرورگر فعال نیست؛ جمله خود را در کادر زیر بنویسید.'
      );
      setTimeout(() => inputRef.current?.focus(), 60);
      return;
    }

    const SpeechRecognition =
      (window as SpeechWindow).SpeechRecognition || (window as SpeechWindow).webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    try {
      shouldKeepListeningRef.current = true;
      processedFinalIndicesRef.current.clear();
      lastFinalChunkRef.current = '';
      let capturedText = '';

      const finalizeSpeechAndAnalyze = () => {
        const finalSpoken = capturedText.trim();
        stopAllListening();
        if (finalSpoken) {
          if (mode === 'initial') {
            setTranscriptInput(finalSpoken);
          }
          runAnalysis(finalSpoken, mode === 'followup');
        }
      };

      const resetSilenceTimer = (ms = 2400) => {
        if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = setTimeout(() => {
          finalizeSpeechAndAnalyze();
        }, ms);
      };

      const recognition = new SpeechRecognition();
      recognition.lang = isEn ? 'en-US' : 'fa-IR';
      recognition.continuous = true;
      recognition.interimResults = true;

      recognition.onstart = () => {
        setIsListening(true);
        resetSilenceTimer(6000);
      };

      recognition.onresult = (event: any) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const res = event.results[i];
          if (res.isFinal) {
            if (!processedFinalIndicesRef.current.has(i)) {
              processedFinalIndicesRef.current.add(i);
              const chunk = res[0]?.transcript?.trim();
              if (chunk && chunk !== lastFinalChunkRef.current) {
                lastFinalChunkRef.current = chunk;
                capturedText = appendWithoutDuplicate(capturedText, chunk);
                if (mode === 'initial') {
                  transcriptLatestRef.current = capturedText;
                  setTranscriptInput(capturedText);
                }
              }
            }
          } else {
            interim += res[0]?.transcript || '';
          }
        }
        setInterimTranscript(interim.trim());
        resetSilenceTimer(1900);
      };

      recognition.onerror = (ev: any) => {
        const errCode = ev?.error;
        stopAllListening();
        if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
          setVoiceError(
            isEn
              ? 'Microphone permission is blocked. Allow microphone access or type below.'
              : 'دسترسی میکروفون مسدود است. مجوز میکروفون را بدهید یا متن را تایپ کنید.'
          );
        } else if (errCode !== 'aborted' && errCode !== 'no-speech') {
          setVoiceError(
            isEn
              ? 'Voice capture interrupted. Tap the mic to retry or type below.'
              : 'دریافت صدا متوقف شد. دوباره میکروفون را بزنید یا بنویسید.'
          );
        }
      };

      recognition.onend = () => {
        if (shouldKeepListeningRef.current) {
          finalizeSpeechAndAnalyze();
        } else {
          setIsListening(false);
          setInterimTranscript('');
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      stopAllListening();
      setVoiceError(
        isEn ? 'Could not start microphone. Type your request below.' : 'خطا در شروع میکروفون. متن را در کادر زیر وارد کنید.'
      );
    }
  };

  // Reset & auto-listen on modal open
  useEffect(() => {
    if (!isOpen) {
      stopAllListening();
      lastSpokenQuestionKeyRef.current = '';
      return;
    }
    setTranscriptInput('');
    setInterimTranscript('');
    setDraft(null);
    setConversationHistory([]);
    setVoiceError(null);
    setGpsError(null);
    setIsGpsOff(false);
    setIsAnalyzing(false);
    setIsAssistantSpeaking(false);
    lastSpokenQuestionKeyRef.current = '';

    const timer = setTimeout(() => {
      startVoiceCapture('initial');
    }, 180);

    return () => {
      clearTimeout(timer);
      stopAllListening();
    };
  }, [isOpen]);

  // Speak follow-up questions aloud when missing information is requested
  useEffect(() => {
    if (!isOpen || isSpeechMuted || isListening || isAnalyzing) return;
    if (!draft?.needsMoreInfo || !draft.followUpQuestion) return;

    const questionKey = `${draft.intent}:${draft.followUpQuestion}`;
    if (lastSpokenQuestionKeyRef.current === questionKey) return;
    lastSpokenQuestionKeyRef.current = questionKey;

    speakAssistantQuestion(draft.followUpQuestion, {
      language: langCode,
      gender: ttsVoiceGender,
      rate: ttsVoiceRate,
      onStart: () => setIsAssistantSpeaking(true),
      onEnd: () => setIsAssistantSpeaking(false),
    }).catch(() => {
      setIsAssistantSpeaking(false);
    });
  }, [
    isOpen,
    isSpeechMuted,
    isListening,
    isAnalyzing,
    draft?.intent,
    draft?.needsMoreInfo,
    draft?.followUpQuestion,
    langCode,
    ttsVoiceGender,
    ttsVoiceRate,
  ]);

  const handleIntentSwitch = (nextIntent: VoiceAssistantIntent) => {
    if (!draft) {
      // Create an empty draft for this intent if user selects manually before speaking
      runAnalysis(
        transcriptInput.trim() ||
          (nextIntent === 'reminder'
            ? isEn
              ? 'Reminder'
              : 'یادآور جدید'
            : nextIntent === 'location'
            ? isEn
              ? 'Save current place'
              : 'ذخیره این مکان'
            : nextIntent === 'occasion'
            ? isEn
              ? 'Birthday'
              : 'مناسبت جدید'
            : isEn
            ? 'New idea'
            : 'ایده جدید'),
        false
      ).then(() => {
        setDraft((prev) =>
          prev ? buildMissingFieldsAndQuestions({ ...prev, intent: nextIntent }, langCode, savedLocations) : prev
        );
      });
      return;
    }

    const updated = buildMissingFieldsAndQuestions({ ...draft, intent: nextIntent }, langCode, savedLocations);
    setDraft(updated);

    if (
      nextIntent === 'location' &&
      (updated.location.latitude == null || updated.location.longitude == null)
    ) {
      acquireCurrentGps(updated);
    }
  };

  const handleQuickOptionClick = (opt: VoiceQuickOption) => {
    if (!draft) return;
    if (opt.patch?.useCurrentGps || opt.id === 'fetch_gps') {
      acquireCurrentGps(draft);
      return;
    }
    if (opt.replyText) {
      runAnalysis(opt.replyText, true);
      return;
    }
    const updated = applyQuickOptionToDraft(draft, opt, langCode, savedLocations);
    setDraft(updated);
    if (
      updated.intent === 'location' &&
      (updated.location.latitude == null || updated.location.longitude == null)
    ) {
      acquireCurrentGps(updated);
    }
  };

  const handleApplyOccasionDate = () => {
    if (!draft) return;
    const maxDays = isEn
      ? getDaysInGregorianMonth(currentCalNow.year, occMonthPick)
      : getDaysInJalaliMonth(currentCalNow.year, occMonthPick);
    const safeDay = Math.min(occDayPick, maxDays);
    const updated: VoiceIntentDraft = {
      ...draft,
      occasion: {
        ...draft.occasion,
        calendar: isEn ? 'gregorian' : 'jalali',
        solarMonth: occMonthPick,
        solarDay: safeDay,
      },
    };
    setDraft(buildMissingFieldsAndQuestions(updated, langCode, savedLocations));
  };

  const checkProGateForDraft = (targetDraft: VoiceIntentDraft): boolean => {
    if (hasProAccess) return true;
    if (targetDraft.intent === 'location') {
      onRequirePro('locations');
      return false;
    }
    if (targetDraft.intent === 'occasion') {
      onRequirePro('occasions');
      return false;
    }
    if (targetDraft.intent === 'reminder' && targetDraft.reminder.matchedSavedLocationId) {
      onRequirePro('geofence');
      return false;
    }
    return true;
  };

  const handleSaveClick = () => {
    if (!draft) {
      if (transcriptInput.trim()) {
        runAnalysis(transcriptInput, false);
      }
      return;
    }
    if (draft.intent === 'unknown' || draft.needsMoreInfo) {
      return;
    }
    if (!checkProGateForDraft(draft)) return;
    stopAllListening();
    onSaveDirect(draft);
    onClose();
  };

  const handleOpenFullFormClick = () => {
    if (!draft) return;
    if (
      (draft.intent === 'location' || draft.intent === 'occasion') &&
      !checkProGateForDraft(draft)
    ) {
      return;
    }
    stopAllListening();
    onOpenFullForm(draft);
    onClose();
  };

  const formatPreviewDateTime = (ts: number): string => {
    if (isEn) {
      return new Date(ts).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    }
    return formatJalaliFull(ts);
  };

  const getMonthLabel = (m: number): string => {
    if (isEn) return GREGORIAN_MONTHS[m - 1] || String(m);
    return PERSIAN_MONTHS[m - 1] || String(m);
  };

  const maxOccDays = isEn
    ? getDaysInGregorianMonth(currentCalNow.year, occMonthPick)
    : getDaysInJalaliMonth(currentCalNow.year, occMonthPick);

  const canSubmitDirect = Boolean(
    draft && draft.intent !== 'unknown' && !draft.needsMoreInfo && !isAnalyzing
  );

  const intentButtons: Array<{
    id: Exclude<VoiceAssistantIntent, 'unknown'>;
    label: string;
    icon: React.ReactNode;
    proLocked: boolean;
  }> = [
    {
      id: 'reminder',
      label: isEn ? 'Reminder' : 'یادآور',
      icon: <Bell className="w-4 h-4" />,
      proLocked: false,
    },
    {
      id: 'location',
      label: isEn ? 'Place' : 'مکان',
      icon: <MapPin className="w-4 h-4" />,
      proLocked: !hasProAccess,
    },
    {
      id: 'occasion',
      label: isEn ? 'Occasion' : 'مناسبت',
      icon: <Cake className="w-4 h-4" />,
      proLocked: !hasProAccess,
    },
    {
      id: 'idea',
      label: isEn ? 'Idea' : 'ایده',
      icon: <Lightbulb className="w-4 h-4" />,
      proLocked: false,
    },
  ];

  const categories: Array<{ id: Category; label: string }> = [
    { id: 'work', label: isEn ? 'Work' : 'کار' },
    { id: 'family', label: isEn ? 'Family' : 'خانواده' },
    { id: 'other', label: isEn ? 'Other' : 'سایر' },
  ];

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: 'easeOut' }}
          className="fixed inset-0 z-50 flex flex-col justify-end sm:justify-center items-center p-0 sm:p-4 bg-black/75 overflow-hidden"
          style={{ height: viewportHeight ? `${viewportHeight}px` : '100dvh', willChange: 'opacity' }}
          dir={isEn ? 'ltr' : 'rtl'}
          onClick={() => {
            stopAllListening();
            onClose();
          }}
        >
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 14, scale: 0.985 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="bg-stone-900 border border-stone-800 rounded-t-3xl sm:rounded-3xl w-full max-w-xl shadow-2xl overflow-hidden flex flex-col"
            style={{
              maxHeight: viewportHeight ? `${viewportHeight}px` : '92dvh',
              willChange: 'transform, opacity',
            }}
          >
            {/* Mobile drag handle */}
            <div className="pt-2 pb-0.5 flex justify-center sm:hidden bg-stone-950 shrink-0">
              <div className="w-10 h-1 rounded-full bg-stone-700" />
            </div>

            {/* Header */}
            <div className="px-4 sm:px-6 py-3 border-b border-stone-800 flex items-center justify-between bg-stone-950 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-400 border border-indigo-500/30">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base sm:text-lg font-bold text-white leading-tight">
                    {isEn ? 'Smart Voice Assistant' : 'ثبت هوشمند صوتی'}
                  </h2>
                  <p className="text-xs text-stone-400">
                    {isEn
                      ? 'Speak naturally for reminders, places, occasions, or ideas'
                      : 'جمله‌تان را بگویید تا یادآور، مکان، مناسبت یا ایده تشخیص داده شود'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (isSpeechMuted) {
                      setIsSpeechMuted(false);
                      lastSpokenQuestionKeyRef.current = '';
                    } else {
                      setIsSpeechMuted(true);
                      stopAssistantSpeech();
                      setIsAssistantSpeaking(false);
                    }
                  }}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                    isSpeechMuted
                      ? 'text-stone-500 hover:text-stone-300 hover:bg-stone-800'
                      : 'text-indigo-300 hover:text-indigo-200 hover:bg-indigo-500/15'
                  }`}
                  title={
                    isSpeechMuted
                      ? isEn
                        ? 'Unmute Assistant Voice'
                        : 'فعال‌سازی صدای دستیار'
                      : isEn
                      ? 'Mute Assistant Voice'
                      : 'بی‌صدا کردن دستیار'
                  }
                  aria-label={
                    isSpeechMuted
                      ? isEn
                        ? 'Unmute Assistant Voice'
                        : 'فعال‌سازی صدای دستیار'
                      : isEn
                      ? 'Mute Assistant Voice'
                      : 'بی‌صدا کردن دستیار'
                  }
                >
                  {isSpeechMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopAllListening();
                    onClose();
                  }}
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-stone-400 hover:text-white hover:bg-stone-800 transition-colors cursor-pointer"
                  aria-label={isEn ? 'Close' : 'بستن'}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
              {/* Voice Capture & Transcript Box */}
              <div className="bg-stone-950/90 border border-stone-800 rounded-2xl p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (isListening) {
                        const textNow = transcriptInput.trim();
                        stopAllListening();
                        if (textNow) runAnalysis(textNow, false);
                      } else {
                        startVoiceCapture(draft?.needsMoreInfo ? 'followup' : 'initial');
                      }
                    }}
                    className={`min-h-[48px] px-4 rounded-xl flex items-center gap-2.5 font-bold text-sm transition-all cursor-pointer active:scale-95 border ${
                      isListening
                        ? 'bg-rose-500/15 border-rose-500/50 text-rose-300'
                        : 'bg-indigo-500/15 border-indigo-500/40 text-indigo-300 hover:bg-indigo-500/25'
                    }`}
                  >
                    {isListening ? (
                      <>
                        <span className="relative flex h-3 w-3">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-3 w-3 bg-rose-500" />
                        </span>
                        <MicOff className="w-4 h-4" />
                        <span>{isEn ? 'Stop Listening' : 'توقف شنود'}</span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-4 h-4" />
                        <span>
                          {draft
                            ? draft.needsMoreInfo
                              ? isEn
                                ? 'Reply by Voice'
                                : 'پاسخ با صدا'
                              : isEn
                              ? 'Speak Again'
                              : 'ضبط مجدد صدا'
                            : isEn
                            ? 'Tap to Speak'
                            : 'شروع ضبط صدا'}
                        </span>
                      </>
                    )}
                  </button>

                  {isAnalyzing ? (
                    <div className="flex items-center gap-2 text-xs text-indigo-300 font-semibold">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{isEn ? 'Analyzing...' : 'در حال تحلیل...'}</span>
                    </div>
                  ) : draft ? (
                    <span className="text-[11px] font-medium text-stone-400 flex items-center gap-1">
                      <Volume2 className="w-3.5 h-3.5 text-indigo-400" />
                      {draft.engineUsed === 'gemini'
                        ? isEn
                          ? 'Cloud AI'
                          : 'هوش مصنوعی ابری'
                        : isEn
                        ? 'Offline NLU'
                        : 'تحلیل آفلاین دستگاه'}
                    </span>
                  ) : null}
                </div>

                {/* Live interim indicator */}
                {interimTranscript && (
                  <p className="text-xs text-indigo-300/90 px-1 italic truncate">
                    {interimTranscript}...
                  </p>
                )}

                {/* Editable transcript / text input */}
                <div className="flex items-center gap-2">
                  <input
                    ref={inputRef}
                    type="text"
                    value={transcriptInput}
                    onChange={(e) => setTranscriptInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && transcriptInput.trim()) {
                        e.preventDefault();
                        runAnalysis(transcriptInput, false);
                      }
                    }}
                    placeholder={
                      isEn
                        ? 'e.g. "Remind me to buy bread at 6 PM"'
                        : 'مثلاً: «فردا ساعت ۱۰ به علی زنگ بزنم» یا «تولد مریم ۲۵ اردیبهشت»'
                    }
                    className="flex-1 min-h-[44px] bg-stone-900 border border-stone-800 focus:border-indigo-500 rounded-xl px-3 py-2 text-sm text-white placeholder-stone-500 outline-none transition-colors"
                  />
                  <button
                    type="button"
                    disabled={!transcriptInput.trim() || isAnalyzing}
                    onClick={() => runAnalysis(transcriptInput, false)}
                    className="min-w-[44px] min-h-[44px] px-3 rounded-xl bg-stone-800 hover:bg-stone-700 disabled:opacity-40 text-stone-200 flex items-center justify-center transition-colors cursor-pointer"
                    title={isEn ? 'Analyze Text' : 'تحلیل متن'}
                    aria-label={isEn ? 'Analyze Text' : 'تحلیل متن'}
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>

                {voiceError && (
                  <p className="text-xs text-amber-400 leading-relaxed">{voiceError}</p>
                )}
              </div>

              {/* 4-Way Intent Switcher */}
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-stone-400">
                  {isEn ? 'Detected Category' : 'بخش تشخیص داده‌شده'}
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {intentButtons.map((btn) => {
                    const isActive = draft?.intent === btn.id;
                    return (
                      <button
                        key={btn.id}
                        type="button"
                        onClick={() => handleIntentSwitch(btn.id)}
                        className={`min-h-[46px] px-2 py-2 rounded-xl border flex flex-col items-center justify-center gap-1 text-xs font-bold transition-all cursor-pointer active:scale-95 ${
                          isActive
                            ? 'bg-indigo-500/20 border-indigo-400 text-indigo-200 shadow-sm'
                            : 'bg-stone-950/70 border-stone-800 text-stone-300 hover:bg-stone-800'
                        }`}
                      >
                        <div className="flex items-center gap-1">
                          {btn.icon}
                          {btn.proLocked && <ProBadge locked />}
                        </div>
                        <span>{btn.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Missing Info Conversational Q&A Card */}
              {draft && draft.needsMoreInfo && (
                <div className="bg-amber-500/10 border border-amber-500/35 rounded-2xl p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="flex items-center gap-2 text-[11px] font-bold text-amber-300/80">
                        <span>
                          {ttsVoiceGender === 'male'
                            ? isEn
                              ? 'Male Assistant Voice'
                              : 'گوینده: صدای آقا'
                            : isEn
                            ? 'Female Assistant Voice'
                            : 'گوینده: صدای بانو'}
                        </span>
                        {isAssistantSpeaking && (
                          <span className="text-indigo-300 animate-pulse">
                            • {isEn ? 'Speaking...' : 'در حال خواندن سوال...'}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-bold text-amber-200 leading-relaxed">
                        {draft.followUpQuestion}
                      </p>
                    </div>

                    {draft.followUpQuestion && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isAssistantSpeaking) {
                            stopAssistantSpeech();
                            setIsAssistantSpeaking(false);
                            return;
                          }
                          lastSpokenQuestionKeyRef.current = `${draft.intent}:${draft.followUpQuestion}`;
                          speakAssistantQuestion(draft.followUpQuestion, {
                            language: langCode,
                            gender: ttsVoiceGender,
                            rate: ttsVoiceRate,
                            onStart: () => setIsAssistantSpeaking(true),
                            onEnd: () => setIsAssistantSpeaking(false),
                          }).catch(() => {
                            setIsAssistantSpeaking(false);
                          });
                        }}
                        className={`min-h-[40px] px-3 rounded-xl border text-xs font-bold flex items-center gap-1.5 shrink-0 transition-all cursor-pointer active:scale-95 ${
                          isAssistantSpeaking
                            ? 'bg-indigo-500 text-white border-indigo-400 animate-pulse'
                            : 'bg-stone-900/90 hover:bg-stone-800 text-amber-200 border-amber-500/40'
                        }`}
                        aria-label={isAssistantSpeaking ? (isEn ? 'Stop Voice' : 'توقف صدا') : isEn ? 'Read Question Aloud' : 'پخش صوتی سوال'}
                      >
                        {isAssistantSpeaking ? (
                          <>
                            <Square className="w-3 h-3 fill-current" />
                            <span>{isEn ? 'Stop' : 'توقف'}</span>
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3.5 h-3.5" />
                            <span>{isEn ? 'Speak' : 'پخش سوال'}</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {/* Quick-tap options */}
                  {draft.quickOptions.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {draft.quickOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleQuickOptionClick(opt)}
                          className="min-h-[44px] px-3.5 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 border border-amber-500/40 text-xs sm:text-sm font-bold text-stone-100 transition-all cursor-pointer active:scale-95"
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Special Month/Day Picker when occasion date is missing */}
                  {draft.intent === 'occasion' &&
                    draft.missingFields.includes('occasion_date') && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <select
                          value={occMonthPick}
                          onChange={(e) => setOccMonthPick(Number(e.target.value))}
                          className="min-h-[44px] bg-stone-900 border border-stone-700 rounded-xl px-3 text-sm text-white outline-none"
                          aria-label={isEn ? 'Month' : 'ماه'}
                        >
                          {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => (
                            <option key={m} value={m}>
                              {getMonthLabel(m)}
                            </option>
                          ))}
                        </select>

                        <select
                          value={Math.min(occDayPick, maxOccDays)}
                          onChange={(e) => setOccDayPick(Number(e.target.value))}
                          className="min-h-[44px] bg-stone-900 border border-stone-700 rounded-xl px-3 text-sm text-white tabular-nums outline-none"
                          aria-label={isEn ? 'Day' : 'روز'}
                        >
                          {Array.from({ length: maxOccDays }, (_, idx) => idx + 1).map((d) => (
                            <option key={d} value={d}>
                              {isEn ? d : toPersianDigits(d)}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={handleApplyOccasionDate}
                          className="min-h-[44px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-stone-950 font-bold text-xs sm:text-sm transition-colors cursor-pointer"
                        >
                          {isEn ? 'Apply Date' : 'تایید تاریخ'}
                        </button>
                      </div>
                    )}

                  {/* Quick reply by voice / text */}
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => startVoiceCapture('followup')}
                      className="min-h-[44px] px-3.5 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/40 text-indigo-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer active:scale-95"
                    >
                      <Mic className="w-4 h-4" />
                      <span>{isEn ? 'Answer by Voice' : 'پاسخ با صدا'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Editable Pre-Save Preview Card */}
              {draft && draft.intent !== 'unknown' && (
                <div className="bg-stone-950/90 border border-stone-800 rounded-2xl p-4 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-stone-400 uppercase tracking-wide">
                      {isEn ? 'Pre-Save Preview' : 'پیش‌نمایش پیش از ثبت'}
                    </span>
                    {draft.intent === 'reminder' && draft.reminder.matchedSavedLocationTitle && (
                      <span className="text-xs font-bold text-emerald-400 flex items-center gap-1">
                        <Navigation className="w-3.5 h-3.5" />
                        {draft.reminder.matchedSavedLocationTitle}
                      </span>
                    )}
                  </div>

                  {/* REMINDER PREVIEW */}
                  {draft.intent === 'reminder' && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs text-stone-400 mb-1">
                          {isEn ? 'Reminder Title' : 'عنوان یادآور'}
                        </label>
                        <input
                          type="text"
                          value={draft.reminder.title}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraft((prev) =>
                              prev
                                ? buildMissingFieldsAndQuestions(
                                    { ...prev, reminder: { ...prev.reminder, title: val } },
                                    langCode,
                                    savedLocations
                                  )
                                : prev
                            );
                          }}
                          className="w-full min-h-[44px] bg-stone-900 border border-stone-800 focus:border-indigo-500 rounded-xl px-3 text-sm font-bold text-white outline-none"
                        />
                      </div>

                      {draft.reminder.matchedSavedLocationId ? (
                        <div className="bg-stone-900 border border-stone-800 rounded-xl p-3 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-stone-300 font-semibold flex items-center gap-1.5">
                              <MapPin className="w-4 h-4 text-emerald-400" />
                              {isEn
                                ? `Location Alert: ${draft.reminder.matchedSavedLocationTitle}`
                                : `هشدار مکانی: ${draft.reminder.matchedSavedLocationTitle}`}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((prev) =>
                                  prev
                                    ? buildMissingFieldsAndQuestions(
                                        {
                                          ...prev,
                                          reminder: {
                                            ...prev.reminder,
                                            matchedSavedLocationId: undefined,
                                            matchedSavedLocationTitle: undefined,
                                          },
                                        },
                                        langCode,
                                        savedLocations
                                      )
                                    : prev
                                )
                              }
                              className="text-xs text-stone-400 hover:text-rose-400 underline cursor-pointer"
                            >
                              {isEn ? 'Remove place' : 'حذف مکان'}
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        reminder: {
                                          ...prev.reminder,
                                          triggerOn:
                                            prev.reminder.triggerOn === 'enter' ? 'exit' : 'enter',
                                        },
                                      }
                                    : prev
                                )
                              }
                              className="min-h-[38px] px-3 rounded-lg bg-stone-800 text-stone-200 font-semibold cursor-pointer"
                            >
                              {draft.reminder.triggerOn === 'enter'
                                ? isEn
                                  ? 'On Arrival'
                                  : 'هنگام ورود به محدوده'
                                : isEn
                                ? 'On Departure'
                                : 'هنگام خروج از محدوده'}
                            </button>
                            <span className="text-stone-400 tabular-nums">
                              {isEn
                                ? `Radius: ${draft.reminder.radius}m`
                                : `شعاع: ${toPersianDigits(draft.reminder.radius)} متر`}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between bg-stone-900 border border-stone-800 rounded-xl px-3 py-2.5 text-xs sm:text-sm">
                          <span className="text-stone-400">
                            {isEn ? 'Scheduled Time' : 'زمان یادآوری'}
                          </span>
                          <span className="font-bold text-indigo-300 tabular-nums">
                            {draft.reminder.hasExplicitDateTime
                              ? formatPreviewDateTime(draft.reminder.dueTimestamp)
                              : isEn
                              ? 'Not set yet'
                              : 'هنوز مشخص نشده'}
                          </span>
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        {categories.map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() =>
                              setDraft((prev) =>
                                prev
                                  ? { ...prev, reminder: { ...prev.reminder, category: cat.id } }
                                  : prev
                              )
                            }
                            className={`flex-1 min-h-[40px] rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                              draft.reminder.category === cat.id
                                ? 'bg-indigo-500/20 border-indigo-400 text-indigo-200'
                                : 'bg-stone-900 border-stone-800 text-stone-400 hover:text-stone-200'
                            }`}
                          >
                            {cat.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* LOCATION PREVIEW */}
                  {draft.intent === 'location' && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs text-stone-400 mb-1">
                          {isEn ? 'Place Name' : 'نام مکان'}
                        </label>
                        <input
                          type="text"
                          value={draft.location.title}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraft((prev) =>
                              prev
                                ? buildMissingFieldsAndQuestions(
                                    { ...prev, location: { ...prev.location, title: val } },
                                    langCode,
                                    savedLocations
                                  )
                                : prev
                            );
                          }}
                          placeholder={isEn ? 'e.g. Home, Office...' : 'مثلاً: خانه، شرکت، داروخانه...'}
                          className="w-full min-h-[44px] bg-stone-900 border border-stone-800 focus:border-indigo-500 rounded-xl px-3 text-sm font-bold text-white outline-none"
                        />
                      </div>

                      <div className="bg-stone-900 border border-stone-800 rounded-xl p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-stone-300 tabular-nums">
                            {isLocatingGps
                              ? isEn
                                ? 'Acquiring GPS coordinates...'
                                : 'در حال دریافت مختصات GPS...'
                              : draft.location.latitude != null && draft.location.longitude != null
                              ? `${draft.location.latitude.toFixed(5)}, ${draft.location.longitude.toFixed(5)}`
                              : isEn
                              ? 'GPS coordinates missing'
                              : 'مختصات GPS هنوز دریافت نشده'}
                          </span>
                          <button
                            type="button"
                            onClick={() => acquireCurrentGps(draft)}
                            disabled={isLocatingGps}
                            className="min-h-[38px] px-3 rounded-lg bg-stone-800 hover:bg-stone-700 text-indigo-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isLocatingGps ? 'animate-spin' : ''}`} />
                            <span>{isEn ? 'Refresh GPS' : 'دریافت GPS'}</span>
                          </button>
                        </div>
                        {gpsError && (
                          <div className="space-y-1.5">
                            <p className="text-xs text-rose-400">{gpsError}</p>
                            {isGpsOff && isNativeAndroidApp() && (
                              <button
                                type="button"
                                onClick={() => openAndroidSettings('location')}
                                className="text-xs font-bold text-amber-300 underline cursor-pointer"
                              >
                                {isEn ? 'Open Location Settings' : 'باز کردن تنظیمات مکان‌یاب گوشی'}
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Geofence quick config */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    location: {
                                      ...prev.location,
                                      enableGeofence: !prev.location.enableGeofence,
                                    },
                                  }
                                : prev
                            )
                          }
                          className={`min-h-[40px] px-3 rounded-xl text-xs font-bold border cursor-pointer ${
                            draft.location.enableGeofence
                              ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                              : 'bg-stone-900 border-stone-800 text-stone-400'
                          }`}
                        >
                          {draft.location.enableGeofence
                            ? isEn
                              ? 'Geofence Alert: ON'
                              : 'هشدار محدوده (حصار مکانی): روشن'
                            : isEn
                            ? 'Geofence Alert: OFF'
                            : 'هشدار محدوده: خاموش'}
                        </button>

                        {draft.location.enableGeofence && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        location: {
                                          ...prev.location,
                                          triggerOn:
                                            prev.location.triggerOn === 'enter'
                                              ? ('exit' as GeofenceTriggerType)
                                              : ('enter' as GeofenceTriggerType),
                                        },
                                      }
                                    : prev
                                )
                              }
                              className="min-h-[38px] px-2.5 rounded-lg bg-stone-800 text-stone-200 text-xs font-bold cursor-pointer"
                            >
                              {draft.location.triggerOn === 'enter'
                                ? isEn
                                  ? 'Enter'
                                  : 'ورود'
                                : isEn
                                ? 'Exit'
                                : 'خروج'}
                            </button>
                            <select
                              value={draft.location.radius}
                              onChange={(e) => {
                                const r = Number(e.target.value);
                                setDraft((prev) =>
                                  prev ? { ...prev, location: { ...prev.location, radius: r } } : prev
                                );
                              }}
                              className="min-h-[38px] bg-stone-900 border border-stone-800 rounded-lg px-2 text-xs text-white tabular-nums outline-none"
                            >
                              {RADIUS_PRESETS.map((r) => (
                                <option key={r} value={r}>
                                  {isEn ? `${r}m` : `${toPersianDigits(r)} متر`}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* OCCASION PREVIEW */}
                  {draft.intent === 'occasion' && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-xs text-stone-400 mb-1">
                            {isEn ? 'Occasion Title' : 'عنوان مناسبت'}
                          </label>
                          <input
                            type="text"
                            value={draft.occasion.title}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDraft((prev) =>
                                prev
                                  ? buildMissingFieldsAndQuestions(
                                      { ...prev, occasion: { ...prev.occasion, title: val } },
                                      langCode,
                                      savedLocations
                                    )
                                  : prev
                              );
                            }}
                            className="w-full min-h-[44px] bg-stone-900 border border-stone-800 focus:border-indigo-500 rounded-xl px-3 text-sm font-bold text-white outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-stone-400 mb-1">
                            {isEn ? 'Person Name (optional)' : 'نام شخص (اختیاری)'}
                          </label>
                          <input
                            type="text"
                            value={draft.occasion.personName}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDraft((prev) =>
                                prev
                                  ? { ...prev, occasion: { ...prev.occasion, personName: val } }
                                  : prev
                              );
                            }}
                            className="w-full min-h-[44px] bg-stone-900 border border-stone-800 focus:border-indigo-500 rounded-xl px-3 text-sm text-white outline-none"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 bg-stone-900 border border-stone-800 rounded-xl px-3 py-2.5 text-xs">
                        <span className="text-stone-300 font-semibold">
                          {OCCASION_TYPES.find((o) => o.type === draft.occasion.type)?.[
                            isEn ? 'labelEn' : 'labelFa'
                          ] || draft.occasion.type}
                        </span>
                        <span className="font-bold text-indigo-300 tabular-nums">
                          {draft.occasion.solarMonth && draft.occasion.solarDay
                            ? isEn
                              ? `${getMonthLabel(draft.occasion.solarMonth)} ${draft.occasion.solarDay}${
                                  draft.occasion.solarYear ? `, ${draft.occasion.solarYear}` : ''
                                }`
                              : `${toPersianDigits(draft.occasion.solarDay)} ${getMonthLabel(
                                  draft.occasion.solarMonth
                                )}${
                                  draft.occasion.solarYear
                                    ? ` ${toPersianDigits(draft.occasion.solarYear)}`
                                    : ''
                                }`
                            : isEn
                            ? 'Date needed'
                            : 'نیازمند انتخاب تاریخ'}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* IDEA PREVIEW */}
                  {draft.intent === 'idea' && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs text-stone-400 mb-1">
                          {isEn ? 'Idea Title' : 'عنوان ایده'}
                        </label>
                        <input
                          type="text"
                          value={draft.idea.title}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraft((prev) =>
                              prev
                                ? buildMissingFieldsAndQuestions(
                                    { ...prev, idea: { ...prev.idea, title: val } },
                                    langCode,
                                    savedLocations
                                  )
                                : prev
                            );
                          }}
                          className="w-full min-h-[44px] bg-stone-900 border border-stone-800 focus:border-indigo-500 rounded-xl px-3 text-sm font-bold text-white outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-stone-400 mb-1">
                          {isEn ? 'Details' : 'متن ایده'}
                        </label>
                        <textarea
                          rows={2}
                          value={draft.idea.content}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraft((prev) =>
                              prev
                                ? buildMissingFieldsAndQuestions(
                                    { ...prev, idea: { ...prev.idea, content: val } },
                                    langCode,
                                    savedLocations
                                  )
                                : prev
                            );
                          }}
                          className="w-full bg-stone-900 border border-stone-800 focus:border-indigo-500 rounded-xl px-3 py-2 text-sm text-white outline-none resize-none"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        {categories.map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() =>
                              setDraft((prev) =>
                                prev ? { ...prev, idea: { ...prev.idea, category: cat.id } } : prev
                              )
                            }
                            className={`flex-1 min-h-[40px] rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                              draft.idea.category === cat.id
                                ? 'bg-indigo-500/20 border-indigo-400 text-indigo-200'
                                : 'bg-stone-900 border-stone-800 text-stone-400 hover:text-stone-200'
                            }`}
                          >
                            {cat.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer Action Buttons */}
            <div className="px-4 sm:px-6 py-3.5 border-t border-stone-800 bg-stone-950 shrink-0 flex items-center gap-2.5 pb-safe">
              {draft && draft.intent !== 'unknown' && (
                <button
                  type="button"
                  onClick={handleOpenFullFormClick}
                  className="min-h-[48px] px-3.5 py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 border border-stone-700 text-stone-200 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Edit3 className="w-4 h-4" />
                  <span>{isEn ? 'Open Full Form' : 'باز کردن در فرم کامل'}</span>
                </button>
              )}

              <button
                type="button"
                disabled={!canSubmitDirect}
                onClick={handleSaveClick}
                className="flex-1 min-h-[48px] px-4 py-2.5 rounded-xl btn-brand-submit bg-[#FF8C00] hover:bg-[#FF9E1F] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-black flex items-center justify-center gap-2 shadow-lg shadow-[#FF8C00]/30 transition-all cursor-pointer active:scale-95"
              >
                <Check className="w-4.5 h-4.5 stroke-[2.6]" />
                <span>{isEn ? 'Save Now' : 'ثبت نهایی'}</span>
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
