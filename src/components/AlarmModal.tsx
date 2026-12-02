import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Reminder, AppSettings } from '../types';
import { getAlertThemePalette } from '../utils/alertThemePalette';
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
  const palette = getAlertThemePalette(settings?.theme);
  const isMonolineCarbon = palette.isMonoline;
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
                style={{
                  backgroundColor: palette.bubbleCloseBg,
                  borderColor: palette.bubbleCloseBorder,
                  color: palette.bubbleCloseText,
                  borderWidth: isMonolineCarbon ? '1px' : '2px',
                  borderStyle: 'solid',
                }}
                className="absolute -top-1 -left-1 z-20 w-6 h-6 rounded-full flex items-center justify-center shadow-lg cursor-pointer active:scale-90 transition-transform"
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
                style={{
                  backgroundColor: palette.bubbleBg,
                  borderColor: palette.bubbleBorder,
                  borderWidth: isMonolineCarbon ? '1px' : '2px',
                  borderStyle: 'solid',
                  boxShadow: palette.cardShadow,
                }}
                className={`w-[74px] h-[78px] backdrop-blur-md flex flex-col items-center justify-between py-2 px-1.5 cursor-pointer transition-transform active:scale-95 ${
                  isMonolineCarbon ? 'rounded-2xl' : 'rounded-[24px]'
                }`}
                title={isEn ? 'Tap to reopen full-screen alert' : 'برای باز کردن اعلان تمام‌صفحه ضربه بزنید'}
              >
              <div className="relative flex items-center justify-center">
                <span
                  style={{ backgroundColor: palette.pingColor }}
                  className="absolute -inset-1 rounded-full animate-ping"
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
                style={{
                  backgroundColor: palette.bubbleBadgeBg,
                  borderColor: palette.bubbleBadgeBorder,
                  color: palette.bubbleBadgeText,
                  borderWidth: '1px',
                  borderStyle: 'solid',
                }}
                className="w-full rounded-lg px-1 py-0.5 text-[10px] font-black truncate text-center leading-tight"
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
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6 select-none"
          style={{
            willChange: 'opacity',
            backgroundColor: palette.backdropBg,
            ...(palette.backdropDotGrid
              ? {
                  backgroundImage: 'radial-gradient(#141923 1.25px, transparent 1.25px)',
                  backgroundSize: '16px 16px',
                }
              : {}),
          }}
          dir={isEn ? 'ltr' : 'rtl'}
        >
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.97 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            style={{
              willChange: 'transform, opacity',
              backgroundColor: palette.cardBg,
              borderColor: palette.cardBorder,
              borderWidth: isMonolineCarbon ? '1px' : '2px',
              borderStyle: 'solid',
              boxShadow: palette.cardShadow,
            }}
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md max-h-[calc(100dvh-24px)] flex flex-col overflow-hidden transition-colors ${
              isMonolineCarbon ? 'rounded-2xl' : 'rounded-3xl'
            }`}
          >
            {/* 1-Minute Audio Ringing Progress Bar */}
            <div style={{ backgroundColor: palette.progressTrackBg }} className="w-full h-1.5 overflow-hidden shrink-0">
              <div
                className="h-full transition-all duration-1000 ease-linear"
                style={{
                  width: `${Math.max(0, (secondsLeft / 60) * 100)}%`,
                  backgroundColor: palette.progressFillBg,
                }}
              />
            </div>

            <div className="flex-1 min-h-0 flex flex-col p-4 sm:p-6 gap-3.5 overflow-hidden">
              {/* Top Window Control Row (Physical LTR: Top-Left = Close (X), Center = Brand & Mute, Top-Right = Minimize (—)) */}
              <div className="flex items-center justify-between gap-2 shrink-0" dir="ltr">
                {/* Top-Left: Close Completely (X) */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDismiss();
                  }}
                  style={{
                    backgroundColor: palette.closeBtnBg,
                    borderColor: palette.closeBtnBorder,
                    color: palette.closeBtnText,
                    borderWidth: '1px',
                    borderStyle: 'solid',
                  }}
                  className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-all cursor-pointer active:scale-90"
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
                    <span
                      style={{
                        backgroundColor: palette.badgeBg,
                        borderColor: palette.badgeBorder,
                        color: palette.badgeText,
                        borderWidth: '1px',
                        borderStyle: 'solid',
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-xl text-[11px] font-black"
                    >
                      <Layers style={{ color: palette.accentColor }} className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {isEn
                          ? `${bundledReminders.length} Simultaneous`
                          : `${toPersianDigits(bundledReminders.length)} یادآور همزمان`}
                      </span>
                    </span>
                  ) : (
                    <span
                      style={{ color: palette.accentColor }}
                      className="inline-flex items-center gap-1 text-xs font-extrabold truncate"
                    >
                      {isGeofenceAlarm
                        ? isEn
                          ? `${isMonolineCarbon ? '' : '📡 '}Geofence Radar`
                          : `${isMonolineCarbon ? '' : '📡 '}رادار حصار مکانی`
                        : isEn
                        ? `${isMonolineCarbon ? '' : '🔔 '}YAAD Reminder`
                        : `${isMonolineCarbon ? '' : '🔔 '}یادآور هوشمند یاد`}
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleMuteAudio();
                    }}
                    disabled={isAudioMuted}
                    style={{
                      backgroundColor: isAudioMuted ? palette.muteDisabledBg : palette.muteActiveBg,
                      borderColor: isAudioMuted ? palette.muteDisabledBorder : palette.muteActiveBorder,
                      color: isAudioMuted ? palette.muteDisabledText : palette.muteActiveText,
                      borderWidth: '1px',
                      borderStyle: 'solid',
                    }}
                    className={`px-2 py-1 rounded-xl text-[11px] font-bold transition-all flex items-center gap-1 shrink-0 ${
                      isAudioMuted ? 'cursor-default' : 'cursor-pointer active:scale-95'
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
                  style={{
                    backgroundColor: palette.minBtnBg,
                    borderColor: palette.minBtnBorder,
                    color: palette.minBtnText,
                    borderWidth: '1px',
                    borderStyle: 'solid',
                  }}
                  className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-all cursor-pointer active:scale-90"
                  title={isEn ? 'Minimize temporarily' : 'مینیمایز (بستن موقت)'}
                  aria-label={isEn ? 'Minimize temporarily' : 'مینیمایز (بستن موقت)'}
                >
                  <Minus className="w-4 h-4 stroke-[2.5]" />
                </button>
              </div>

              {isBundledMode ? (
                /* BUNDLED / GROUPED SIMULTANEOUS REMINDERS VIEW */
                <>
                  <div
                    style={{
                      backgroundColor: palette.innerBoxBg,
                      borderColor: palette.innerBoxBorder,
                      borderWidth: '1px',
                      borderStyle: 'solid',
                    }}
                    className="flex items-center justify-between gap-3 px-3 py-2 rounded-2xl shrink-0"
                  >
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
                        <p style={{ color: palette.titleColor }} className="text-xs sm:text-sm font-black truncate">
                          {isEn
                            ? 'Bundled Reminders Alert'
                            : 'ادغام هوشمند یادآورهای همزمان'}
                        </p>
                        <p style={{ color: palette.mutedColor }} className="text-[11px] font-bold truncate">
                          {dateFormatted}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Scrollable Bundled Reminder Cards */}
                  <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-2.5 pe-0.5">
                    {bundledReminders.map((item, idx) => {
                      const itemTime = formatJalaliTime(item.dueTimestamp, isEn ? 'en' : 'fa');
                      return (
                        <div
                          key={item.id}
                          style={{
                            backgroundColor: idx === 0 ? palette.subCardTopBg : palette.subCardBg,
                            borderColor: idx === 0 ? palette.accentColor : palette.subCardBorder,
                            borderWidth: '1px',
                            borderStyle: 'solid',
                          }}
                          className="p-3.5 rounded-2xl transition-all space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-[11px] font-bold mb-1">
                                <span
                                  style={{
                                    backgroundColor: palette.badgeBg,
                                    borderColor: palette.badgeBorder,
                                    color: palette.badgeText,
                                    borderWidth: '1px',
                                    borderStyle: 'solid',
                                  }}
                                  className="px-1.5 py-0.5 rounded-md font-mono"
                                >
                                  #{isEn ? idx + 1 : toPersianDigits(idx + 1)}
                                </span>
                                <span style={{ color: palette.mutedColor }} className="inline-flex items-center gap-1">
                                  {getCategoryIcon(item.category)}
                                  <span>{itemTime}</span>
                                </span>
                                {item.recurrence && item.recurrence !== 'none' && (
                                  <span style={{ color: palette.accentColor }} className="inline-flex items-center gap-0.5">
                                    <Repeat className="w-3 h-3" />
                                    <span>{getRecurrenceLabel(item, isEn ? 'en' : 'fa')}</span>
                                  </span>
                                )}
                              </div>
                              <h3
                                style={{ color: palette.titleColor }}
                                className="text-sm sm:text-base font-black leading-snug break-words [overflow-wrap:anywhere] line-clamp-3"
                              >
                                {item.title}
                              </h3>
                              {item.description && (
                                <p
                                  style={{ color: palette.bodyColor }}
                                  className="text-xs mt-1 line-clamp-2 leading-relaxed"
                                >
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
                                style={{
                                  backgroundColor: palette.doneBtnBg,
                                  color: palette.doneBtnText,
                                }}
                                className="py-1.5 px-2 rounded-xl font-black text-xs flex items-center justify-center gap-1 cursor-pointer active:scale-95 transition-all"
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
                                style={{
                                  backgroundColor: palette.editBtnBg,
                                  borderColor: palette.editBtnBorder,
                                  color: palette.editBtnText,
                                  borderWidth: '1px',
                                  borderStyle: 'solid',
                                }}
                                className="py-1.5 px-2 rounded-xl font-bold text-xs flex items-center justify-center gap-1 cursor-pointer active:scale-95 transition-all"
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
                                    style={{
                                      backgroundColor: palette.secondaryBtnBg,
                                      borderColor: palette.secondaryBtnBorder,
                                      color: palette.secondaryBtnText,
                                      borderWidth: '1px',
                                      borderStyle: 'solid',
                                    }}
                                    className={`w-9 shrink-0 py-1.5 rounded-xl font-black text-sm leading-none flex items-center justify-center transition-all ${
                                      itemSnoozeMins <= 5 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'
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
                                    style={{
                                      backgroundColor: palette.secondaryBtnBg,
                                      borderColor: palette.snoozeBtnBorder,
                                      color: palette.secondaryBtnText,
                                      borderWidth: isMonolineCarbon ? '1px' : '2px',
                                      borderStyle: 'solid',
                                    }}
                                    className="flex-1 min-w-0 py-1.5 px-2 rounded-xl font-bold text-xs flex items-center justify-center gap-1 cursor-pointer active:scale-95 transition-all"
                                  >
                                    <Clock style={{ color: palette.accentColor }} className="w-3.5 h-3.5 shrink-0" />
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
                                    style={{
                                      backgroundColor: palette.secondaryBtnBg,
                                      borderColor: palette.secondaryBtnBorder,
                                      color: palette.secondaryBtnText,
                                      borderWidth: '1px',
                                      borderStyle: 'solid',
                                    }}
                                    className={`w-9 shrink-0 py-1.5 rounded-xl font-black text-sm leading-none flex items-center justify-center transition-all ${
                                      itemSnoozeMins >= 120 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'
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
                    style={{ borderTopColor: palette.subCardBorder }}
                    className="space-y-2 pt-2 border-t shrink-0"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCompleteAllBundled();
                      }}
                      style={{
                        backgroundColor: palette.doneBtnBg,
                        color: palette.doneBtnText,
                      }}
                      className="w-full min-h-[48px] py-2.5 px-4 rounded-2xl font-black text-sm sm:text-base transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-2 shadow-lg"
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
                        style={{
                          backgroundColor: palette.secondaryBtnBg,
                          borderColor: palette.secondaryBtnBorder,
                          color: palette.secondaryBtnText,
                          borderWidth: '1px',
                          borderStyle: 'solid',
                        }}
                        className={`w-11 shrink-0 min-h-[44px] rounded-2xl font-black text-base leading-none flex items-center justify-center transition-all ${
                          batchSnoozeMinutes <= 5 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'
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
                        style={{
                          backgroundColor: palette.secondaryBtnBg,
                          borderColor: palette.snoozeBtnBorder,
                          color: palette.secondaryBtnText,
                          borderWidth: isMonolineCarbon ? '1px' : '2px',
                          borderStyle: 'solid',
                        }}
                        className="flex-1 min-w-0 min-h-[44px] py-2 px-3 rounded-2xl font-bold text-xs sm:text-sm transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5"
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
                        style={{
                          backgroundColor: palette.secondaryBtnBg,
                          borderColor: palette.secondaryBtnBorder,
                          color: palette.secondaryBtnText,
                          borderWidth: '1px',
                          borderStyle: 'solid',
                        }}
                        className={`w-11 shrink-0 min-h-[44px] rounded-2xl font-black text-base leading-none flex items-center justify-center transition-all ${
                          batchSnoozeMinutes >= 120 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'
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
                  {/* Scrollable Middle Region so arbitrarily long titles/descriptions never push buttons off-screen */}
                  <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-3 py-1 px-0.5">
                  {/* Centered Pulsing App Emblem */}
                  <div className="flex flex-col items-center justify-center pt-1 pb-1">
                    {isGeofenceAlarm ? (
                      <div
                        style={{
                          backgroundColor: palette.badgeBg,
                          borderColor: palette.accentColor,
                          borderWidth: isMonolineCarbon ? '1px' : '2px',
                          borderStyle: 'solid',
                        }}
                        className="relative w-20 h-20 rounded-3xl flex items-center justify-center shrink-0 overflow-visible shadow-xl"
                      >
                        <span
                          style={{ backgroundColor: palette.pingColor }}
                          className="animate-ping absolute inline-flex h-full w-full rounded-3xl"
                        />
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
                          style={{
                            backgroundColor: palette.doneBtnBg,
                            borderColor: palette.cardBg,
                            color: palette.doneBtnText,
                            borderWidth: '2px',
                            borderStyle: 'solid',
                          }}
                          className="absolute -top-2 -right-2 z-20 w-7 h-7 rounded-full flex items-center justify-center shadow-md"
                        >
                          <MapPin className="w-4 h-4" />
                        </motion.div>
                      </div>
                    ) : (
                      <div
                        style={{
                          backgroundColor: palette.badgeBg,
                          borderColor: palette.accentColor,
                          color: palette.accentColor,
                          borderWidth: isMonolineCarbon ? '1px' : '2px',
                          borderStyle: 'solid',
                        }}
                        className="relative w-20 h-20 rounded-3xl flex items-center justify-center shrink-0 overflow-visible shadow-xl"
                      >
                        {!isAudioMuted && (
                          <span
                            style={{ backgroundColor: palette.pingColor }}
                            className="animate-ping absolute inline-flex h-full w-full rounded-3xl"
                          />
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
                      style={{
                        backgroundColor: palette.innerBoxBg,
                        borderColor: palette.accentColor,
                        borderWidth: '1px',
                        borderStyle: 'solid',
                      }}
                      className="px-4 py-3.5 rounded-2xl"
                    >
                      <h2
                        style={{ color: palette.titleColor }}
                        className="text-xl sm:text-2xl font-black tracking-tight leading-snug break-words [overflow-wrap:anywhere]"
                      >
                        {activePrimary.title}
                      </h2>
                    </div>

                    <div
                      style={{ color: palette.mutedColor }}
                      className="text-xs sm:text-sm font-bold flex items-center justify-center gap-2 flex-wrap"
                    >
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
                      <p
                        style={{ color: palette.bodyColor }}
                        className="text-xs sm:text-sm font-medium leading-relaxed pt-1 break-words [overflow-wrap:anywhere]"
                      >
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
                          style={{
                            backgroundColor: palette.directionsBtnBg,
                            borderColor: palette.directionsBtnBorder,
                            color: palette.directionsBtnText,
                            borderWidth: '1px',
                            borderStyle: 'solid',
                          }}
                          className="w-full mt-2 min-h-[42px] py-2.5 px-3 rounded-xl font-bold text-xs sm:text-sm transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5"
                        >
                          <Navigation className="w-4 h-4 shrink-0" />
                          <span>{isEn ? 'Directions in Google Maps' : 'مسیریابی در گوگل‌مپ'}</span>
                        </button>
                      )}
                  </div>
                  </div>

                  {/* Primary + Secondary Action Buttons */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="space-y-2.5 pt-1 shrink-0"
                  >
                    {/* 1. Primary Full-Width Done Button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCompleteSingle(activePrimary.id);
                      }}
                      style={{
                        backgroundColor: palette.doneBtnBg,
                        color: palette.doneBtnText,
                      }}
                      className="w-full min-h-[50px] py-3 px-4 rounded-2xl font-black text-sm sm:text-base transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-2 shadow-lg"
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
                        style={{
                          backgroundColor: palette.secondaryBtnBg,
                          borderColor: palette.secondaryBtnBorder,
                          color: palette.secondaryBtnText,
                          borderWidth: '1px',
                          borderStyle: 'solid',
                        }}
                        className={`w-11 shrink-0 min-h-[46px] rounded-2xl font-black text-base leading-none flex items-center justify-center transition-all ${
                          singleSnoozeMinutes <= 5 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'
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
                        style={{
                          backgroundColor: palette.secondaryBtnBg,
                          borderColor: palette.snoozeBtnBorder,
                          color: palette.secondaryBtnText,
                          borderWidth: isMonolineCarbon ? '1px' : '2px',
                          borderStyle: 'solid',
                        }}
                        className="flex-1 min-w-0 min-h-[46px] py-2.5 px-3 rounded-2xl font-bold text-xs sm:text-sm transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5"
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
                        style={{
                          backgroundColor: palette.secondaryBtnBg,
                          borderColor: palette.secondaryBtnBorder,
                          color: palette.secondaryBtnText,
                          borderWidth: '1px',
                          borderStyle: 'solid',
                        }}
                        className={`w-11 shrink-0 min-h-[46px] rounded-2xl font-black text-base leading-none flex items-center justify-center transition-all ${
                          singleSnoozeMinutes >= 120 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'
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
                      style={{
                        backgroundColor: palette.editBtnBg,
                        borderColor: palette.editBtnBorder,
                        color: palette.editBtnText,
                        borderWidth: '1px',
                        borderStyle: 'solid',
                      }}
                      className="w-full min-h-[46px] py-2.5 px-3 rounded-2xl font-bold text-xs sm:text-sm transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5"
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


