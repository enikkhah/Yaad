import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Reminder, AppSettings, AppTheme } from '../types';
import { formatJalaliFull, formatJalaliTime, toPersianDigits } from '../utils/jalali';
import { getRecurrenceLabel } from '../utils/recurrence';
import { stopAlarmRinging, speakReminderText } from '../utils/audio';
import {
  triggerOutOfAppPersistentNotification,
  clearOutOfAppPersistentNotification,
  isAppCurrentlyInForeground,
} from '../utils/nativeLocalNotifications';
import {
  CheckCircle2,
  Clock,
  Briefcase,
  Heart,
  Tag,
  Repeat,
  Edit2,
  X,
  Minus,
  MapPin,
  Navigation,
  Volume2,
  VolumeX,
  Layers,
} from 'lucide-react';
import { openGoogleMapsDirections } from '../utils/geofenceManager';
import appIcon from '../assets/images/icon.png';

interface AlarmModalProps {
  reminder: Reminder | null;
  reminders?: Reminder[];
  settings?: AppSettings;
  onUpdateSettings?: (newSettings: Partial<AppSettings>) => void;
  onDismiss: () => void;
  onNoReactionTimeout?: (id: string) => void;
  onComplete: (id: string) => void;
  onCompleteAll?: (ids: string[]) => void;
  onPostpone: (id: string, minutes: number) => void;
  onPostponeAll?: (ids: string[], minutes: number) => void;
  onEdit?: (reminder: Reminder) => void;
  onMinimizedChange?: (minimized: boolean) => void;
}

interface CardThemePalette {
  cardBg: string;
  cardBorder: string;
  titleText: string;
  bodyText: string;
  mutedText: string;
  accentText: string;
  accentBg: string;
  doneBtn: string;
  secondaryBtn: string;
  editBtn: string;
  progressFill: string;
}

