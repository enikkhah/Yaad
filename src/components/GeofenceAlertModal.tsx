import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import { AppTheme } from '../types';
import { getAlertThemePalette } from '../utils/alertThemePalette';
import { LivePolarRadar } from './LivePolarRadar';
import appIcon from '../assets/images/icon.png';
import {
  acknowledgeGeofenceAlert,
  calculateHaversineDistance,
  dismissActiveGeofenceStatusBarNotification,
  EvaluatedGeofenceAlertItem,
  expireInAppGeofenceVisualPhase,
  GEOFENCE_IN_APP_VISUAL_MAX_MS,
  GeofenceScenarioPhase,
  getGeofenceMinimizedState,
  openGoogleMapsDirections,
  pauseGeofenceAlertTemporarily,
  setGeofenceMinimizedState,
  snoozeGeofenceAlertPassThrough,
  toggleGeofenceAlertMute,
} from '../utils/geofenceManager';
import {
  computeSubmarineSonarIntervalMs,
  setSubmarineSonarMuted,
  SonarScenarioMode,
  stopAlarmRinging,
  stopSubmarineSonarLoop,
  updateSubmarineSonarDistance,
} from '../utils/audio';
import { toPersianDigits } from '../utils/jalali';

export interface GeofenceAlertData extends Partial<EvaluatedGeofenceAlertItem> {
  id: string;
  targetType: 'location' | 'reminder';
  targetId: string;
  locationTitle: string;
  description?: string;
  triggerType: 'enter' | 'exit' | 'arrived_under_10m';
  initialDistance: number;
  radius: number;
  latitude: number;
  longitude: number;
}

interface GeofenceAlertModalProps {
  alert?: GeofenceAlertData | null;
  alerts?: GeofenceAlertData[];
  userPosition?: { latitude: number; longitude: number } | null;
  language?: 'fa' | 'en';
  theme?: AppTheme;
  onGotIt: (targetId?: string, locationTitle?: string) => void;
  onSnoozePassThrough?: (alert: GeofenceAlertData, snoozeMinutes?: number) => void;
  onAutoTurnOffVisual?: (alert: GeofenceAlertData) => void;
  onEditRadius: (alert: GeofenceAlertData) => void;
  onStartDirections?: (alert: GeofenceAlertData) => void;
  onMinimizedChange?: (minimized: boolean) => void;
}