function getAlarmCardPalette(theme: AppTheme = 'dark-gold'): CardThemePalette {
  switch (theme) {
    case 'dark-slate':
      return {
        cardBg: 'bg-[#11223D]',
        cardBorder: 'border-[#FF8C00]/80',
        titleText: 'text-[#EFF6FF]',
        bodyText: 'text-[#BAE6FD]',
        mutedText: 'text-[#7DD3FC]/80',
        accentText: 'text-[#FF8C00]',
        accentBg: 'bg-[#FF8C00]/15 border-[#FF8C00]/45',
        doneBtn: 'btn-brand-submit bg-[#FF8C00] hover:bg-[#FF9E1F] text-white',
        secondaryBtn: 'bg-[#193154] hover:bg-[#22406B] text-[#EFF6FF] border-[#274875]',
        editBtn: 'bg-[#0E1F38] hover:bg-[#162D4F] text-[#38BDF8] border-[#0EA5E9]/60',
        progressFill: 'bg-[#FF8C00]',
      };
    case 'system': {
      const isLight =
        typeof document !== 'undefined' && !document.documentElement.classList.contains('dark');
      if (isLight) {
        return {
          cardBg: 'bg-white',
          cardBorder: 'border-[#FF8C00]/75',
          titleText: 'text-[#0F172A]',
          bodyText: 'text-[#334155]',
          mutedText: 'text-[#64748B]',
          accentText: 'text-[#FF8C00]',
          accentBg: 'bg-[#FF8C00]/10 border-[#FF8C00]/35',
          doneBtn: 'btn-brand-submit bg-[#FF8C00] hover:bg-[#FF9E1F] text-white',
          secondaryBtn: 'bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] border-[#CBD5E1]',
          editBtn: 'bg-[#F0FDFA] hover:bg-[#CCFBF1] text-[#0F766E] border-[#0D9488]/50',
          progressFill: 'bg-[#FF8C00]',
        };
      }
      return {
        cardBg: 'bg-[#1C2126]',
        cardBorder: 'border-[#FF8C00]/80',
        titleText: 'text-[#F1F5F9]',
        bodyText: 'text-[#CBD5E1]',
        mutedText: 'text-[#94A3B8]',
        accentText: 'text-[#FF8C00]',
        accentBg: 'bg-[#FF8C00]/15 border-[#FF8C00]/45',
        doneBtn: 'btn-brand-submit bg-[#FF8C00] hover:bg-[#FF9E1F] text-white',
        secondaryBtn: 'bg-[#252C33] hover:bg-[#2F3841] text-[#F1F5F9] border-[#333D47]',
        editBtn: 'bg-[#191E23] hover:bg-[#232A31] text-[#2DD4BF] border-[#14B8A6]/60',
        progressFill: 'bg-[#FF8C00]',
      };
    }
    case 'light-clean':
      return {
        cardBg: 'bg-white',
        cardBorder: 'border-[#FF8C00]/75',
        titleText: 'text-stone-900',
        bodyText: 'text-stone-700',
        mutedText: 'text-stone-500',
        accentText: 'text-[#FF8C00]',
        accentBg: 'bg-[#FF8C00]/10 border-[#FF8C00]/35',
        doneBtn: 'btn-brand-submit bg-[#FF8C00] hover:bg-[#FF9E1F] text-white',
        secondaryBtn: 'bg-stone-100 hover:bg-stone-200 text-stone-900 border-stone-300',
        editBtn: 'bg-teal-50 hover:bg-teal-100 text-teal-800 border-teal-600/50',
        progressFill: 'bg-[#FF8C00]',
      };
    case 'jade_warm_light':
      return {
        cardBg: 'bg-[#F7F6F0]',
        cardBorder: 'border-[#FF8C00]/75',
        titleText: 'text-[#202A29]',
        bodyText: 'text-[#3D4B49]',
        mutedText: 'text-[#5C6B68]',
        accentText: 'text-[#FF8C00]',
        accentBg: 'bg-[#FF8C00]/10 border-[#FF8C00]/35',
        doneBtn: 'btn-brand-submit bg-[#FF8C00] hover:bg-[#FF9E1F] text-white',
        secondaryBtn: 'bg-[#EFEFE8] hover:bg-[#E2E5DC] text-[#202A29] border-[#DDE1DA]',
        editBtn: 'bg-[#DDEFEA] hover:bg-[#CBE5DF] text-[#168779] border-[#168779]/50',
        progressFill: 'bg-[#FF8C00]',
      };
    case 'midnight_blue_silver':
      return {
        cardBg: 'bg-[#202B3A]',
        cardBorder: 'border-[#FF8C00]/80',
        titleText: 'text-[#F0F3F7]',
        bodyText: 'text-[#C5D9EE]',
        mutedText: 'text-[#9CBCE0]/80',
        accentText: 'text-[#FF8C00]',
        accentBg: 'bg-[#293648] border-[#FF8C00]/45',
        doneBtn: 'btn-brand-submit bg-[#FF8C00] hover:bg-[#FF9E1F] text-white',
        secondaryBtn: 'bg-[#172130] hover:bg-[#293648] text-[#F0F3F7] border-[#39475A]',
        editBtn: 'bg-[#293648] hover:bg-[#34445B] text-[#C5D9EE] border-[#9CBCE0]/60',
        progressFill: 'bg-[#FF8C00]',
      };
    case 'sketch-contrast':
      return {
        cardBg: 'bg-zinc-950',
        cardBorder: 'border-[#FF8C00] border-dashed',
        titleText: 'text-white',
        bodyText: 'text-zinc-300',
        mutedText: 'text-zinc-400',
        accentText: 'text-[#FF8C00]',
        accentBg: 'bg-zinc-900 border-[#FF8C00]/50 border-dashed',
        doneBtn: 'btn-brand-submit bg-[#FF8C00] hover:bg-[#FF9E1F] text-white border border-[#FF8C00]',
        secondaryBtn: 'bg-zinc-900 hover:bg-zinc-800 text-teal-300 border-dashed border-teal-500/60',
        editBtn: 'bg-zinc-900 hover:bg-zinc-800 text-white border-dashed border-white/70',
        progressFill: 'bg-[#FF8C00]',
      };
    case 'monoline_carbon':
      return {
        cardBg: 'bg-[#11161F]',
        cardBorder: 'border-[#1E293B]',
        titleText: 'text-[#F1F5F9]',
        bodyText: 'text-[#F1F5F9]',
        mutedText: 'text-[#94A3B8]',
        accentText: 'text-[#F1F5F9]',
        accentBg: 'bg-[#080A0F] border-[#1E293B]',
        doneBtn: 'btn-brand-submit bg-[#F1F5F9] hover:bg-white text-[#080A0F]',
        secondaryBtn: 'bg-[#080A0F] hover:bg-[#1E293B] text-[#F1F5F9] border-[#1E293B]',
        editBtn: 'bg-[#080A0F] hover:bg-[#1E293B] text-[#F1F5F9] border-[#334155]',
        progressFill: 'bg-[#F1F5F9]',
      };
    case 'dark-gold':
    default:
      return {
        cardBg: 'bg-[#101222]',
        cardBorder: 'border-[#FF8C00]/80',
        titleText: 'text-[#F3F4F8]',
        bodyText: 'text-[#C7CBF0]',
        mutedText: 'text-[#8A90BD]',
        accentText: 'text-[#FF8C00]',
        accentBg: 'bg-[#FF8C00]/15 border-[#FF8C00]/45',
        doneBtn: 'btn-brand-submit bg-[#FF8C00] hover:bg-[#FF9E1F] text-white',
        secondaryBtn: 'bg-[#191C33] hover:bg-[#222646] text-[#F3F4F8] border-[#282C4A]',
        editBtn: 'bg-[#191C33] hover:bg-[#222646] text-[#818CF8] border-[#6366F1]/65',
        progressFill: 'bg-[#FF8C00]',
      };
  }
}