export const GeofenceAlertModal: React.FC<GeofenceAlertModalProps> = ({
  alert,
  alerts,
  userPosition,
  language = 'fa',
  theme,
  onGotIt,
  onSnoozePassThrough,
  onAutoTurnOffVisual,
  onEditRadius,
  onStartDirections,
  onMinimizedChange,
}) => {
  const isEn = language === 'en';
  const palette = getAlertThemePalette(theme);
  const isMonolineCarbon = palette.isMonoline;
  const [liveUserPos, setLiveUserPos] = useState<{ latitude: number; longitude: number } | null>(
    userPosition || null
  );
  const [mutedMap, setMutedMap] = useState<Record<string, boolean>>({});
  const [snoozeMinutesMap, setSnoozeMinutesMap] = useState<Record<string, number>>({});
  const [isMinimized, setIsMinimized] = useState<boolean>(() => {
    const firstId = alerts?.[0]?.targetId || alert?.targetId;
    return getGeofenceMinimizedState(firstId);
  });
  const dragBoundsRef = useRef<HTMLDivElement | null>(null);
  const wasDraggedRef = useRef<boolean>(false);
  const dragResetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (userPosition) {
      setLiveUserPos(userPosition);
    }
  }, [userPosition?.latitude, userPosition?.longitude]);

  // Normalize single or multiple alerts into a priority-sorted list (shortest targetDistance at index 0)
  const sortedAlerts = useMemo<GeofenceAlertData[]>(() => {
    const rawList: GeofenceAlertData[] =
      alerts && alerts.length > 0 ? alerts : alert ? [alert] : [];
    if (rawList.length === 0) return [];

    const enriched = rawList.map((item) => {
      const liveDist =
        typeof item.initialDistance === 'number' && Number.isFinite(item.initialDistance)
          ? item.initialDistance
          : liveUserPos
          ? calculateHaversineDistance(
              liveUserPos.latitude,
              liveUserPos.longitude,
              item.latitude,
              item.longitude
            )
          : 0;
      const safeRad = Math.max(20, item.radius || 200);
      const triggerOn = item.triggerOn || (item.triggerType === 'exit' ? 'exit' : 'enter');
      const computedTargetDist =
        item.targetDistance !== undefined
          ? item.targetDistance
          : triggerOn === 'enter'
          ? liveDist
          : Math.abs(safeRad - liveDist);

      const sonarMode: SonarScenarioMode =
        item.sonarMode || (triggerOn === 'exit' ? 'exit' : 'enter');
      const sonarIntervalMs =
        item.sonarIntervalMs || computeSubmarineSonarIntervalMs(liveDist, safeRad, sonarMode);

      const cleanTargetId = item.targetId.replace(/^(loc_|rem_)/, '');
      const isMuted =
        mutedMap[cleanTargetId] !== undefined
          ? mutedMap[cleanTargetId]
          : Boolean(item.isAudioMuted);

      return {
        ...item,
        initialDistance: liveDist,
        targetDistance: computedTargetDist,
        sonarMode,
        sonarIntervalMs,
        isAudioMuted: isMuted,
        playAudio: item.playAudio !== false && !isMuted && !item.isVisualOnly,
      };
    });

    enriched.sort((a, b) => {
      const tdA = a.targetDistance ?? a.initialDistance;
      const tdB = b.targetDistance ?? b.initialDistance;
      if (tdA !== tdB) return tdA - tdB;
      return a.initialDistance - b.initialDistance;
    });

    return enriched;
  }, [alerts, alert, liveUserPos, mutedMap]);

  const topPriorityAlert = sortedAlerts[0] || null;
  const isMultiMode = sortedAlerts.length > 1;

  // 1) Whenever in-app geofence alert is active, immediately dismiss any overlapping Android status-bar / heads-up notification
  useEffect(() => {
    if (sortedAlerts.length === 0) return;
    dismissActiveGeofenceStatusBarNotification();
    const handleVisibilityOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        dismissActiveGeofenceStatusBarNotification();
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [sortedAlerts.length, topPriorityAlert?.targetId, topPriorityAlert?.scenarioPhase]);

  // 2) Synchronize minimized floating button state across out-of-app Android popup and in-app modal
  useEffect(() => {
    if (!topPriorityAlert) return;
    const syncMinimizedFromBridge = () => {
      const nextMin = getGeofenceMinimizedState(topPriorityAlert.targetId);
      setIsMinimized((prev) => {
        if (nextMin && !prev) {
          setSubmarineSonarMuted(true);
          stopSubmarineSonarLoop();
        }
        return nextMin;
      });
    };
    syncMinimizedFromBridge();

    const handleNativeMinimizeEvent = (e: Event) => {
      const customEv = e as CustomEvent<{ itemId?: string; minimized?: boolean }>;
      if (customEv.detail && typeof customEv.detail.minimized === 'boolean') {
        const minVal = Boolean(customEv.detail.minimized);
        setGeofenceMinimizedState(
          customEv.detail.itemId || topPriorityAlert.targetId,
          minVal,
          false
        );
        if (minVal) {
          setSubmarineSonarMuted(true);
          stopSubmarineSonarLoop();
        }
        setIsMinimized(minVal);
      } else {
        syncMinimizedFromBridge();
      }
    };

    window.addEventListener('yaad:set-geofence-minimized', handleNativeMinimizeEvent);
    window.addEventListener('focus', syncMinimizedFromBridge);
    document.addEventListener('visibilitychange', syncMinimizedFromBridge);
    return () => {
      window.removeEventListener('yaad:set-geofence-minimized', handleNativeMinimizeEvent);
      window.removeEventListener('focus', syncMinimizedFromBridge);
      document.removeEventListener('visibilitychange', syncMinimizedFromBridge);
    };
  }, [topPriorityAlert?.targetId]);

  useEffect(() => {
    onMinimizedChange?.(sortedAlerts.length > 0 && isMinimized);
  }, [isMinimized, sortedAlerts.length, onMinimizedChange]);

  useEffect(() => {
    return () => {
      if (dragResetTimerRef.current) {
        window.clearTimeout(dragResetTimerRef.current);
      }
    };
  }, []);

  // Clear per-item mute & snooze overrides when all active alerts close
  useEffect(() => {
    if (sortedAlerts.length === 0) {
      setMutedMap({});
      setSnoozeMinutesMap({});
    }
  }, [sortedAlerts.length]);

  // 3) 10-Second Auto-Turn-Off Timer for terminal visual-only alert phases (enter_center_visual_10s / exit_crossed_visual_10s)
  // Keep running even if modal is minimized so expired banners close automatically instead of stalling/restarting on restore.
  const isTerminalVisualPhase =
    topPriorityAlert?.scenarioPhase === 'enter_center_visual_10s' ||
    topPriorityAlert?.scenarioPhase === 'exit_crossed_visual_10s' ||
    Boolean(topPriorityAlert?.isVisualOnly);
  const activeVisualPhaseKey = topPriorityAlert
    ? `${topPriorityAlert.targetId}_${topPriorityAlert.scenarioPhase || topPriorityAlert.triggerType}`
    : '';
  useEffect(() => {
    if (!topPriorityAlert || !isTerminalVisualPhase) return;
    const targetAlert = topPriorityAlert;
    const timeoutMs =
      typeof targetAlert.phaseRemainingSeconds === 'number' &&
      targetAlert.phaseRemainingSeconds > 0 &&
      targetAlert.phaseRemainingSeconds <= 10
        ? Math.max(500, targetAlert.phaseRemainingSeconds * 1000)
        : GEOFENCE_IN_APP_VISUAL_MAX_MS;

    const timerId = window.setTimeout(() => {
      expireInAppGeofenceVisualPhase(targetAlert.targetId, targetAlert.scenarioPhase);
      setGeofenceMinimizedState(targetAlert.targetId, false, true);
      if (sortedAlerts.length <= 1) {
        setIsMinimized(false);
      }
      stopSubmarineSonarLoop();
      stopAlarmRinging();
      if (onAutoTurnOffVisual) {
        onAutoTurnOffVisual(targetAlert);
      }
    }, timeoutMs);

    return () => {
      window.clearTimeout(timerId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeVisualPhaseKey, isTerminalVisualPhase]);

  const getSnoozeMinutes = (targetId: string): number => {
    const cleanId = targetId.replace(/^(loc_|rem_)/, '');
    const val = snoozeMinutesMap[cleanId];
    return typeof val === 'number' && val >= 5 ? val : 5;
  };

  const stepSnoozeMinutes = (targetId: string, delta: number) => {
    const cleanId = targetId.replace(/^(loc_|rem_)/, '');
    setSnoozeMinutesMap((prev) => {
      const current = typeof prev[cleanId] === 'number' && prev[cleanId] >= 5 ? prev[cleanId] : 5;
      const next = Math.min(120, Math.max(5, current + delta));
      if (next === current) return prev;
      return { ...prev, [cleanId]: next };
    });
  };

  const handleStopItemOperation = (item: GeofenceAlertData) => {
    const cleanId = item.targetId.replace(/^(loc_|rem_)/, '');
    setMutedMap((prev) => {
      if (!(cleanId in prev)) return prev;
      const next = { ...prev };
      delete next[cleanId];
      return next;
    });
    setSnoozeMinutesMap((prev) => {
      if (!(cleanId in prev)) return prev;
      const next = { ...prev };
      delete next[cleanId];
      return next;
    });
    setGeofenceMinimizedState(item.targetId, false, true);
    if (sortedAlerts.length <= 1) {
      setSubmarineSonarMuted(false);
      stopSubmarineSonarLoop();
      stopAlarmRinging();
      setIsMinimized(false);
    }
    acknowledgeGeofenceAlert(item.targetId);
    onGotIt(item.targetId, item.locationTitle);
  };

  const handleCloseAllCompletely = () => {
    setMutedMap({});
    setSnoozeMinutesMap({});
    setSubmarineSonarMuted(false);
    stopSubmarineSonarLoop();
    stopAlarmRinging();
    setIsMinimized(false);
    sortedAlerts.forEach((item) => {
      setGeofenceMinimizedState(item.targetId, false, true);
      acknowledgeGeofenceAlert(item.targetId);
      onGotIt(item.targetId, item.locationTitle);
    });
  };

  const handleMinimizeModal = () => {
    setSubmarineSonarMuted(true);
    stopSubmarineSonarLoop();
    setIsMinimized(true);
    if (topPriorityAlert) {
      setGeofenceMinimizedState(topPriorityAlert.targetId, true, true);
    }
  };

  const handleRestoreMinimizedModal = () => {
    setIsMinimized(false);
    if (topPriorityAlert) {
      setGeofenceMinimizedState(topPriorityAlert.targetId, false, true);
      const cleanId = topPriorityAlert.targetId.replace(/^(loc_|rem_)/, '');
      const explicitlyMuted = Boolean(mutedMap[cleanId] ?? topPriorityAlert.isAudioMuted);
      setSubmarineSonarMuted(explicitlyMuted);
      if (!explicitlyMuted && !topPriorityAlert.isVisualOnly && topPriorityAlert.playAudio !== false) {
        updateSubmarineSonarDistance(
          topPriorityAlert.initialDistance,
          topPriorityAlert.radius || 200,
          topPriorityAlert.sonarMode || 'enter'
        );
      }
    }
  };

  const handleSnoozePassThroughItem = (item: GeofenceAlertData) => {
    const snoozeMinutes = getSnoozeMinutes(item.targetId);
    const cleanId = item.targetId.replace(/^(loc_|rem_)/, '');
    setSnoozeMinutesMap((prev) => {
      if (!(cleanId in prev)) return prev;
      const next = { ...prev };
      delete next[cleanId];
      return next;
    });
    setGeofenceMinimizedState(item.targetId, false, true);
    if (sortedAlerts.length <= 1) {
      setSubmarineSonarMuted(false);
      stopSubmarineSonarLoop();
      stopAlarmRinging();
      setIsMinimized(false);
    }
    snoozeGeofenceAlertPassThrough(item.targetId, snoozeMinutes * 60_000);
    if (onSnoozePassThrough) {
      onSnoozePassThrough(item, snoozeMinutes);
    } else {
      onGotIt(item.targetId, item.locationTitle);
    }
  };

  const handleEditItem = (item: GeofenceAlertData) => {
    stopSubmarineSonarLoop();
    stopAlarmRinging();
    pauseGeofenceAlertTemporarily(item.targetId, 'edit');
    onEditRadius(item);
  };

  const handleDirectionsItem = (item: GeofenceAlertData) => {
    if (sortedAlerts.length <= 1) {
      stopSubmarineSonarLoop();
      stopAlarmRinging();
    }
    pauseGeofenceAlertTemporarily(item.targetId, 'directions');
    if (onStartDirections) {
      onStartDirections(item);
    }
    openGoogleMapsDirections(item.latitude, item.longitude, item.locationTitle);
  };

  const handleToggleMuteItem = (item: GeofenceAlertData) => {
    const cleanId = item.targetId.replace(/^(loc_|rem_)/, '');
    const currentMuted =
      mutedMap[cleanId] !== undefined ? mutedMap[cleanId] : Boolean(item.isAudioMuted);
    const nextMuted = !currentMuted;
    setSubmarineSonarMuted(nextMuted);
    toggleGeofenceAlertMute(item.targetId, nextMuted);
    setMutedMap((prev) => ({ ...prev, [cleanId]: nextMuted }));
    if (nextMuted) {
      stopSubmarineSonarLoop();
    } else if (
      topPriorityAlert &&
      topPriorityAlert.targetId === item.targetId &&
      !item.isVisualOnly &&
      item.playAudio !== false
    ) {
      updateSubmarineSonarDistance(
        item.initialDistance,
        item.radius || 200,
        item.sonarMode || 'enter'
      );
    }
  };

  const formatMetersOnly = (meters: number): { value: string; unit: string } => {
    const m = Math.max(0, Math.round(meters));
    return {
      value: isEn ? String(m) : toPersianDigits(m),
      unit: isEn ? 'm' : 'متر',
    };
  };

  const getConciseStatusText = (item: GeofenceAlertData): string => {
    const phase: GeofenceScenarioPhase | undefined = item.scenarioPhase;

    if (item.customMessage && item.customMessage.trim()) {
      return item.customMessage.trim();
    }
    if (item.visualBannerMessage) {
      return item.visualBannerMessage;
    }
    if (phase === 'enter_center_5hz' || phase === 'enter_center_visual_10s') {
      return isEn
        ? `Arrived at central zone of «${item.locationTitle}»`
        : `رسیدن به ناحیه مرکزی «${item.locationTitle}»`;
    }
    if (phase === 'exit_border_5hz' || phase === 'exit_crossed_visual_10s') {
      return isEn
        ? `Exited geofence «${item.locationTitle}»`
        : `خارج شدن از حصار مکانی «${item.locationTitle}»`;
    }
    if (phase === 'exit_moving_out' || item.triggerType === 'exit' || item.triggerOn === 'exit') {
      return isEn
        ? `Exiting «${item.locationTitle}»`
        : `در حال خروج از حصار مکانی «${item.locationTitle}»`;
    }
    return isEn
      ? `Entered «${item.locationTitle}»`
      : `ورود به حصار مکانی «${item.locationTitle}»`;
  };

  if (sortedAlerts.length === 0) return null;

  const primaryItem = sortedAlerts[0];
  const primaryIntervalMs = primaryItem.sonarIntervalMs || 6000;
  const isPrimary5Hz = !primaryItem.isVisualOnly && primaryIntervalMs <= 200;
  const primaryRadarMode: 'enter' | 'exit' =
    primaryItem.sonarMode === 'exit' ||
    primaryItem.triggerType === 'exit' ||
    primaryItem.triggerOn === 'exit' ||
    primaryItem.scenarioPhase?.startsWith('exit')
      ? 'exit'
      : 'enter';

  return (
    <>
      <div
        ref={dragBoundsRef}
        aria-hidden="true"
        className="fixed inset-2 pointer-events-none"
      />
      <AnimatePresence>
        {isMinimized ? (
          <motion.div
            key="geofence-minimized-floating-btn"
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
            className="fixed bottom-24 left-4 z-[115] select-none touch-none"
            dir="ltr"
          >
            <div className="relative">
              {/* Top-Left Corner Close Badge (X) attached directly to the button border */}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseAllCompletely();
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
                  handleRestoreMinimizedModal();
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

              {(() => {
                const distF = formatMetersOnly(primaryItem.initialDistance);
                return (
                  <span
                    style={{
                      backgroundColor: palette.bubbleBadgeBg,
                      borderColor: palette.bubbleBadgeBorder,
                      color: palette.bubbleBadgeText,
                      borderWidth: '1px',
                      borderStyle: 'solid',
                    }}
                    className="w-full rounded-lg px-1 py-0.5 text-[10px] font-black truncate text-center leading-tight tabular-nums"
                    dir={isEn ? 'ltr' : 'rtl'}
                  >
                    {isMultiMode
                      ? isEn
                        ? `${sortedAlerts.length} Locs`
                        : `${toPersianDigits(sortedAlerts.length)} مکان`
                      : `${distF.value} ${distF.unit}`}
                  </span>
                );
              })()}
            </button>
          </div>
        </motion.div>
      ) : (
        <motion.div
          key="geofence-fullscreen-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.16, ease: 'easeOut' }}
          className={`fixed inset-0 z-[110] flex items-center justify-center select-none ${
            !isMultiMode ? 'px-[6px] pt-[14px] pb-[10px]' : 'px-[12px] pt-[24px] pb-[16px]'
          }`}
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
          {!isMultiMode ? (
            /* =====================================================================
               SINGLE CONCISE GEOFENCE ALERT CARD (100% PARITY WITH NATIVE POPUP):
               0. TopWindowControlBar: ✕ | 📍 رادار هوشمند یاد | —
               1. topTitleBox: Location Name (28px) + Short Status
               2. LivePolarRadar + Distance Card
               3. Snooze + Fixed 2x2 Action Buttons Grid
               ===================================================================== */
            <motion.div
              key={primaryItem.id}
              initial={{ opacity: 0, y: 12, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.97 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              style={{
                willChange: 'transform, opacity',
                backgroundColor: palette.cardBg,
                borderColor: palette.cardBorder,
                borderWidth: isMonolineCarbon ? '1px' : '2.2px',
                borderStyle: 'solid',
                boxShadow: palette.cardShadow,
              }}
              onClick={(e) => e.stopPropagation()}
              className={`w-full max-w-md h-full max-h-[calc(100dvh-24px)] overflow-hidden px-[8px] pt-[8px] pb-[10px] flex flex-col justify-between items-center text-center ${
                isMonolineCarbon ? 'rounded-2xl' : 'rounded-[24px]'
              }`}
            >
              {/* Top Window Control Bar: Left = Close (✕), Center = 📍 رادار هوشمند یاد, Right = Minimize (—) */}
              <div className="w-full flex items-center justify-between mb-[6px] shrink-0" dir="ltr">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseAllCompletely();
                  }}
                  style={{
                    backgroundColor: palette.closeBtnBg,
                    borderColor: palette.closeBtnBorder,
                    color: palette.closeBtnText,
                    borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                    borderStyle: 'solid',
                  }}
                  className="w-[34px] h-[34px] rounded-[12px] text-[15px] font-bold flex items-center justify-center shrink-0 cursor-pointer active:scale-90 transition-transform"
                  title={isEn ? 'Close completely' : 'بستن کامل'}
                  aria-label={isEn ? 'Close completely' : 'بستن کامل'}
                >
                  ✕
                </button>

                <span
                  style={{ color: palette.accentColor }}
                  className="flex-1 px-[8px] text-[12.5px] font-bold truncate text-center"
                  dir={isEn ? 'ltr' : 'rtl'}
                >
                  {isMonolineCarbon
                    ? isEn
                      ? 'YAAD Live Radar'
                      : 'رادار هوشمند یاد'
                    : isEn
                    ? '📍 YAAD Live Radar'
                    : '📍 رادار هوشمند یاد'}
                </span>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleMinimizeModal();
                  }}
                  style={{
                    backgroundColor: palette.minBtnBg,
                    borderColor: palette.minBtnBorder,
                    color: palette.minBtnText,
                    borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                    borderStyle: 'solid',
                  }}
                  className="w-[34px] h-[34px] rounded-[12px] text-[15px] font-bold flex items-center justify-center shrink-0 cursor-pointer active:scale-90 transition-transform"
                  title={isEn ? 'Minimize temporarily' : 'مینیمایز (بستن موقت)'}
                  aria-label={isEn ? 'Minimize temporarily' : 'مینیمایز (بستن موقت)'}
                >
                  —
                </button>
              </div>

              {/* 1. TOP SECTION: Location Name + Short Status Phrase */}
              <div
                style={{
                  backgroundColor: palette.innerBoxBg,
                  borderColor: palette.accentColor,
                  borderWidth: isMonolineCarbon ? '1px' : '1.8px',
                  borderStyle: 'solid',
                }}
                className={`w-full px-[12px] py-[10px] flex flex-col items-center justify-center shrink-0 ${
                  isMonolineCarbon ? 'rounded-2xl' : 'rounded-[16px]'
                }`}
              >
                <h2
                  style={{ color: palette.titleColor }}
                  className="w-full min-w-0 text-[28px] leading-[1.15] font-black line-clamp-2 break-words [overflow-wrap:anywhere]"
                >
                  {primaryItem.locationTitle}
                </h2>
                <p
                  style={{ color: palette.statusSubtleColor }}
                  className="w-full text-[12.5px] font-bold mt-[3px] line-clamp-2 break-words [overflow-wrap:anywhere]"
                >
                  {getConciseStatusText(primaryItem)}
                </p>
              </div>

              {/* 2. CENTER SECTION: Expanded Live Polar Trajectory Radar + Distance Box */}
              <div className="w-full flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center">
                <div className="w-full max-w-[min(calc(100vw-44px),36dvh)] mx-auto flex items-center justify-center">
                  <LivePolarRadar
                    locationTitle={primaryItem.locationTitle}
                    distanceMeters={primaryItem.initialDistance}
                    radiusMeters={primaryItem.radius || 200}
                    targetLat={primaryItem.latitude}
                    targetLon={primaryItem.longitude}
                    userLat={liveUserPos?.latitude}
                    userLon={liveUserPos?.longitude}
                    mode={primaryRadarMode}
                    is5Hz={isPrimary5Hz}
                    isVisualOnly={Boolean(primaryItem.isVisualOnly)}
                    language={language}
                    theme={theme}
                  />
                </div>

                {(() => {
                  const distFormatted = formatMetersOnly(primaryItem.initialDistance);
                  const radiusFormatted = formatMetersOnly(primaryItem.radius || 200);
                  return (
                    <div
                      style={{
                        backgroundColor: palette.distBoxBg,
                        borderColor: palette.distBoxBorder,
                        borderWidth: isMonolineCarbon ? '1px' : '1.8px',
                        borderStyle: 'solid',
                      }}
                      className={`w-full px-[16px] py-[8px] mt-[6px] flex flex-col items-center justify-center tabular-nums shrink-0 ${
                        isMonolineCarbon ? 'rounded-2xl' : 'rounded-[16px]'
                      }`}
                    >
                      <div className="flex items-baseline justify-center gap-1.5 leading-none">
                        <span
                          style={{ color: palette.distValueColor }}
                          className="text-[31px] font-black leading-none"
                        >
                          {distFormatted.value}
                        </span>
                        <span
                          style={{ color: palette.distUnitColor }}
                          className="text-[24px] font-black leading-none"
                        >
                          {distFormatted.unit}
                        </span>
                      </div>
                      <div
                        style={{ color: palette.mutedColor }}
                        className="text-[11.5px] font-bold mt-[2px] leading-tight"
                      >
                        {isEn
                          ? `Geofence Radius: ${radiusFormatted.value} ${radiusFormatted.unit}`
                          : `شعاع حصار: ${radiusFormatted.value} ${radiusFormatted.unit}`}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* 3. BOTTOM SECTION: Prominent Snooze Button (-/+ 5m steps) + 4 Buttons in Fixed 2x2 Grid */}
              <div className="w-full shrink-0">
                {(() => {
                  const mins = getSnoozeMinutes(primaryItem.targetId);
                  return (
                    <div className="w-full mt-[6px] flex items-stretch gap-[5px]" dir="ltr">
                      <button
                        type="button"
                        disabled={mins <= 5}
                        onClick={(e) => {
                          e.stopPropagation();
                          stepSnoozeMinutes(primaryItem.targetId, -5);
                        }}
                        aria-label={isEn ? 'Decrease snooze by 5 minutes' : 'کاهش ۵ دقیقه‌ای اسنوز'}
                        style={{
                          backgroundColor: palette.secondaryBtnBg,
                          borderColor: palette.secondaryBtnBorder,
                          color: palette.secondaryBtnText,
                          borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                          borderStyle: 'solid',
                        }}
                        className={`w-[42px] shrink-0 py-[10px] text-[17px] font-black leading-none flex items-center justify-center transition-transform ${
                          isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                        } ${mins <= 5 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'}`}
                      >
                        −
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSnoozePassThroughItem(primaryItem)}
                        dir={isEn ? 'ltr' : 'rtl'}
                        style={{
                          backgroundColor: palette.secondaryBtnBg,
                          borderColor: palette.snoozeBtnBorder,
                          color: palette.secondaryBtnText,
                          borderWidth: isMonolineCarbon ? '1px' : '2px',
                          borderStyle: 'solid',
                        }}
                        className={`flex-1 min-w-0 py-[10px] px-[8px] text-[13.5px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                          isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                        }`}
                      >
                        {isEn
                          ? `⏱ Not Now (${mins}m Snooze)`
                          : `⏱ الان نه (${toPersianDigits(mins)} دقیقه)`}
                      </button>
                      <button
                        type="button"
                        disabled={mins >= 120}
                        onClick={(e) => {
                          e.stopPropagation();
                          stepSnoozeMinutes(primaryItem.targetId, 5);
                        }}
                        aria-label={isEn ? 'Increase snooze by 5 minutes' : 'افزایش ۵ دقیقه‌ای اسنوز'}
                        style={{
                          backgroundColor: palette.secondaryBtnBg,
                          borderColor: palette.secondaryBtnBorder,
                          color: palette.secondaryBtnText,
                          borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                          borderStyle: 'solid',
                        }}
                        className={`w-[42px] shrink-0 py-[10px] text-[17px] font-black leading-none flex items-center justify-center transition-transform ${
                          isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                        } ${mins >= 120 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'}`}
                      >
                        +
                      </button>
                    </div>
                  );
                })()}

                <div className="w-full grid grid-cols-2 gap-[6px] mt-[5px]">
                  <button
                    type="button"
                    onClick={() => handleToggleMuteItem(primaryItem)}
                    style={{
                      backgroundColor: primaryItem.isAudioMuted ? palette.muteDisabledBg : palette.muteActiveBg,
                      borderColor: primaryItem.isAudioMuted ? palette.muteDisabledBorder : palette.muteActiveBorder,
                      color: primaryItem.isAudioMuted ? palette.muteDisabledText : palette.muteActiveText,
                      borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                      borderStyle: 'solid',
                    }}
                    className={`py-[8px] px-[6px] text-[12.5px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                      isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                    }`}
                  >
                    {primaryItem.isAudioMuted
                      ? isEn
                        ? '🔊 Unmute'
                        : '🔊 وصل صدا'
                      : isEn
                      ? '🔇 Mute'
                      : '🔇 قطع صدا'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleStopItemOperation(primaryItem)}
                    style={{
                      backgroundColor: palette.doneBtnBg,
                      color: palette.doneBtnText,
                      borderColor: isMonolineCarbon ? palette.doneBtnBg : 'transparent',
                      borderWidth: isMonolineCarbon ? '1px' : '0px',
                      borderStyle: 'solid',
                    }}
                    className={`py-[8px] px-[6px] text-[12.5px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                      isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                    }`}
                  >
                    {isEn ? '⏹ Stop' : '⏹ توقف'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDirectionsItem(primaryItem)}
                    style={{
                      backgroundColor: palette.directionsBtnBg,
                      borderColor: palette.directionsBtnBorder,
                      color: palette.directionsBtnText,
                      borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                      borderStyle: 'solid',
                    }}
                    className={`py-[8px] px-[6px] text-[12.5px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                      isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                    }`}
                  >
                    {isEn ? '🧭 Directions' : '🧭 مسیریابی'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleEditItem(primaryItem)}
                    style={{
                      backgroundColor: palette.editBtnBg,
                      borderColor: palette.editBtnBorder,
                      color: palette.editBtnText,
                      borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                      borderStyle: 'solid',
                    }}
                    className={`py-[8px] px-[6px] text-[12.5px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                      isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                    }`}
                  >
                    {isEn ? '✎ Edit' : '✎ ویرایش'}
                  </button>
                </div>
              </div>
            </motion.div>
          ) : (
            /* =====================================================================
               MULTI-GEOFENCE CONCISE STACKED CARDS (100% PARITY WITH NATIVE POPUP)
               ===================================================================== */
            <motion.div
              initial={{ opacity: 0, y: 12, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.97 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              style={{
                willChange: 'transform, opacity',
                backgroundColor: palette.cardBg,
                borderColor: palette.cardBorder,
                borderWidth: isMonolineCarbon ? '1px' : '2.2px',
                borderStyle: 'solid',
                boxShadow: palette.cardShadow,
              }}
              onClick={(e) => e.stopPropagation()}
              className={`w-full max-w-lg h-full max-h-[calc(100dvh-40px)] flex flex-col overflow-hidden px-[14px] pt-[12px] pb-[14px] ${
                isMonolineCarbon ? 'rounded-2xl' : 'rounded-[24px]'
              }`}
            >
              {/* Top Window Control Bar */}
              <div className="w-full flex items-center justify-between mb-[6px] shrink-0" dir="ltr">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseAllCompletely();
                  }}
                  style={{
                    backgroundColor: palette.closeBtnBg,
                    borderColor: palette.closeBtnBorder,
                    color: palette.closeBtnText,
                    borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                    borderStyle: 'solid',
                  }}
                  className="w-[34px] h-[34px] rounded-[12px] text-[15px] font-bold flex items-center justify-center shrink-0 cursor-pointer active:scale-90 transition-transform"
                  title={isEn ? 'Close completely' : 'بستن کامل'}
                  aria-label={isEn ? 'Close completely' : 'بستن کامل'}
                >
                  ✕
                </button>

                <span
                  style={{ color: palette.accentColor }}
                  className="flex-1 px-[8px] text-[12.5px] font-bold truncate text-center"
                  dir={isEn ? 'ltr' : 'rtl'}
                >
                  {isEn
                    ? `${isMonolineCarbon ? '' : '📍 '}${sortedAlerts.length} Active Geofences`
                    : `${isMonolineCarbon ? '' : '📍 '}${toPersianDigits(sortedAlerts.length)} یادآور مکانی فعال`}
                </span>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleMinimizeModal();
                  }}
                  style={{
                    backgroundColor: palette.minBtnBg,
                    borderColor: palette.minBtnBorder,
                    color: palette.minBtnText,
                    borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                    borderStyle: 'solid',
                  }}
                  className="w-[34px] h-[34px] rounded-[12px] text-[15px] font-bold flex items-center justify-center shrink-0 cursor-pointer active:scale-90 transition-transform"
                  title={isEn ? 'Minimize temporarily' : 'مینیمایز (بستن موقت)'}
                  aria-label={isEn ? 'Minimize temporarily' : 'مینیمایز (بستن موقت)'}
                >
                  —
                </button>
              </div>

              <div className="flex-1 overflow-y-auto space-y-[10px]">
                {sortedAlerts.map((item, idx) => {
                  const isTopPriority = idx === 0;
                  const distFormatted = formatMetersOnly(item.initialDistance);
                  const radiusFormatted = formatMetersOnly(item.radius || 200);
                  const statusStr = getConciseStatusText(item);

                  return (
                    <div
                      key={item.id || item.targetId}
                      style={{
                        backgroundColor: isTopPriority ? palette.subCardTopBg : palette.subCardBg,
                        borderColor: isTopPriority ? palette.accentColor : palette.subCardBorder,
                        borderWidth: isMonolineCarbon ? '1px' : isTopPriority ? '2px' : '1.2px',
                        borderStyle: 'solid',
                      }}
                      className={`w-full px-[14px] py-[12px] ${
                        isMonolineCarbon ? 'rounded-2xl' : 'rounded-[18px]'
                      }`}
                    >
                      {/* 1. Location Name + Live Distance Pill */}
                      <div className="flex items-center justify-between gap-[8px]">
                        <h3
                          style={{ color: palette.titleColor }}
                          className="flex-1 min-w-0 text-[24px] leading-tight font-black line-clamp-2 break-words [overflow-wrap:anywhere] text-start"
                        >
                          {item.locationTitle}
                        </h3>

                        <div
                          style={{
                            backgroundColor: palette.distBoxBg,
                            borderColor: palette.distBoxBorder,
                            borderWidth: isMonolineCarbon ? '1px' : '1.5px',
                            borderStyle: 'solid',
                          }}
                          className="shrink-0 px-[12px] py-[6px] tabular-nums leading-none flex items-baseline gap-1 rounded-[12px]"
                        >
                          <span
                            style={{ color: palette.distValueColor }}
                            className="text-[21px] font-black leading-none"
                          >
                            {distFormatted.value}
                          </span>
                          <span
                            style={{ color: palette.distUnitColor }}
                            className="text-[16px] font-black leading-none"
                          >
                            {distFormatted.unit}
                          </span>
                        </div>
                      </div>

                      {/* Radius Badge */}
                      <p
                        style={{ color: palette.mutedColor }}
                        className="text-[12px] font-bold mt-[4px] text-start"
                      >
                        {isEn
                          ? `Geofence Radius: ${radiusFormatted.value} ${radiusFormatted.unit}`
                          : `شعاع حصار: ${radiusFormatted.value} ${radiusFormatted.unit}`}
                      </p>

                      {/* 2. Concise Status Phrase */}
                      {statusStr && (
                        <p
                          style={{ color: palette.bodyColor }}
                          className="text-[13px] font-bold mt-[4px] text-start line-clamp-2 break-words [overflow-wrap:anywhere]"
                        >
                          {statusStr}
                        </p>
                      )}

                      {/* Prominent Pass-Through Snooze Button (-/+ 5m steps) */}
                      {(() => {
                        const mins = getSnoozeMinutes(item.targetId);
                        return (
                          <div className="w-full mt-[8px] flex items-stretch gap-[5px]" dir="ltr">
                            <button
                              type="button"
                              disabled={mins <= 5}
                              onClick={(e) => {
                                e.stopPropagation();
                                stepSnoozeMinutes(item.targetId, -5);
                              }}
                              aria-label={isEn ? 'Decrease snooze by 5 minutes' : 'کاهش ۵ دقیقه‌ای اسنوز'}
                              style={{
                                backgroundColor: palette.secondaryBtnBg,
                                borderColor: palette.secondaryBtnBorder,
                                color: palette.secondaryBtnText,
                                borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                                borderStyle: 'solid',
                              }}
                              className={`w-[40px] shrink-0 py-[10px] text-[17px] font-black leading-none flex items-center justify-center transition-transform ${
                                isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                              } ${mins <= 5 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'}`}
                            >
                              −
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSnoozePassThroughItem(item)}
                              dir={isEn ? 'ltr' : 'rtl'}
                              style={{
                                backgroundColor: palette.secondaryBtnBg,
                                borderColor: palette.snoozeBtnBorder,
                                color: palette.secondaryBtnText,
                                borderWidth: isMonolineCarbon ? '1px' : '2px',
                                borderStyle: 'solid',
                              }}
                              className={`flex-1 min-w-0 py-[10px] px-[8px] text-[13.5px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                                isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                              }`}
                            >
                              {isEn
                                ? `⏱ Not Now (${mins}m Snooze)`
                                : `⏱ الان نه (${toPersianDigits(mins)} دقیقه)`}
                            </button>
                            <button
                              type="button"
                              disabled={mins >= 120}
                              onClick={(e) => {
                                e.stopPropagation();
                                stepSnoozeMinutes(item.targetId, 5);
                              }}
                              aria-label={isEn ? 'Increase snooze by 5 minutes' : 'افزایش ۵ دقیقه‌ای اسنوز'}
                              style={{
                                backgroundColor: palette.secondaryBtnBg,
                                borderColor: palette.secondaryBtnBorder,
                                color: palette.secondaryBtnText,
                                borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                                borderStyle: 'solid',
                              }}
                              className={`w-[40px] shrink-0 py-[10px] text-[17px] font-black leading-none flex items-center justify-center transition-transform ${
                                isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                              } ${mins >= 120 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer active:scale-95'}`}
                            >
                              +
                            </button>
                          </div>
                        );
                      })()}

                      {/* 3. 4 Concise Buttons (قطع صدا، توقف، مسیریابی، ویرایش) */}
                      <div className="grid grid-cols-4 gap-[5px] mt-[6px]">
                        <button
                          type="button"
                          onClick={() => handleToggleMuteItem(item)}
                          style={{
                            backgroundColor: item.isAudioMuted ? palette.muteDisabledBg : palette.muteActiveBg,
                            borderColor: item.isAudioMuted ? palette.muteDisabledBorder : palette.muteActiveBorder,
                            color: item.isAudioMuted ? palette.muteDisabledText : palette.muteActiveText,
                            borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                            borderStyle: 'solid',
                          }}
                          className={`py-[10px] px-[4px] text-[12px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                            isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                          }`}
                        >
                          {item.isAudioMuted
                            ? isEn
                              ? '🔊 Unmute'
                              : '🔊 وصل صدا'
                            : isEn
                            ? '🔇 Mute'
                            : '🔇 قطع صدا'}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleStopItemOperation(item)}
                          style={{
                            backgroundColor: palette.doneBtnBg,
                            color: palette.doneBtnText,
                            borderColor: isMonolineCarbon ? palette.doneBtnBg : 'transparent',
                            borderWidth: isMonolineCarbon ? '1px' : '0px',
                            borderStyle: 'solid',
                          }}
                          className={`py-[10px] px-[4px] text-[12px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                            isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                          }`}
                        >
                          {isEn ? '⏹ Stop' : '⏹ توقف'}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDirectionsItem(item)}
                          style={{
                            backgroundColor: palette.directionsBtnBg,
                            borderColor: palette.directionsBtnBorder,
                            color: palette.directionsBtnText,
                            borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                            borderStyle: 'solid',
                          }}
                          className={`py-[10px] px-[4px] text-[12px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                            isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                          }`}
                        >
                          {isEn ? '🧭 Directions' : '🧭 مسیریابی'}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleEditItem(item)}
                          style={{
                            backgroundColor: palette.editBtnBg,
                            borderColor: palette.editBtnBorder,
                            color: palette.editBtnText,
                            borderWidth: isMonolineCarbon ? '1px' : '1.2px',
                            borderStyle: 'solid',
                          }}
                          className={`py-[10px] px-[4px] text-[12px] font-bold cursor-pointer active:scale-95 transition-transform flex items-center justify-center truncate ${
                            isMonolineCarbon ? 'rounded-2xl' : 'rounded-[14px]'
                          }`}
                        >
                          {isEn ? '✎ Edit' : '✎ ویرایش'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </motion.div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
    </>
  );
};