export const AlarmModal: React.FC<AlarmModalProps> = ({
  reminder,
  reminders,
  settings,
  onDismiss,
  onNoReactionTimeout,
  onComplete,
  onCompleteAll,
  onPostpone,
  onPostponeAll,
  onEdit,
  onMinimizedChange,
}) => {
  const isEn = settings?.language === 'en';
  const isMonolineCarbon = settings?.theme === 'monoline_carbon';
  const [secondsLeft, setSecondsLeft] = useState<number>(60);
  const [isAudioMuted, setIsAudioMuted] = useState<boolean>(false);
  const [isMinimized, setIsMinimized] = useState<boolean>(false);
  const [singleSnoozeMinutes, setSingleSnoozeMinutes] = useState<number>(5);
  const [batchSnoozeMinutes, setBatchSnoozeMinutes] = useState<number>(5);
  const [bundledItemSnoozeMap, setBundledItemSnoozeMap] = useState<Record<string, number>>({});
  const dragBoundsRef = useRef<HTMLDivElement | null>(null);
  const wasDraggedRef = useRef<boolean>(false);
  const dragResetTimerRef = useRef<number | null>(null);

  const bundledReminders = React.useMemo(() => {
    if (reminders && reminders.length > 0) {
      return reminders;
    }
    return reminder ? [reminder] : [];
  }, [reminders, reminder]);

  const activePrimary = bundledReminders[0] || reminder || null;
  const isBundledMode = bundledReminders.length >= 2;
  const bundleSignature = bundledReminders.map((r) => r.id).join('|');

  useEffect(() => {
    if (!activePrimary?.id) {
      setIsMinimized(false);
      return;
    }

    setSecondsLeft(60);
    setIsAudioMuted(false);
    setIsMinimized(false);
    setSingleSnoozeMinutes(5);
    setBatchSnoozeMinutes(5);
    setBundledItemSnoozeMap({});

    try {
      window.dispatchEvent(new CustomEvent('yaad:stop-all-microphones'));
    } catch {
      // ignore
    }

    // Visual in-app alarm modal only: out-of-app notification handles the alarm audio so two sounds never play with a lag
    if (!isAppCurrentlyInForeground()) {
      triggerOutOfAppPersistentNotification(activePrimary, settings).catch(() => {});
    }

    let ttsTimer: any = null;
    const readableTitles = bundledReminders
      .filter((r) => r.voiceReadAloud)
      .map((r) => r.title);
    if (readableTitles.length > 0) {
      const combinedSpeechText =
        readableTitles.length > 1
          ? isEn
            ? `You have ${readableTitles.length} simultaneous reminders: ${readableTitles.join(', and ')}`
            : `${toPersianDigits(readableTitles.length)} یادآور همزمان: ${readableTitles.join(' ، و ')}`
          : readableTitles[0];
      ttsTimer = setTimeout(() => {
        speakReminderText(
          combinedSpeechText,
          activePrimary.category,
          settings?.ttsVoiceRate ?? 0.95,
          settings?.language || 'fa',
          settings?.ttsVoiceGender || 'female'
        );
      }, 600);
    }

    // 60-second audio countdown timer: mutes the 1-minute alarm sound and schedules the +15m repeat,
    // while keeping this Full-Screen Alert Modal open on screen until the user explicitly reacts!
    const intervalId = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(intervalId);
          stopAlarmRinging();
          setIsAudioMuted(true);
          if (onNoReactionTimeout) {
            bundledReminders.forEach((item) => {
              onNoReactionTimeout(item.id);
            });
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
      if (ttsTimer) clearTimeout(ttsTimer);
    };
  }, [
    bundleSignature,
    activePrimary?.id,
    activePrimary?.dueTimestamp,
    activePrimary?.ringTune,
    settings?.alarmSound,
    settings?.alarmVolume,
    settings?.vibrationEnabled,
    settings?.language,
    settings?.ttsVoiceRate,
    settings?.ttsVoiceGender,
  ]);

  useEffect(() => {
    onMinimizedChange?.(Boolean(activePrimary) && isMinimized);
  }, [isMinimized, activePrimary, onMinimizedChange]);

  useEffect(() => {
    return () => {
      if (dragResetTimerRef.current) {
        window.clearTimeout(dragResetTimerRef.current);
      }
    };
  }, []);

  const isGeofenceAlarm = Boolean(activePrimary?.geofence?.enabled) && !isBundledMode;
  const basePalette = getAlarmCardPalette(settings?.theme);
  const palette: CardThemePalette = isGeofenceAlarm
    ? {
        cardBg: 'bg-[#04231F]',
        cardBorder: 'border-emerald-400/90 shadow-emerald-950/80',
        titleText: 'text-emerald-50',
        bodyText: 'text-emerald-200/90',
        mutedText: 'text-teal-300/80',
        accentText: 'text-emerald-400',
        accentBg: 'bg-emerald-500/20 border-emerald-400/60',
        doneBtn: 'bg-emerald-500 hover:bg-emerald-400 text-stone-950 font-black',
        secondaryBtn: 'bg-[#083832] hover:bg-[#0D4A42] text-emerald-100 border-emerald-500/40',
        editBtn: 'bg-[#062E29] hover:bg-[#0A4039] text-cyan-300 border-cyan-400/50',
        progressFill: 'bg-emerald-400',
      }
    : basePalette;

  const getCategoryIcon = (cat?: string) => {
    switch (cat || activePrimary?.category) {
      case 'work':
        return <Briefcase className="w-3.5 h-3.5" />;
      case 'family':
        return <Heart className="w-3.5 h-3.5" />;
      default:
        return <Tag className="w-3.5 h-3.5" />;
    }
  };

  const handleMuteAudio = () => {
    stopAlarmRinging();
    setIsAudioMuted(true);
  };

  const handleMinimize = () => {
    stopAlarmRinging();
    setIsAudioMuted(true);
    setIsMinimized(true);
  };

  const handleRestoreMinimized = () => {
    setIsMinimized(false);
  };

  const handleCompleteSingle = (targetId: string) => {
    if (bundledReminders.length <= 1) {
      stopAlarmRinging();
    }
    clearOutOfAppPersistentNotification(targetId).catch(() => {});
    onComplete(targetId);
  };

  const getBundledItemSnoozeMinutes = (targetId: string): number => {
    const val = bundledItemSnoozeMap[targetId];
    return typeof val === 'number' && val >= 5 ? val : 5;
  };

  const stepBundledItemSnoozeMinutes = (targetId: string, delta: number) => {
    setBundledItemSnoozeMap((prev) => {
      const current = typeof prev[targetId] === 'number' && prev[targetId] >= 5 ? prev[targetId] : 5;
      const next = Math.min(120, Math.max(5, current + delta));
      if (next === current) return prev;
      return { ...prev, [targetId]: next };
    });
  };

  const handlePostponeSingle = (targetId: string, minutes: number) => {
    setBundledItemSnoozeMap((prev) => {
      if (!(targetId in prev)) return prev;
      const next = { ...prev };
      delete next[targetId];
      return next;
    });
    if (bundledReminders.length <= 1) {
      stopAlarmRinging();
    }
    clearOutOfAppPersistentNotification(targetId).catch(() => {});
    onPostpone(targetId, minutes);
  };

  const handleCompleteAllBundled = () => {
    stopAlarmRinging();
    const ids = bundledReminders.map((r) => r.id);
    ids.forEach((id) => {
      clearOutOfAppPersistentNotification(id).catch(() => {});
    });
    if (onCompleteAll) {
      onCompleteAll(ids);
    } else {
      ids.forEach((id) => onComplete(id));
    }
  };

  const handlePostponeAllBundled = (minutes: number) => {
    stopAlarmRinging();
    const ids = bundledReminders.map((r) => r.id);
    ids.forEach((id) => {
      clearOutOfAppPersistentNotification(id).catch(() => {});
    });
    if (onPostponeAll) {
      onPostponeAll(ids, minutes);
    } else {
      ids.forEach((id) => onPostpone(id, minutes));
    }
  };

  const handleEditItem = (targetReminder: Reminder) => {
    stopAlarmRinging();
    clearOutOfAppPersistentNotification(targetReminder.id).catch(() => {});
    if (onEdit) {
      onEdit(targetReminder);
    }
  };

  const handleDismiss = () => {
    stopAlarmRinging();
    setIsMinimized(false);
    onDismiss();
  };

  const dateFormatted = activePrimary
    ? formatJalaliFull(activePrimary.dueTimestamp, isEn ? 'en' : 'fa')
    : '';

  return (
    <>
      <div
        ref={dragBoundsRef}
        aria-hidden="true"
        className="fixed inset-2 pointer-events-none"
      />
      <AnimatePresence>
        {activePrimary && isMinimized && (
          <motion.div
            key="alarm-minimized-floating-btn"
            drag
            dragConstraints={dragBoundsRef}
            dragElastic={0.05}
            dragMomentum={false}
            onDragStart={() => {
              if (dragResetTimerRef.current) window.clearTimeout(dragResetTimerRef.current);
              wasDraggedRef.current = true;
            }}
            onDragEnd={() => {
              if (dragResetTimerRef.current) window.clearTimeout(dragResetTimerRef.current);
              dragResetTimerRef.current = window.setTimeout(() => {
                wasDraggedRef.current = false;
              }, 140);
            }}
            initial={{ scale: 0.5, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.5, opacity: 0, pointerEvents: 'none' }}
            whileTap={{ scale: 0.94 }}
            transition={{ type: 'spring', damping: 22, stiffness: 340 }}
            className="fixed bottom-24 right-4 z-[105] select-none touch-none"
            dir="ltr"
          >
            <div className="relative">
              {/* Top-Left Corner Close Badge (X) attached directly to the button border */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDismiss();
                }}
                className={`absolute -top-1 -left-1 z-20 w-6 h-6 rounded-full flex items-center justify-center shadow-lg cursor-pointer active:scale-90 ${
                  isMonolineCarbon
                    ? 'bg-[#11161F] hover:bg-[#1E293B] border border-[#F1F5F9] text-[#F1F5F9]'
                    : 'bg-rose-600 hover:bg-rose-500 border-2 border-[#FF8C00] text-white'
                }`}
                title={isEn ? 'Close completely' : 'بستن کامل'}
                aria-label={isEn ? 'Close completely' : 'بستن کامل'}
              >
                <X className="w-3.5 h-3.5 stroke-[2.8]" />
              </button>

              {/* Draggable / Tappable Floating Button Body */}
              <button
                type="button"
                onClick={() => {
                  if (wasDraggedRef.current) return;
                  handleRestoreMinimized();
                }}
                className={`w-[74px] h-[78px] backdrop-blur-md flex flex-col items-center justify-between py-2 px-1.5 cursor-pointer transition-colors ${
                  isMonolineCarbon
                    ? 'rounded-2xl border border-[#334155] bg-[#11161F]/95 shadow-[0_10px_28px_rgba(0,0,0,0.8)] hover:border-[#F1F5F9]'
                    : 'rounded-[24px] border-2 border-[#FF8C00] bg-gradient-to-b from-[#1F2442]/95 via-[#14172C]/95 to-[#0C0E1C]/95 shadow-[0_10px_28px_rgba(0,0,0,0.75),0_0_20px_rgba(255,140,0,0.4)] hover:border-amber-400'
                }`}
                title={isEn ? 'Tap to reopen full-screen alert' : 'برای باز کردن اعلان تمام‌صفحه ضربه بزنید'}
              >
              <div className="relative flex items-center justify-center">
                <span
                  className={`absolute -inset-1 rounded-full animate-ping ${
                    isMonolineCarbon ? 'bg-[#F1F5F9]/20' : 'bg-[#FF8C00]/25'
                  }`}
                />
                {isMonolineCarbon ? (
                  <svg viewBox="0 0 1024 1024" className="relative w-8 h-8" fill="none" aria-hidden="true">
                    <path
                      d="M 512 96 C 680 96, 816 232, 816 400 C 816 565, 670 760, 512 928 C 354 760, 208 565, 208 400 C 208 232, 344 96, 512 96 Z"
                      stroke="#F1F5F9"
                      strokeWidth="64"
                      strokeLinejoin="round"
                      fill="none"
                    />
                    <path
                      d="M 512 248 L 512 400 L 620 462"
                      stroke="#F1F5F9"
                      strokeWidth="64"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="none"
                    />
                  </svg>
                ) : (
                  <img
                    src={appIcon}
                    alt="YAAD"
                    className="relative w-9 h-9 rounded-xl object-contain"
                    draggable={false}
                  />
                )}
              </div>

              <span
                className={`w-full rounded-lg border px-1 py-0.5 text-[10px] font-black truncate text-center leading-tight ${
                  isMonolineCarbon
                    ? 'bg-[#080A0F] border-[#1E293B] text-[#F1F5F9]'
                    : 'bg-[#FF8C00]/25 border-[#FF8C00]/60 text-amber-200'
                }`}
                dir={isEn ? 'ltr' : 'rtl'}
              >
                {isBundledMode
                  ? isEn
                    ? `${bundledReminders.length} Alarms`
                    : `${toPersianDigits(bundledReminders.length)} یادآور`
                  : isEn
                  ? 'Reminder'
                  : 'یادآور'}
              </span>
            </button>
          </div>
        </motion.div>
      )}

      {activePrimary && !isMinimized && (
        <motion.div
          key="alarm-fullscreen-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.16, ease: 'easeOut' }}
          className="fixed inset-0 z-[100] bg-black/85 flex items-center justify-center p-4 sm:p-6 select-none"
          style={{ willChange: 'opacity' }}
          dir={isEn ? 'ltr' : 'rtl'}
        >
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.97 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            style={{ willChange: 'transform, opacity' }}
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-3xl border-2 ${palette.cardBg} ${palette.cardBorder} shadow-2xl overflow-hidden transition-colors`}
          >
            {/* 1-Minute Audio Ringing Progress Bar */}
            <div className="w-full h-1.5 bg-black/30 overflow-hidden">
              <div
                className={`h-full transition-all duration-1000 ease-linear ${palette.progressFill}`}
                style={{ width: `${Math.max(0, (secondsLeft / 60) * 100)}%` }}
              />
            </div>

            <div className="p-5 sm:p-6 space-y-4">
              {/* Top Window Control Row (Physical LTR: Top-Left = Close (X), Center = Brand & Mute, Top-Right = Minimize (—)) */}
              <div className="flex items-center justify-between gap-2" dir="ltr">
                {/* Top-Left: Close Completely (X) */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDismiss();
                  }}
                  className="w-8 h-8 rounded-xl bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/45 text-rose-200 flex items-center justify-center shrink-0 transition-all cursor-pointer active:scale-90"
                  title={isEn ? 'Close completely' : 'بستن کامل'}
                  aria-label={isEn ? 'Close completely' : 'بستن کامل'}
                >
                  <X className="w-4 h-4 stroke-[2.5]" />
                </button>

                {/* Center: Brand Label + Mute Audio Pill */}
                <div
                  className="flex items-center justify-center gap-1.5 min-w-0 flex-1 flex-wrap"
                  dir={isEn ? 'ltr' : 'rtl'}
                >
                  {isBundledMode ? (
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-xl bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-[11px] font-black">
                      <Layers className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>
                        {isEn
                          ? `${bundledReminders.length} Simultaneous`
                          : `${toPersianDigits(bundledReminders.length)} یادآور همزمان`}
                      </span>
                    </span>
                  ) : (
                    <span className={`inline-flex items-center gap-1 text-xs font-extrabold truncate ${palette.accentText}`}>
                      {isGeofenceAlarm
                        ? isEn
                          ? '📡 Geofence Radar'
                          : '📡 رادار حصار مکانی'
                        : isEn
                        ? '🔔 YAAD Reminder'
                        : '🔔 یادآور هوشمند یاد'}
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleMuteAudio();
                    }}
                    disabled={isAudioMuted}
                    className={`px-2 py-1 rounded-xl border text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 shrink-0 ${
                      isAudioMuted
                        ? 'border-stone-600/40 bg-stone-800/40 text-stone-400 cursor-default'
                        : 'border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 active:scale-95'
                    }`}
                  >
                    {isAudioMuted ? (
                      <>
                        <VolumeX className="w-3 h-3" />
                        <span>{isEn ? 'Muted' : 'بی‌صدا'}</span>
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3 h-3 animate-pulse" />
                        <span>{isEn ? 'Mute' : 'قطع صدا'}</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Top-Right: Minimize Temporarily (—) */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleMinimize();
                  }}
                  className="w-8 h-8 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/30 border border-emerald-400/50 text-emerald-200 flex items-center justify-center shrink-0 transition-all cursor-pointer active:scale-90"
                  title={isEn ? 'Minimize temporarily' : 'مینیمایز (بستن موقت)'}
                  aria-label={isEn ? 'Minimize temporarily' : 'مینیمایز (بستن موقت)'}
                >
                  <Minus className="w-4 h-4 stroke-[2.5]" />
                </button>
              </div>

              {isBundledMode ? (
                /* BUNDLED / GROUPED SIMULTANEOUS REMINDERS VIEW */
                <>
                  <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-2xl bg-stone-950/60 border border-stone-800">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isMonolineCarbon ? (
                        <svg viewBox="0 0 1024 1024" className="w-9 h-9 shrink-0" fill="none" aria-hidden="true">
                          <path
                            d="M 512 96 C 680 96, 816 232, 816 400 C 816 565, 670 760, 512 928 C 354 760, 208 565, 208 400 C 208 232, 344 96, 512 96 Z"
                            stroke="#F1F5F9"
                            strokeWidth="64"
                            strokeLinejoin="round"
                            fill="none"
                          />
                          <path
                            d="M 512 248 L 512 400 L 620 462"
                            stroke="#F1F5F9"
                            strokeWidth="64"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            fill="none"
                          />
                        </svg>
                      ) : (
                        <img
                          src={appIcon}
                          alt="YAAD"
                          className="w-10 h-10 object-contain rounded-xl shrink-0"
                          draggable={false}
                        />
                      )}
                      <div className="min-w-0">
                        <p className={`text-xs sm:text-sm font-black truncate ${palette.titleText}`}>
                          {isEn
                            ? 'Bundled Reminders Alert'
                            : 'ادغام هوشمند یادآورهای همزمان'}
                        </p>
                        <p className={`text-[11px] font-bold truncate ${palette.mutedText}`}>
                          {dateFormatted}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Scrollable Bundled Reminder Cards */}
                  <div className="max-h-[42vh] overflow-y-auto space-y-2.5 pr-0.5">
                    {bundledReminders.map((item, idx) => {
                      const itemTime = formatJalaliTime(item.dueTimestamp, isEn ? 'en' : 'fa');
                      return (
                        <div
                          key={item.id}
                          className="p-3.5 rounded-2xl bg-stone-950/80 border border-stone-800 hover:border-emerald-500/40 transition-all space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-400 mb-1">
                                <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 font-mono">
                                  #{isEn ? idx + 1 : toPersianDigits(idx + 1)}
                                </span>
                                <span className="inline-flex items-center gap-1 text-stone-300">
                                  {getCategoryIcon(item.category)}
                                  <span>{itemTime}</span>
                                </span>
                                {item.recurrence && item.recurrence !== 'none' && (
                                  <span className="inline-flex items-center gap-0.5 text-indigo-300">
                                    <Repeat className="w-3 h-3" />
                                    <span>{getRecurrenceLabel(item, isEn ? 'en' : 'fa')}</span>
                                  </span>
                                )}
                              </div>
                              <h3 className="text-sm sm:text-base font-black text-white leading-snug break-words">
                                {item.title}
                              </h3>
                              {item.description && (
                                <p className="text-xs text-stone-300 mt-1 line-clamp-2 leading-relaxed">
                                  {item.description}
                                </p>
                              )}
                            </div>
                          </div>

                          {/* Individual Item Actions */}
                          <div className="space-y-1.5 pt-1">
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleCompleteSingle(item.id);
                                }}
                                className="py-1.5 px-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs flex items-center justify-center gap-1 cursor-pointer active:scale-95 transition-all"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">{isEn ? 'Done' : 'انجام شد'}</span>
                              </button>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleEditItem(item);
                                }}
                                className="py-1.5 px-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-indigo-300 border border-indigo-500/40 font-bold text-xs flex items-center justify-center gap-1 cursor-pointer active:scale-95 transition-all"
                              >
                                <Edit2 className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">{isEn ? 'Edit' : 'ویرایش'}</span>
                              </button>
                            </div>

                            {(() => {
                              const itemSnoozeMins = getBundledItemSnoozeMinutes(item.id);
                              return (
                                <div className="w-full flex items-stretch gap-1.5" dir="ltr">
                                  <button
                                    type="button"
                                    disabled={itemSnoozeMins <= 5}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      stepBundledItemSnoozeMinutes(item.id, -5);
                                    }}
                                    aria-label={isEn ? 'Decrease snooze by 5 minutes' : 'کاهش ۵ دقیقه‌ای تعویق'}
                                    className={`w-9 shrink-0 py-1.5 rounded-xl bg-stone-800 border border-stone-700 text-amber-300 font-black text-sm leading-none flex items-center justify-center transition-all ${
                                      itemSnoozeMins <= 5
                                        ? 'opacity-40 cursor-not-allowed'
                                        : 'hover:bg-stone-700 cursor-pointer active:scale-95'
                                    }`}
                                  >
                                    −
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handlePostponeSingle(item.id, itemSnoozeMins);
                                    }}
                                    dir={isEn ? 'ltr' : 'rtl'}
                                    className="flex-1 min-w-0 py-1.5 px-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-stone-200 border-2 border-[#CBD5E1] shadow-[0_0_0_1px_rgba(203,213,225,0.28)] font-bold text-xs flex items-center justify-center gap-1 cursor-pointer active:scale-95 transition-all"
                                  >
                                    <Clock className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                                    <span className="truncate">
                                      {isEn
                                        ? `Snooze ${itemSnoozeMins}m`
                                        : `تعویق ${toPersianDigits(itemSnoozeMins)} دقیقه`}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={itemSnoozeMins >= 120}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      stepBundledItemSnoozeMinutes(item.id, 5);
                                    }}
                                    aria-label={isEn ? 'Increase snooze by 5 minutes' : 'افزایش ۵ دقیقه‌ای تعویق'}
                                    className={`w-9 shrink-0 py-1.5 rounded-xl bg-stone-800 border border-stone-700 text-amber-300 font-black text-sm leading-none flex items-center justify-center transition-all ${
                                      itemSnoozeMins >= 120
                                        ? 'opacity-40 cursor-not-allowed'
                                        : 'hover:bg-stone-700 cursor-pointer active:scale-95'
                                    }`}
                                  >
                                    +
                                  </button>
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Master Batch Actions for All Bundled Reminders */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="space-y-2 pt-1 border-t border-stone-800/80"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCompleteAllBundled();
                      }}
                      className={`w-full min-h-[48px] py-2.5 px-4 rounded-2xl font-black text-sm sm:text-base transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-2 shadow-lg ${palette.doneBtn}`}
                    >
                      <CheckCircle2 className="w-5 h-5 shrink-0" />
                      <span className="truncate">
                        {isEn
                          ? `Done All (${bundledReminders.length})`
                          : `انجام همه (${toPersianDigits(bundledReminders.length)} مورد)`}
                      </span>
                    </button>

                    <div className="w-full flex items-stretch gap-1.5" dir="ltr">
                      <button
                        type="button"
                        disabled={batchSnoozeMinutes <= 5}
                        onClick={(e) => {
                          e.stopPropagation();
                          setBatchSnoozeMinutes((prev) => Math.max(5, prev - 5));
                        }}
                        aria-label={isEn ? 'Decrease snooze all by 5 minutes' : 'کاهش ۵ دقیقه‌ای تعویق همه'}
                        className={`w-11 shrink-0 min-h-[44px] rounded-2xl font-black text-base border leading-none flex items-center justify-center transition-all ${palette.secondaryBtn} ${
                          batchSnoozeMinutes <= 5
                            ? 'opacity-40 cursor-not-allowed'
                            : 'cursor-pointer active:scale-95'
                        }`}
                      >
                        −
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePostponeAllBundled(batchSnoozeMinutes);
                        }}
                        dir={isEn ? 'ltr' : 'rtl'}
                        className={`flex-1 min-w-0 min-h-[44px] py-2 px-3 rounded-2xl font-bold text-xs sm:text-sm border-2 transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5 ${palette.secondaryBtn} !border-[#CBD5E1] shadow-[0_0_0_1px_rgba(203,213,225,0.28)]`}
                      >
                        <Clock className="w-4 h-4 shrink-0" />
                        <span className="truncate">
                          {isEn
                            ? `Snooze All ${batchSnoozeMinutes}m (${bundledReminders.length})`
                            : `تعویق همه (${toPersianDigits(batchSnoozeMinutes)} دقیقه)`}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={batchSnoozeMinutes >= 120}
                        onClick={(e) => {
                          e.stopPropagation();
                          setBatchSnoozeMinutes((prev) => Math.min(120, prev + 5));
                        }}
                        aria-label={isEn ? 'Increase snooze all by 5 minutes' : 'افزایش ۵ دقیقه‌ای تعویق همه'}
                        className={`w-11 shrink-0 min-h-[44px] rounded-2xl font-black text-base border leading-none flex items-center justify-center transition-all ${palette.secondaryBtn} ${
                          batchSnoozeMinutes >= 120
                            ? 'opacity-40 cursor-not-allowed'
                            : 'cursor-pointer active:scale-95'
                        }`}
                      >
                        +
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                /* SINGLE REMINDER VIEW */
                <>
                  {/* Centered Pulsing App Emblem */}
                  <div className="flex flex-col items-center justify-center pt-1 pb-1">
                    {isGeofenceAlarm ? (
                      <div className={`relative w-20 h-20 rounded-3xl border flex items-center justify-center shrink-0 overflow-visible shadow-xl ${
                        isMonolineCarbon
                          ? 'border-[#1E293B] bg-[#080A0F]'
                          : 'border-2 border-emerald-400/80 bg-[#073831] shadow-emerald-950/90'
                      }`}>
                        <span className={`animate-ping absolute inline-flex h-full w-full rounded-3xl opacity-25 ${
                          isMonolineCarbon ? 'bg-[#F1F5F9]' : 'bg-emerald-400'
                        }`} />
                        {isMonolineCarbon ? (
                          <svg viewBox="0 0 1024 1024" className="relative z-10 w-12 h-12" fill="none" aria-hidden="true">
                            <path
                              d="M 512 96 C 680 96, 816 232, 816 400 C 816 565, 670 760, 512 928 C 354 760, 208 565, 208 400 C 208 232, 344 96, 512 96 Z"
                              stroke="#F1F5F9"
                              strokeWidth="60"
                              strokeLinejoin="round"
                              fill="none"
                            />
                            <path
                              d="M 512 248 L 512 400 L 620 462"
                              stroke="#F1F5F9"
                              strokeWidth="60"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              fill="none"
                            />
                          </svg>
                        ) : (
                          <img
                            src={appIcon}
                            alt="YAAD"
                            className="relative z-10 w-16 h-16 object-contain rounded-2xl"
                            draggable={false}
                          />
                        )}
                        <motion.div
                          animate={{
                            scale: [1, 1.28, 0.95, 1.22, 1],
                            y: [0, -2, 0, -1.5, 0],
                          }}
                          transition={{
                            duration: 1.25,
                            repeat: Infinity,
                            ease: 'easeInOut',
                          }}
                          className={`absolute -top-2 -right-2 z-20 w-7 h-7 rounded-full border-2 flex items-center justify-center ${
                            isMonolineCarbon
                              ? 'bg-[#11161F] border-[#F1F5F9] shadow-md'
                              : 'bg-emerald-500 border-white shadow-[0_0_12px_rgba(16,185,129,0.95)]'
                          }`}
                        >
                          <MapPin className={`w-4 h-4 ${isMonolineCarbon ? 'text-[#F1F5F9]' : 'text-stone-950 fill-stone-950'}`} />
                        </motion.div>
                      </div>
                    ) : (
                      <div
                        className={`relative w-20 h-20 rounded-3xl border-2 flex items-center justify-center shrink-0 overflow-visible shadow-xl ${palette.accentBg} ${palette.accentText}`}
                      >
                        {!isAudioMuted && (
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-3xl opacity-25 bg-current" />
                        )}
                        {isMonolineCarbon ? (
                          <svg viewBox="0 0 1024 1024" className="relative z-10 w-12 h-12" fill="none" aria-hidden="true">
                            <path
                              d="M 512 96 C 680 96, 816 232, 816 400 C 816 565, 670 760, 512 928 C 354 760, 208 565, 208 400 C 208 232, 344 96, 512 96 Z"
                              stroke="#F1F5F9"
                              strokeWidth="60"
                              strokeLinejoin="round"
                              fill="none"
                            />
                            <path
                              d="M 512 248 L 512 400 L 620 462"
                              stroke="#F1F5F9"
                              strokeWidth="60"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              fill="none"
                            />
                          </svg>
                        ) : (
                          <img
                            src={appIcon}
                            alt="YAAD"
                            className="relative z-10 w-16 h-16 object-contain rounded-2xl"
                            draggable={false}
                          />
                        )}
                      </div>
                    )}
                  </div>

                  {/* Main Reminder Content */}
                  <div className="space-y-2.5 text-center">
                    <div
                      className={`px-4 py-3.5 rounded-2xl border ${
                        isMonolineCarbon
                          ? 'border-[#1E293B] bg-[#080A0F]'
                          : isGeofenceAlarm
                          ? 'border-emerald-400/50 bg-emerald-500/15'
                          : 'border-[#FF8C00]/45 bg-[#FF8C00]/12'
                      }`}
                    >
                      <h2 className={`text-xl sm:text-2xl font-black tracking-tight leading-snug ${palette.titleText}`}>
                        {activePrimary.title}
                      </h2>
                    </div>

                    <div className={`text-xs sm:text-sm font-bold ${palette.mutedText} flex items-center justify-center gap-2 flex-wrap`}>
                      <span>{dateFormatted}</span>
                      {activePrimary.recurrence && activePrimary.recurrence !== 'none' && (
                        <>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <Repeat className="w-3.5 h-3.5" />
                            <span>{getRecurrenceLabel(activePrimary, isEn ? 'en' : 'fa')}</span>
                          </span>
                        </>
                      )}
                    </div>

                    {activePrimary.description && (
                      <p className={`text-xs sm:text-sm font-medium leading-relaxed pt-1 ${palette.bodyText}`}>
                        {activePrimary.description}
                      </p>
                    )}

                    {typeof activePrimary.geofence?.latitude === 'number' &&
                      typeof activePrimary.geofence?.longitude === 'number' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openGoogleMapsDirections(
                              activePrimary.geofence!.latitude,
                              activePrimary.geofence!.longitude,
                              activePrimary.geofence?.locationName || activePrimary.title
                            );
                          }}
                          className="w-full mt-2 min-h-[42px] py-2.5 px-3 rounded-xl font-bold text-xs sm:text-sm border border-sky-400/50 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5"
                        >
                          <Navigation className="w-4 h-4 shrink-0" />
                          <span>{isEn ? 'Directions in Google Maps' : 'مسیریابی در گوگل‌مپ'}</span>
                        </button>
                      )}
                  </div>

                  {/* Primary + Secondary Action Buttons */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="space-y-2.5 pt-1"
                  >
                    {/* 1. Primary Full-Width Done Button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCompleteSingle(activePrimary.id);
                      }}
                      className={`w-full min-h-[50px] py-3 px-4 rounded-2xl font-black text-sm sm:text-base transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-2 shadow-lg ${palette.doneBtn}`}
                    >
                      <CheckCircle2 className="w-5 h-5 shrink-0" />
                      <span className="truncate">{isEn ? 'Done' : 'انجام شد'}</span>
                    </button>

                    {/* 2. Snooze (+/- 5m steps, default 5m) */}
                    <div className="w-full flex items-stretch gap-1.5" dir="ltr">
                      <button
                        type="button"
                        disabled={singleSnoozeMinutes <= 5}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSingleSnoozeMinutes((prev) => Math.max(5, prev - 5));
                        }}
                        aria-label={isEn ? 'Decrease snooze by 5 minutes' : 'کاهش ۵ دقیقه‌ای تعویق'}
                        className={`w-11 shrink-0 min-h-[46px] rounded-2xl font-black text-base border leading-none flex items-center justify-center transition-all ${palette.secondaryBtn} ${
                          singleSnoozeMinutes <= 5
                            ? 'opacity-40 cursor-not-allowed'
                            : 'cursor-pointer active:scale-95'
                        }`}
                      >
                        −
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePostponeSingle(activePrimary.id, singleSnoozeMinutes);
                        }}
                        dir={isEn ? 'ltr' : 'rtl'}
                        className={`flex-1 min-w-0 min-h-[46px] py-2.5 px-3 rounded-2xl font-bold text-xs sm:text-sm border-2 transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5 ${palette.secondaryBtn} !border-[#CBD5E1] shadow-[0_0_0_1px_rgba(203,213,225,0.28)]`}
                      >
                        <Clock className="w-4 h-4 shrink-0" />
                        <span className="truncate">
                          {isEn
                            ? `Snooze ${singleSnoozeMinutes}m`
                            : `تعویق ${toPersianDigits(singleSnoozeMinutes)} دقیقه`}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={singleSnoozeMinutes >= 120}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSingleSnoozeMinutes((prev) => Math.min(120, prev + 5));
                        }}
                        aria-label={isEn ? 'Increase snooze by 5 minutes' : 'افزایش ۵ دقیقه‌ای تعویق'}
                        className={`w-11 shrink-0 min-h-[46px] rounded-2xl font-black text-base border leading-none flex items-center justify-center transition-all ${palette.secondaryBtn} ${
                          singleSnoozeMinutes >= 120
                            ? 'opacity-40 cursor-not-allowed'
                            : 'cursor-pointer active:scale-95'
                        }`}
                      >
                        +
                      </button>
                    </div>

                    {/* 3. Edit Reminder (Opens Edit Form) */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleEditItem(activePrimary);
                      }}
                      className={`w-full min-h-[46px] py-2.5 px-3 rounded-2xl font-bold text-xs sm:text-sm border transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5 ${palette.editBtn}`}
                    >
                      <Edit2 className="w-4 h-4 shrink-0" />
                      <span className="truncate">{isEn ? 'Edit' : 'ویرایش'}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
    </>
  );
};


