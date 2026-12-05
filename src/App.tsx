import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Reminder, Category, ReminderStatus, IdeaNote, AppSettings, AppTheme, SavedLocation, Occasion, OccasionType } from './types';
import { getJalaliComponents, getGregorianComponents, formatJalaliFull, toPersianDigits, matchesReminderSearch, matchesIdeaSearch, matchesLocationSearch, matchesOccasionSearch, reconcileReminderWithCurrentTimezone } from './utils/jalali';
import {
  setGlobalVolume,
  setGlobalVibration,
  stopAlarmRinging,
  unlockAudio,
  updateSubmarineSonarDistance,
  stopSubmarineSonarLoop,
  setSubmarineSonarMuted,
} from './utils/audio';
import { VerticalTimelineView } from './components/VerticalTimelineView';
import { ReminderForm } from './components/ReminderForm';
import { AlarmModal } from './components/AlarmModal';
import { GeofenceAlertModal, GeofenceAlertData } from './components/GeofenceAlertModal';
import { StatisticsModal } from './components/StatisticsModal';
import { SettingsModal } from './components/SettingsModal';
import { IdeaCaptureModal } from './components/IdeaCaptureModal';
import { IdeaCard } from './components/IdeaCard';
import { LocationCaptureModal } from './components/LocationCaptureModal';
import { SavedLocationCard } from './components/SavedLocationCard';
import { OccasionsView } from './components/OccasionsView';
import { OccasionFormModal } from './components/OccasionFormModal';
import { AndroidPermissionModal } from './components/AndroidPermissionModal';
import {
  AndroidPermissionType,
  isNativeAndroidApp,
  requestNotificationPermission,
  requestLocationPermission,
  checkDeviceGpsEnabled,
  isDeviceGpsCurrentlyOnSync,
  hasBackgroundLocationPermission,
  hasFullScreenIntentPermission,
  checkAllPermissionsStatus,
} from './utils/nativePermissions';
import { OCCASIONS_STORAGE_KEY, createReminderFromOccasion } from './utils/occasionUtils';
import {
  performAutoBackup,
  retrieveLatestBackupWithPriority,
  requestPersistentStorage,
  exportBackupToFile,
  snoozePeriodicBackupPrompt,
  shouldShowPeriodicBackupPrompt,
  initDefaultYaadBackupFolder,
  getBackupFolderStatus,
  shouldShowBackupFolderReminderPrompt,
  snoozeBackupFolderPrompt,
  dismissBackupFolderPromptForever,
  BackupFolderStatus,
  AUTO_BACKUP_STORAGE_KEY,
  LAST_LOCAL_BACKUP_KEY,
  LOCAL_BACKUP_FOLDER_NAME,
} from './utils/backupStorage';
import { InstallModal } from './components/InstallModal';
import { BackupFolderPromptModal } from './components/BackupFolderPromptModal';
import { SplashScreen } from './components/SplashScreen';
import { useFabVisibility } from './hooks/useFabVisibility';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { 
  initGoogleAuth, 
  signInWithGoogle, 
  signOutGoogle, 
  syncReminderToCalendar
} from './utils/googleSync';
import { User } from 'firebase/auth';
import appIcon from './assets/images/icon.png';
import { getNextRecurrenceTimestamp, recoverMissedRecurringReminder } from './utils/recurrence';
import { 
  initNotificationChannel, 
  scheduleReminderNotification, 
  scheduleReminderRepeatNotification,
  cancelReminderNotification, 
  rescheduleReminderNotification, 
  syncAllRemindersWithLocalNotifications, 
  syncNotificationSoundAndVolume,
  setupNotificationListeners,
  getNotificationId,
  dismissDeliveredNotifications,
  triggerOutOfAppPersistentNotification,
  clearOutOfAppPersistentNotification
} from './utils/nativeLocalNotifications';
import { 
  evaluateAllActiveGeofenceScenarios,
  getAdaptivePollingInterval, 
  isGeofenceTrackingEnabled, 
  setGeofenceTrackingEnabled,
  saveLastKnownPosition, 
  getLastKnownPosition,
  syncGeofencesWithNativeAndroid,
  resetGeofenceProximityState,
  acknowledgeGeofenceAlert,
  snoozeGeofenceAlertPassThrough,
  pauseGeofenceAlertTemporarily,
  resumeGeofenceAlertFromPause,
  calculateHaversineDistance,
  shouldAcceptLocationUpdate,
  getGeofenceMinimizedState,
  setGeofenceMinimizedState,
  dismissActiveGeofenceStatusBarNotification,
  UserPosition,
} from './utils/geofenceManager';
import { getT, formatSavedLocationTitle } from './utils/i18n';
import { APP_VERSION } from './utils/version';
import { triggerReviewFlow } from './utils/reviewFlow';
import { TwoStageFeedbackModal } from './components/TwoStageFeedbackModal';
import { ProBadge } from './components/ProBadge';
import { ProPaywallModal } from './components/ProPaywallModal';
import {
  getFastProEntitlementSync,
  ProEntitlementState,
  ProFeatureId,
  reconcileProEntitlement,
} from './utils/proEntitlement';
import { normalizeGiftCode } from './utils/launchOffer';
import { dismissTrialBanner } from './utils/trialManager';
import { 
  Plus, 
  Search, 
  Bell, 
  X,
  Settings as SettingsIcon,
  Lightbulb,
  Check,
  MapPin,
  Download,
  RotateCcw,
  Trash2,
  Cake,
  Radio,
  ShieldCheck,
  Info,
  Mail,
  ExternalLink,
  Crown
} from 'lucide-react';

const REMINDERS_STORAGE_KEY = 'fa_reminder_app_data_v2';
const IDEAS_STORAGE_KEY = 'fa_ideas_app_data_v1';
const LOCATIONS_STORAGE_KEY = 'fa_locations_app_data_v1';
const SETTINGS_STORAGE_KEY = 'fa_settings_app_data_v1';
const DEFAULT_THEME_MIGRATION_KEY = 'yaad_default_theme_midnight_v1';
const DEFAULT_LANG_FA_MIGRATION_KEY = 'yaad_default_lang_fa_v3';
const USER_EXPLICIT_LANG_KEY = 'yaad_user_explicit_lang_choice';
const DEFAULT_FONT_SIZE_16_MIGRATION_KEY = 'yaad_default_font_size_16_v1';
const USER_EXPLICIT_FONTSIZE_KEY = 'yaad_user_explicit_fontsize_choice';

export default function App() {
  // Theme and Settings state
  const [settings, setSettings] = useState<AppSettings>(() => {
    try {
      const saved = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (!localStorage.getItem(DEFAULT_THEME_MIGRATION_KEY)) {
          localStorage.setItem(DEFAULT_THEME_MIGRATION_KEY, 'true');
          parsed.theme = 'midnight_blue_silver';
          localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(parsed));
        }
        if (
          !localStorage.getItem(DEFAULT_LANG_FA_MIGRATION_KEY) ||
          localStorage.getItem(USER_EXPLICIT_LANG_KEY) !== 'true'
        ) {
          localStorage.setItem(DEFAULT_LANG_FA_MIGRATION_KEY, 'true');
          parsed.language = 'fa';
          localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(parsed));
        }
        if (
          !localStorage.getItem(DEFAULT_FONT_SIZE_16_MIGRATION_KEY) ||
          localStorage.getItem(USER_EXPLICIT_FONTSIZE_KEY) !== 'true'
        ) {
          localStorage.setItem(DEFAULT_FONT_SIZE_16_MIGRATION_KEY, 'true');
          parsed.fontSize = 16;
          localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(parsed));
        }
        if (!parsed.language) {
          parsed.language = 'fa';
        }
        if (!parsed.fontSize || parsed.fontSize === 'normal') {
          parsed.fontSize = 16;
        }
        return parsed;
      }
    } catch {
      // Fallback
    }
    try {
      localStorage.setItem(DEFAULT_THEME_MIGRATION_KEY, 'true');
      localStorage.setItem(DEFAULT_LANG_FA_MIGRATION_KEY, 'true');
      localStorage.setItem(DEFAULT_FONT_SIZE_16_MIGRATION_KEY, 'true');
    } catch {
      // Ignore
    }
    return {
      language: 'fa',
      theme: 'midnight_blue_silver',
      timelineOrientation: 'vertical',
      timelineMode: 'modern',
      fontSize: 16,
      systemNotificationsEnabled: true,
      ttsVoiceRate: 0.95,
      defaultRingTune: 'work',
      alarmSound: 'digital_beep',
      alarmVolume: 0.85,
      vibrationEnabled: true,
      autoVoiceInput: false,
    };
  });

  // Dynamic Language & Direction (فارسی / انگلیسی)
  useEffect(() => {
    const root = document.documentElement;
    const isEn = settings.language === 'en';
    root.dir = isEn ? 'ltr' : 'rtl';
    root.lang = isEn ? 'en' : 'fa';
  }, [settings.language]);

  const t = getT(settings.language);
  const isEn = settings.language === 'en';
  const formatNumber = (val: number | string) => (settings.language === 'en' ? val.toString() : toPersianDigits(val));

  // Dynamic Global Font Sizing (سایز فونت با اسلایدر در کل برنامه)
  useEffect(() => {
    const root = document.documentElement;
    if (typeof settings.fontSize === 'number') {
      root.style.fontSize = `${settings.fontSize}px`;
    } else {
      switch (settings.fontSize) {
        case 'small':
          root.style.fontSize = '14px';
          break;
        case 'large':
          root.style.fontSize = '18px';
          break;
        case 'xlarge':
          root.style.fontSize = '21px';
          break;
        case 'normal':
        default:
          root.style.fontSize = '16px';
          break;
      }
    }
  }, [settings.fontSize]);

  // Reminders state: Default seed reminders are removed per user request
  const [reminders, setReminders] = useState<Reminder[]>(() => {
    try {
      const saved = localStorage.getItem(REMINDERS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const bootNow = Date.now();
          // Filter out any default seed reminders, recover missed recurring reminders,
          // and auto-acknowledge non-recurring past reminders (> 60s before app boot)
          return parsed
            .filter((r: any) => r && !r.id?.startsWith('seed-'))
            .map((r: Reminder) =>
              r.dueTimestamp <= bootNow - 60000
                ? recoverMissedRecurringReminder(r, bootNow - 60000, bootNow).reminder
                : r
            );
        }
      }
    } catch {
      // Fallback
    }

    return [];
  });

  // Keep audio volume in sync with settings, sync Android Notification Channels,
  // and reschedule all upcoming pending reminders with the correct sound on app startup and whenever alarmSound changes
  useEffect(() => {
    if (settings.alarmVolume !== undefined) {
      setGlobalVolume(settings.alarmVolume);
    }
    const vibEnabled = settings.vibrationEnabled !== false;
    setGlobalVibration(vibEnabled);
    let cancelled = false;
    syncNotificationSoundAndVolume(settings.alarmSound, settings.alarmVolume, vibEnabled)
      .then(() => {
        // Defer slightly so mount notification listeners & flushed background actions update remindersRef first
        window.setTimeout(() => {
          if (!cancelled) {
            syncAllRemindersWithLocalNotifications(remindersRef.current, settingsRef.current).catch(() => {});
          }
        }, 600);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.alarmSound, settings.alarmVolume, settings.vibrationEnabled]);

  // Ideas & Thoughts state: Initialized to empty array, all mock data removed
  const [ideas, setIdeas] = useState<IdeaNote[]>(() => {
    try {
      const saved = localStorage.getItem(IDEAS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter((i: any) => i && i.id !== 'idea-1' && !i.id?.startsWith('seed-'));
        }
      }
    } catch {
      // Fallback
    }
    return [];
  });

  // Locations state (ثبت موقعیت مکانی با GPS و گوگل‌مپ): Initialized to empty array
  const [savedLocations, setSavedLocations] = useState<SavedLocation[]>(() => {
    try {
      const saved = localStorage.getItem(LOCATIONS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter((l: any) => l && !l.id?.startsWith('seed-') && !l.id?.startsWith('sample_'));
        }
      }
    } catch {
      // Fallback
    }
    return [];
  });

  // Persistent locations storage
  useEffect(() => {
    try {
      localStorage.setItem(LOCATIONS_STORAGE_KEY, JSON.stringify(savedLocations));
    } catch {
      // Ignore
    }
  }, [savedLocations]);

  // Occasions state (مناسبت‌ها: تولد، سالگردها و رویدادهای مهم): Initialized to empty array, all mock data removed
  const [occasions, setOccasions] = useState<Occasion[]>(() => {
    try {
      const saved = localStorage.getItem(OCCASIONS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter(
            (o: any) =>
              o &&
              o.id !== 'sample_occ_1' &&
              o.id !== 'sample_occ_2' &&
              !o.id?.startsWith('sample_') &&
              !o.id?.startsWith('seed-')
          );
        }
      }
    } catch {
      // Fallback
    }
    return [];
  });

  // Persistent occasions storage
  useEffect(() => {
    try {
      localStorage.setItem(OCCASIONS_STORAGE_KEY, JSON.stringify(occasions));
    } catch {
      // Ignore
    }
  }, [occasions]);

  // Active (non-deleted) collections for display in all tabs, timelines, counters, and background alarms
  const activeReminders = useMemo(() => reminders.filter((r) => !r.deletedAt), [reminders]);
  const activeIdeas = useMemo(() => ideas.filter((i) => !i.deletedAt), [ideas]);
  const activeSavedLocations = useMemo(() => savedLocations.filter((l) => !l.deletedAt), [savedLocations]);
  const activeOccasions = useMemo(() => occasions.filter((o) => !o.deletedAt), [occasions]);

  const totalActiveDataCount =
    activeReminders.length +
    activeIdeas.length +
    activeSavedLocations.length +
    activeOccasions.length;
  const [showPeriodicBackupBanner, setShowPeriodicBackupBanner] = useState(false);

  // Pro Entitlement & 40-Day Free Trial State
  const [proEntitlement, setProEntitlement] = useState<ProEntitlementState>(() =>
    getFastProEntitlementSync()
  );
  const proEntitlementRef = useRef<ProEntitlementState>(proEntitlement);
  useEffect(() => {
    proEntitlementRef.current = proEntitlement;
  }, [proEntitlement]);
  const [isProPaywallOpen, setIsProPaywallOpen] = useState(false);
  const [paywallBlockedFeature, setPaywallBlockedFeature] = useState<ProFeatureId | null>(null);
  const [pendingGiftCode, setPendingGiftCode] = useState<string | null>(null);
  const [trialBannerDismissedInSession, setTrialBannerDismissedInSession] = useState(false);

  const openProPaywall = useCallback((feature?: ProFeatureId) => {
    setPaywallBlockedFeature(feature || null);
    setIsProPaywallOpen(true);
  }, []);

  useEffect(() => {
    setShowPeriodicBackupBanner(shouldShowPeriodicBackupPrompt(totalActiveDataCount));
  }, [totalActiveDataCount]);

  // Auto-recall/restore strictly from private internal vault on app open (or web folder on PWA)
  const [isVaultInitialized, setIsVaultInitialized] = useState(false);

  const applyRestoredBackupIfNeeded = useCallback(
    (backup: any, _source?: 'local_folder' | 'none' | null) => {
      if (!backup) return false;

      const curReminders = remindersRef.current;
      const curIdeas = ideasRef.current;
      const curLocations = savedLocationsRef.current;
      const curOccasions = occasionsRef.current;

      const isRemindersEmpty = curReminders.length === 0;
      const isIdeasEmpty = curIdeas.length === 0;
      const isLocationsEmpty = curLocations.length === 0;
      const isOccasionsEmpty = curOccasions.length === 0;

      let restoredAny = false;
      let finalReminders = curReminders;
      let finalLocations = curLocations;
      let restoredGeofenceData = false;

      // Merge or restore reminders from backup if local state is empty or backup has additional items
      if (Array.isArray(backup.reminders) && backup.reminders.length > 0) {
        const restoreNow = Date.now();
        const cleanReminders = backup.reminders
          .filter((r: Reminder) => r?.id && !r.id.startsWith('seed-'))
          .map((r: Reminder) => {
            if (r.dueTimestamp <= restoreNow || r.deletedAt) {
              if (r.deletedAt) {
                triggeredAlarmsRef.current.add(r.id);
                return r;
              }
              const recovered = recoverMissedRecurringReminder(r, restoreNow, restoreNow);
              if (!recovered.advanced) {
                triggeredAlarmsRef.current.add(r.id);
              }
              return recovered.reminder;
            }
            return r;
          });
        if (cleanReminders.length > 0) {
          if (isRemindersEmpty) {
            finalReminders = cleanReminders;
            remindersRef.current = cleanReminders;
            setReminders(cleanReminders);
            try {
              localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(cleanReminders));
              syncAllRemindersWithLocalNotifications(cleanReminders, settingsRef.current).catch(() => {});
            } catch {}
            restoredAny = true;
            restoredGeofenceData = true;
          } else {
            const byId = new Map<string, Reminder>(cleanReminders.map((r: Reminder) => [r.id, r]));
            const existingIds = new Set(curReminders.map((r) => r.id));
            const missing = cleanReminders.filter((r: Reminder) => !existingIds.has(r.id));
            let unDeletedCount = 0;
            const updatedExisting = curReminders.map((cur) => {
              const fromDisk = byId.get(cur.id);
              if (cur.deletedAt && fromDisk && !fromDisk.deletedAt) {
                unDeletedCount++;
                return fromDisk;
              }
              return cur;
            });
            if (missing.length > 0 || unDeletedCount > 0) {
              const merged = [...missing, ...updatedExisting];
              finalReminders = merged;
              remindersRef.current = merged;
              setReminders(merged);
              try {
                localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(merged));
                syncAllRemindersWithLocalNotifications(merged, settingsRef.current).catch(() => {});
              } catch {}
              restoredAny = true;
              restoredGeofenceData = true;
            }
          }
        }
      }

      if (Array.isArray(backup.ideas) && backup.ideas.length > 0) {
        const cleanIdeas = backup.ideas.filter(
          (i: IdeaNote) => i?.id && i.id !== 'idea-1' && !i.id.startsWith('seed-')
        );
        if (cleanIdeas.length > 0) {
          if (isIdeasEmpty) {
            ideasRef.current = cleanIdeas;
            setIdeas(cleanIdeas);
            try {
              localStorage.setItem(IDEAS_STORAGE_KEY, JSON.stringify(cleanIdeas));
            } catch {}
            restoredAny = true;
          } else {
            const byId = new Map<string, IdeaNote>(cleanIdeas.map((i: IdeaNote) => [i.id, i]));
            const existingIds = new Set(curIdeas.map((i) => i.id));
            const missing = cleanIdeas.filter((i: IdeaNote) => !existingIds.has(i.id));
            let unDeletedCount = 0;
            const updatedExisting = curIdeas.map((cur) => {
              const fromDisk = byId.get(cur.id);
              if (cur.deletedAt && fromDisk && !fromDisk.deletedAt) {
                unDeletedCount++;
                return fromDisk;
              }
              return cur;
            });
            if (missing.length > 0 || unDeletedCount > 0) {
              const merged = [...missing, ...updatedExisting];
              ideasRef.current = merged;
              setIdeas(merged);
              try {
                localStorage.setItem(IDEAS_STORAGE_KEY, JSON.stringify(merged));
              } catch {}
              restoredAny = true;
            }
          }
        }
      }

      if (Array.isArray(backup.savedLocations) && backup.savedLocations.length > 0) {
        const cleanLocations = backup.savedLocations.filter(
          (l: SavedLocation) =>
            l?.id && !l.id.startsWith('seed-') && !l.id.startsWith('sample_')
        );
        if (cleanLocations.length > 0) {
          if (isLocationsEmpty) {
            finalLocations = cleanLocations;
            savedLocationsRef.current = cleanLocations;
            setSavedLocations(cleanLocations);
            try {
              localStorage.setItem(LOCATIONS_STORAGE_KEY, JSON.stringify(cleanLocations));
            } catch {}
            restoredAny = true;
            restoredGeofenceData = true;
          } else {
            const byId = new Map<string, SavedLocation>(cleanLocations.map((l: SavedLocation) => [l.id, l]));
            const existingIds = new Set(curLocations.map((l) => l.id));
            const missing = cleanLocations.filter(
              (l: SavedLocation) => !existingIds.has(l.id)
            );
            let unDeletedCount = 0;
            const updatedExisting = curLocations.map((cur) => {
              const fromDisk = byId.get(cur.id);
              if (cur.deletedAt && fromDisk && !fromDisk.deletedAt) {
                unDeletedCount++;
                return fromDisk;
              }
              return cur;
            });
            if (missing.length > 0 || unDeletedCount > 0) {
              const merged = [...missing, ...updatedExisting];
              finalLocations = merged;
              savedLocationsRef.current = merged;
              setSavedLocations(merged);
              try {
                localStorage.setItem(LOCATIONS_STORAGE_KEY, JSON.stringify(merged));
              } catch {}
              restoredAny = true;
              restoredGeofenceData = true;
            }
          }
        }
      }

      if (Array.isArray(backup.occasions) && backup.occasions.length > 0) {
        const cleanOccasions = backup.occasions.filter(
          (o: Occasion) =>
            o?.id &&
            o.id !== 'sample_occ_1' &&
            o.id !== 'sample_occ_2' &&
            !o.id.startsWith('sample_') &&
            !o.id.startsWith('seed-')
        );
        if (cleanOccasions.length > 0) {
          if (isOccasionsEmpty) {
            occasionsRef.current = cleanOccasions;
            setOccasions(cleanOccasions);
            try {
              localStorage.setItem(OCCASIONS_STORAGE_KEY, JSON.stringify(cleanOccasions));
            } catch {}
            restoredAny = true;
          } else {
            const byId = new Map<string, Occasion>(cleanOccasions.map((o: Occasion) => [o.id, o]));
            const existingIds = new Set(curOccasions.map((o) => o.id));
            const missing = cleanOccasions.filter((o: Occasion) => !existingIds.has(o.id));
            let unDeletedCount = 0;
            const updatedExisting = curOccasions.map((cur) => {
              const fromDisk = byId.get(cur.id);
              if (cur.deletedAt && fromDisk && !fromDisk.deletedAt) {
                unDeletedCount++;
                return fromDisk;
              }
              return cur;
            });
            if (missing.length > 0 || unDeletedCount > 0) {
              const merged = [...missing, ...updatedExisting];
              occasionsRef.current = merged;
              setOccasions(merged);
              try {
                localStorage.setItem(OCCASIONS_STORAGE_KEY, JSON.stringify(merged));
              } catch {}
              restoredAny = true;
            }
          }
        }
      }

      if (backup.settings && isRemindersEmpty) {
        const userExplicitLang =
          typeof localStorage !== 'undefined' &&
          localStorage.getItem(USER_EXPLICIT_LANG_KEY) === 'true';
        const userExplicitFontSize =
          localStorage.getItem(USER_EXPLICIT_FONTSIZE_KEY) === 'true';
        const nextSettings = {
          ...settingsRef.current,
          ...backup.settings,
          // Keep Persian ('fa') and font size 16 as default after fresh install unless user explicitly changed them
          language: userExplicitLang ? backup.settings.language || 'fa' : 'fa',
          fontSize: userExplicitFontSize ? backup.settings.fontSize || 16 : 16,
        };
        settingsRef.current = nextSettings;
        setSettings(nextSettings);
      }

      if (restoredAny && restoredGeofenceData) {
        resetGeofenceProximityState();
        setGeofenceMinimizedState(undefined, false, false);
        stopSubmarineSonarLoop();
        setActiveGeofenceAlerts([]);

        const hasRestoredActiveGeofences =
          finalReminders.some(
            (r) => !r.deletedAt && r.status !== 'completed' && r.geofence?.enabled
          ) || finalLocations.some((l) => !l.deletedAt && l.geofence?.enabled);

        if (hasRestoredActiveGeofences && proEntitlementRef.current.hasProAccess && !isGeofenceActiveRef.current) {
          isGeofenceActiveRef.current = true;
          setIsGeofenceActive(true);
          setGeofenceTrackingEnabled(true);
        }

        syncGeofencesWithNativeAndroid(
          isGeofenceActiveRef.current,
          finalReminders,
          finalLocations,
          settingsRef.current?.language || 'fa'
        );
      }

      if (restoredAny) {
        const srcText =
          settingsRef.current?.language === 'en'
            ? 'Backup data restored automatically.'
            : 'اطلاعات پشتیبان با موفقیت بازیابی شد.';
        showSyncNotification(srcText);
      }

      return restoredAny;
    },
    []
  );

  useEffect(() => {
    let isMounted = true;
    const autoRestoreOnOpen = async () => {
      try {
        await initDefaultYaadBackupFolder();
        const { snapshot, source } = await retrieveLatestBackupWithPriority();
        if (snapshot && isMounted) {
          applyRestoredBackupIfNeeded(snapshot, source);
        }
      } catch (err) {
        console.warn('Auto restore vault check:', err);
      } finally {
        if (isMounted) {
          setIsVaultInitialized(true);
        }
      }
    };

    autoRestoreOnOpen();

    // Also re-check when resuming with empty in-memory collections
    const isAllCollectionsEmpty = () =>
      remindersRef.current.length === 0 &&
      ideasRef.current.length === 0 &&
      savedLocationsRef.current.length === 0 &&
      occasionsRef.current.length === 0;

    const handleVisibilityOrResume = () => {
      if (document.visibilityState === 'visible' && isAllCollectionsEmpty()) {
        autoRestoreOnOpen();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityOrResume);
    let appStateSub: { remove: () => Promise<void> } | null = null;
    try {
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive && isAllCollectionsEmpty()) {
          autoRestoreOnOpen();
        }
      })
        .then((sub) => {
          appStateSub = sub;
        })
        .catch(() => {});
    } catch {
      // ignore
    }

    return () => {
      isMounted = false;
      document.removeEventListener('visibilitychange', handleVisibilityOrResume);
      if (appStateSub) {
        appStateSub.remove().catch(() => {});
      }
    };
  }, [applyRestoredBackupIfNeeded]);

  // Automatic backup strictly to local "YAAD" folder after every change
  useEffect(() => {
    if (isVaultInitialized) {
      // SAFETY: Never overwrite an existing backup on disk with empty state during initial mount / startup
      const totalItems = reminders.length + ideas.length + savedLocations.length + occasions.length;
      if (totalItems > 0) {
        performAutoBackup({
          reminders,
          ideas,
          savedLocations,
          occasions,
          settings,
        });
      }
    }
  }, [reminders, ideas, savedLocations, occasions, settings, isVaultInitialized]);

  // Main Active Tab: 'reminders', 'ideas', 'locations', or 'occasions'
  const [activeMainTab, setActiveMainTab] = useState<'reminders' | 'ideas' | 'locations' | 'occasions'>('reminders');
  const tabHistoryRef = useRef<Array<'reminders' | 'ideas' | 'locations' | 'occasions'>>([]);
  const prevActiveTabRef = useRef<'reminders' | 'ideas' | 'locations' | 'occasions'>('reminders');
  const isPoppingTabHistoryRef = useRef(false);

  useEffect(() => {
    if (prevActiveTabRef.current !== activeMainTab) {
      if (!isPoppingTabHistoryRef.current) {
        tabHistoryRef.current.push(prevActiveTabRef.current);
        if (tabHistoryRef.current.length > 15) {
          tabHistoryRef.current.shift();
        }
      }
      isPoppingTabHistoryRef.current = false;
      prevActiveTabRef.current = activeMainTab;
    }
  }, [activeMainTab]);

  // Google Auth & Sync state
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [googleToken, setGoogleToken] = useState<string | null>(null);
  const [syncToast, setSyncToast] = useState<string | null>(null);

  // Modals state
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingReminder, setEditingReminder] = useState<Reminder | null>(null);
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isIdeaModalOpen, setIsIdeaModalOpen] = useState(false);
  const [editingIdea, setEditingIdea] = useState<IdeaNote | null>(null);
  const [openIdeaReminderMenuByDefault, setOpenIdeaReminderMenuByDefault] = useState(false);
  const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
  const [editingLocation, setEditingLocation] = useState<SavedLocation | null>(null);
  const [isOccasionModalOpen, setIsOccasionModalOpen] = useState(false);
  const [editingOccasion, setEditingOccasion] = useState<Occasion | null>(null);
  const [selectedOccasionTypeFilter, setSelectedOccasionTypeFilter] = useState<OccasionType | 'all'>('all');
  const [defaultOccasionType, setDefaultOccasionType] = useState<OccasionType>('birthday');
  const [locationSearchQuery, setLocationSearchQuery] = useState('');
  const [currentUserPosition, setCurrentUserPosition] = useState<UserPosition | null>(() => {
    if (isDeviceGpsCurrentlyOnSync() === false) return null;
    const cached = getLastKnownPosition();
    if (!cached || !cached.timestamp || Date.now() - cached.timestamp > 3 * 60 * 1000) {
      return null;
    }
    return cached;
  });
  const [isGeofenceActive, setIsGeofenceActive] = useState<boolean>(() => isGeofenceTrackingEnabled());
  const isGeofenceActiveRef = useRef<boolean>(isGeofenceActive);
  useEffect(() => {
    isGeofenceActiveRef.current = isGeofenceActive;
  }, [isGeofenceActive]);
  const deviceGpsEnabledRef = useRef<boolean>(isDeviceGpsCurrentlyOnSync() !== false);
  const hasShownBgLocationPromptRef = useRef<boolean>(false);
  const hasShownFullScreenIntentPromptRef = useRef<boolean>(false);
  const [isCreateChoiceOpen, setIsCreateChoiceOpen] = useState(false);
  const [locationFilter, setLocationFilter] = useState<'all' | 'checkpoints'>('all');
  const [activeAlarmReminders, setActiveAlarmReminders] = useState<Reminder[]>([]);
  const activeAlarmRemindersRef = useRef<Reminder[]>([]);
  useEffect(() => {
    activeAlarmRemindersRef.current = activeAlarmReminders;
  }, [activeAlarmReminders]);
  const activeAlarmReminder = activeAlarmReminders[0] || null;
  const [isAlarmModalMinimized, setIsAlarmModalMinimized] = useState(false);
  const sortAlarmBundle = useCallback((list: Reminder[]): Reminder[] => {
    const prioWeight = (r: Reminder) => {
      if (typeof r.priorityLevel === 'number') return r.priorityLevel;
      if (r.priority === 'high') return 5;
      if (r.priority === 'medium') return 3;
      return 1;
    };
    return [...list].sort((a, b) => {
      const pDiff = prioWeight(b) - prioWeight(a);
      if (pDiff !== 0) return pDiff;
      return a.dueTimestamp - b.dueTimestamp;
    });
  }, []);
  const upsertBundledAlarmReminders = useCallback(
    (incoming: Reminder | Reminder[]) => {
      const items = Array.isArray(incoming) ? incoming : [incoming];
      if (items.length === 0) return;
      setActiveAlarmReminders((prevList) => {
        const map = new Map<string, Reminder>();
        for (const existing of prevList) {
          map.set(existing.id, existing);
        }
        for (const item of items) {
          if (item && item.id) {
            map.set(item.id, item);
          }
        }
        const merged = sortAlarmBundle(Array.from(map.values()));
        activeAlarmRemindersRef.current = merged;
        return merged;
      });
    },
    [sortAlarmBundle]
  );
  const removeAlarmReminderFromBundle = useCallback((reminderId: string) => {
    setActiveAlarmReminders((prevList) => {
      const remaining = prevList.filter((item) => item.id !== reminderId);
      activeAlarmRemindersRef.current = remaining;
      if (remaining.length === 0) {
        stopAlarmRinging();
      }
      return remaining;
    });
  }, []);
  const setActiveAlarmReminder = useCallback(
    (
      updater:
        | Reminder
        | null
        | ((prev: Reminder | null) => Reminder | null)
    ) => {
      setActiveAlarmReminders((prevList) => {
        const prevFirst = prevList[0] || null;
        const nextVal = typeof updater === 'function' ? updater(prevFirst) : updater;
        if (!nextVal) {
          activeAlarmRemindersRef.current = [];
          return [];
        }
        const map = new Map<string, Reminder>();
        for (const existing of prevList) {
          map.set(existing.id, existing);
        }
        map.set(nextVal.id, nextVal);
        const merged = sortAlarmBundle(Array.from(map.values()));
        activeAlarmRemindersRef.current = merged;
        return merged;
      });
    },
    [sortAlarmBundle]
  );
  const [activeGeofenceAlerts, setActiveGeofenceAlerts] = useState<GeofenceAlertData[]>([]);
  const activeGeofenceAlert = activeGeofenceAlerts[0] || null;
  const [isGeofenceModalMinimized, setIsGeofenceModalMinimized] = useState(false);
  const setActiveGeofenceAlert = useCallback(
    (
      updater:
        | GeofenceAlertData
        | null
        | ((prev: GeofenceAlertData | null) => GeofenceAlertData | null)
    ) => {
      setActiveGeofenceAlerts((prevList) => {
        const prevFirst = prevList[0] || null;
        const nextVal = typeof updater === 'function' ? updater(prevFirst) : updater;
        if (!nextVal) return [];
        const filtered = prevList.filter((item) => item.targetId !== nextVal.targetId);
        return [nextVal, ...filtered];
      });
    },
    []
  );
  const [focusGeofenceRadius, setFocusGeofenceRadius] = useState<boolean>(false);
  const [viewingImageUrl, setViewingImageUrl] = useState<string | null>(null);
  const [installPromptEvent, setInstallPromptEvent] = useState<any>(null);
  const [isAppInstalled, setIsAppInstalled] = useState<boolean>(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState<boolean>(false);
  const [backupFolderPromptState, setBackupFolderPromptState] = useState<{
    isOpen: boolean;
    mode: 'first_launch' | 'reminder' | 'reconnect';
    status: BackupFolderStatus | null;
  }>({ isOpen: false, mode: 'reminder', status: null });
  const hasCheckedBackupFolderPromptRef = useRef(false);
  const [undoToast, setUndoToast] = useState<{
    reminder: Reminder;
    index: number;
    timer: NodeJS.Timeout;
  } | null>(null);

  // Automatically unlock browser audio context on first user interaction so alarms always sound loudly
  useEffect(() => {
    const handleFirstInteraction = () => {
      unlockAudio();
      window.removeEventListener('click', handleFirstInteraction);
      window.removeEventListener('touchstart', handleFirstInteraction);
    };
    window.addEventListener('click', handleFirstInteraction, { once: true });
    window.addEventListener('touchstart', handleFirstInteraction, { once: true });
    return () => {
      window.removeEventListener('click', handleFirstInteraction);
      window.removeEventListener('touchstart', handleFirstInteraction);
    };
  }, []);

  // 1. SYSTEM DARK MODE DETECTION (خودکار از تنظیم گوشی پیروی می‌کند)
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return true;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => {
      setSystemPrefersDark(e.matches);
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  // Compute effective dark mode state
  const isDarkMode = React.useMemo(() => {
    if (
      settings.theme === 'light-clean' ||
      settings.theme === 'jade_warm_light' ||
      settings.theme === 'sketch-contrast'
    ) {
      return false;
    }
    if (
      settings.theme === 'dark-gold' ||
      settings.theme === 'dark-slate' ||
      settings.theme === 'midnight_blue_silver' ||
      settings.theme === 'monoline_carbon'
    ) {
      return true;
    }
    return systemPrefersDark;
  }, [settings.theme, systemPrefersDark]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', settings.theme);
      if (isDarkMode) {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }

      const barPalette = (() => {
        if (settings.theme === 'monoline_carbon') {
          return { status: '#080A0F', nav: '#080A0F', lightIcons: true };
        }
        if (settings.theme === 'midnight_blue_silver') {
          return { status: '#101722', nav: '#101722', lightIcons: true };
        }
        if (settings.theme === 'dark-slate') {
          return { status: '#0A1628', nav: '#0A1628', lightIcons: true };
        }
        if (settings.theme === 'dark-gold') {
          return { status: '#07070D', nav: '#07070D', lightIcons: true };
        }
        if (settings.theme === 'sketch-contrast') {
          return { status: '#1D1322', nav: '#1D1322', lightIcons: true };
        }
        if (settings.theme === 'jade_warm_light') {
          return { status: '#F7F6F0', nav: '#FFFFFF', lightIcons: false };
        }
        if (settings.theme === 'light-clean') {
          return { status: '#FAFAF9', nav: '#FFFFFF', lightIcons: false };
        }
        return isDarkMode
          ? { status: '#14171A', nav: '#14171A', lightIcons: true }
          : { status: '#F3F5F7', nav: '#FFFFFF', lightIcons: false };
      })();

      document.documentElement.style.backgroundColor = barPalette.status;
      document.body.style.backgroundColor = barPalette.status;

      const metaThemeColor = document.querySelector('meta[name="theme-color"]');
      if (metaThemeColor) {
        metaThemeColor.setAttribute('content', barPalette.status);
      }

      try {
        const winBridges = window as unknown as {
          YaadSystemBarsBridge?: {
            setSystemBars?: (statusHex: string, navHex: string, lightIcons: boolean) => void;
            setAppTheme?: (themeName: string) => void;
          };
          YaadGeofenceBridge?: {
            setAppTheme?: (themeName: string) => void;
          };
        };
        winBridges.YaadSystemBarsBridge?.setAppTheme?.(settings.theme);
        winBridges.YaadGeofenceBridge?.setAppTheme?.(settings.theme);
        winBridges.YaadSystemBarsBridge?.setSystemBars?.(
          barPalette.status,
          barPalette.nav,
          barPalette.lightIcons
        );
      } catch {
        // Ignore on web or older Android builds
      }
    }
  }, [isDarkMode, settings.theme]);

  // 2. HARDWARE & BROWSER BACK BUTTON HANDLER (بسته شدن پنجره‌ها با دکمه بازگشت گوشی، به جز آلارم فعال که نیازمند واکنش قطعی کاربر است)
  const isAnyModalCurrentlyOpen = Boolean(
    isFormOpen || isStatsOpen || isSettingsOpen || isIdeaModalOpen ||
    isLocationModalOpen || isOccasionModalOpen ||
    isCreateChoiceOpen || viewingImageUrl || isInstallModalOpen ||
    backupFolderPromptState.isOpen
  );

  const closeTopModal = useCallback((): boolean => {
    // Only block accidental Back/Escape dismissal when an EXPANDED full-screen alert is actively open;
    // when minimized into a floating bubble, allow full background navigation and Back handling.
    const hasExpandedAlarm = Boolean(activeAlarmReminder && !isAlarmModalMinimized);
    const hasExpandedGeofence = Boolean(activeGeofenceAlert && !isGeofenceModalMinimized);
    if (hasExpandedAlarm || hasExpandedGeofence) {
      return true;
    }
    if (viewingImageUrl) { setViewingImageUrl(null); return true; }
    if (isCreateChoiceOpen) { setIsCreateChoiceOpen(false); return true; }
    if (backupFolderPromptState.isOpen) {
      snoozeBackupFolderPrompt();
      setBackupFolderPromptState((prev) => ({ ...prev, isOpen: false }));
      return true;
    }
    if (isInstallModalOpen) { setIsInstallModalOpen(false); return true; }
    if (isLocationModalOpen) { setIsLocationModalOpen(false); setEditingLocation(null); setFocusGeofenceRadius(false); return true; }
    if (isIdeaModalOpen) { setIsIdeaModalOpen(false); setEditingIdea(null); return true; }
    if (isOccasionModalOpen) { setIsOccasionModalOpen(false); setEditingOccasion(null); return true; }
    if (isFormOpen) { setIsFormOpen(false); setEditingReminder(null); setFocusGeofenceRadius(false); return true; }
    if (isStatsOpen) { setIsStatsOpen(false); return true; }
    if (isSettingsOpen) { setIsSettingsOpen(false); return true; }
    if (tabHistoryRef.current.length > 0) {
      const prevTab = tabHistoryRef.current.pop();
      if (prevTab && prevTab !== activeMainTab) {
        isPoppingTabHistoryRef.current = true;
        setActiveMainTab(prevTab);
        return true;
      }
    }
    return false;
  }, [
    viewingImageUrl, isCreateChoiceOpen, backupFolderPromptState.isOpen, isInstallModalOpen,
    isLocationModalOpen, isIdeaModalOpen,
    isOccasionModalOpen, isFormOpen, isSettingsOpen, isStatsOpen,
    activeAlarmReminder, activeGeofenceAlert,
    isAlarmModalMinimized, isGeofenceModalMinimized, activeMainTab
  ]);

  const closeTopModalRef = useRef(closeTopModal);
  useEffect(() => {
    closeTopModalRef.current = closeTopModal;
  }, [closeTopModal]);

  const ignoringNextModalPopstateRef = useRef(false);

  useEffect(() => {
    // A. Android Capacitor Native Hardware Back Button
    let capacitorListener: { remove: () => void } | null = null;
    try {
      CapacitorApp.addListener('backButton', ({ canGoBack }) => {
        const handled = closeTopModalRef.current();
        if (handled) return;
        if (!canGoBack) {
          CapacitorApp.exitApp();
        } else {
          window.history.back();
        }
      }).then((handle) => {
        capacitorListener = handle;
      }).catch(() => {});
    } catch {
      // Non-Capacitor environment
    }

    // B. Cordova / Android WebView backbutton event
    const handleBackButtonEvent = (e: Event) => {
      const handled = closeTopModalRef.current();
      if (handled) {
        e.preventDefault();
      }
    };
    document.addEventListener('backbutton', handleBackButtonEvent);

    // C. Browser History popstate (Phone browser back button or PWA back gesture)
    const handlePopState = () => {
      if (ignoringNextModalPopstateRef.current) {
        ignoringNextModalPopstateRef.current = false;
        return;
      }
      closeTopModalRef.current();
    };
    window.addEventListener('popstate', handlePopState);

    // D. Keyboard Escape key (Desktop / Bluetooth keyboard)
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeTopModalRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      if (capacitorListener?.remove) {
        capacitorListener.remove();
      }
      document.removeEventListener('backbutton', handleBackButtonEvent);
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Push history state whenever any modal opens so hardware/browser back button can pop and close it
  const prevModalOpenRef = useRef(false);
  useEffect(() => {
    if (isAnyModalCurrentlyOpen && !prevModalOpenRef.current) {
      window.history.pushState({ yaadModal: true }, '');
    } else if (!isAnyModalCurrentlyOpen && prevModalOpenRef.current) {
      if (window.history.state?.yaadModal) {
        ignoringNextModalPopstateRef.current = true;
        window.history.back();
      }
    }
    prevModalOpenRef.current = isAnyModalCurrentlyOpen;
  }, [isAnyModalCurrentlyOpen]);
  const isInitialNotificationLaunch = (() => {
    if (typeof window === 'undefined') return false;
    if ((window as any).__yaadOpenedFromNotification === true) return true;
    try {
      const params = new URLSearchParams(window.location.search);
      return Boolean(
        params.get('editReminderId') ||
          params.get('openTimelineReminderId') ||
          params.get('openTimeline') ||
          params.get('alarmId')
      );
    } catch {
      return false;
    }
  })();

  const openedFromNotificationEditRef = useRef<boolean>(isInitialNotificationLaunch);

  // App startup splash screen (fade in & fade out in <= 1.5s; keep + menu closed by default)
  // Keep main app container visible underneath SplashScreen so notification deep-links can never trap the screen at opacity-0.
  const [showSplash, setShowSplash] = useState<boolean>(() => !isInitialNotificationLaunch);
  const [appVisible, setAppVisible] = useState<boolean>(true);
  const handleStartExitSplash = useCallback(() => {
    setAppVisible(true);
  }, []);
  const handleFinishSplash = useCallback(() => {
    setAppVisible(true);
    setShowSplash(false);
    // Request ONLY Notification permission on initial app entry/install (most important permission)
    requestNotificationPermission().catch(() => {});
    window.dispatchEvent(new Event('yaad:scroll-to-now'));
  }, []);

  const [scrollToNowTrigger, setScrollToNowTrigger] = useState<number>(0);
  const triggerScrollToNow = useCallback(() => {
    setScrollToNowTrigger((c) => c + 1);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('yaad:scroll-to-now'));
    }
  }, []);

  useEffect(() => {
    if (activeMainTab === 'reminders' && !showSplash) {
      triggerScrollToNow();
    }
  }, [activeMainTab, showSplash, isAnyModalCurrentlyOpen, triggerScrollToNow]);

  // Offer "Restore from Folder" on first launch and gently remind to choose/reconnect an Auto-Backup Folder
  useEffect(() => {
    if (showSplash || !isVaultInitialized || hasCheckedBackupFolderPromptRef.current) return;
    if (isInitialNotificationLaunch || activeAlarmRemindersRef.current.length > 0 || isAnyModalCurrentlyOpen) {
      return;
    }

    hasCheckedBackupFolderPromptRef.current = true;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const status = await getBackupFolderStatus();
        if (cancelled) return;
        const mode = shouldShowBackupFolderReminderPrompt(status, totalActiveDataCount);
        if (!mode) return;

        const isDesktopWeb =
          !isNativeAndroidApp() &&
          typeof navigator !== 'undefined' &&
          !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
        const canOfferFirstLaunch = mode === 'first_launch' && (status.supported || isDesktopWeb);
        const canOfferSupported = (mode === 'reminder' || mode === 'reconnect') && status.supported;

        if (!canOfferFirstLaunch && !canOfferSupported) return;
        if (activeAlarmRemindersRef.current.length > 0) return;

        setBackupFolderPromptState({
          isOpen: true,
          mode,
          status,
        });
      } catch {
        // ignore
      }
    }, 650);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showSplash, isVaultInitialized, isInitialNotificationLaunch, isAnyModalCurrentlyOpen, totalActiveDataCount]);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isLogoMenuOpen, setIsLogoMenuOpen] = useState(false);
  const [logoMenuInfoSection, setLogoMenuInfoSection] = useState<'privacy' | 'about' | null>(null);
  const logoMenuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const fabMenuRef = useRef<HTMLDivElement>(null);
  const fabBtnRef = useRef<HTMLButtonElement>(null);
  const [categoryFilter, setCategoryFilter] = useState<'all' | Category | 'completed'>('all');

  // Close logo menu when clicking outside
  useEffect(() => {
    if (!isLogoMenuOpen) return;
    const handlePointerDownOutsideLogo = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node | null;
      if (target && logoMenuRef.current && !logoMenuRef.current.contains(target)) {
        setIsLogoMenuOpen(false);
        setLogoMenuInfoSection(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDownOutsideLogo, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDownOutsideLogo, true);
    };
  }, [isLogoMenuOpen]);

  // Close + 4-option menu when clicking anywhere on the screen outside the 4-option menu
  useEffect(() => {
    if (!isCreateChoiceOpen) return;
    const handlePointerDownOutside = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (fabMenuRef.current && fabMenuRef.current.contains(target)) {
        return;
      }
      if (fabBtnRef.current && fabBtnRef.current.contains(target)) {
        return;
      }
      setIsCreateChoiceOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDownOutside, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDownOutside, true);
    };
  }, [isCreateChoiceOpen]);

  // Android Permission Directing Modal
  const [androidPermissionModal, setAndroidPermissionModal] = useState<{
    isOpen: boolean;
    type: AndroidPermissionType;
    onRetry?: () => void;
  }>({
    isOpen: false,
    type: 'notifications',
  });

  // Live Time & Alarm Checker
  const [currentTime, setCurrentTime] = useState(Date.now());
  const triggeredAlarmsRef = useRef<Set<string>>(new Set());
  const remindersRef = useRef(reminders);
  useEffect(() => {
    remindersRef.current = reminders;
  }, [reminders]);

  const ideasRef = useRef(ideas);
  useEffect(() => {
    ideasRef.current = ideas;
  }, [ideas]);

  const savedLocationsRef = useRef(savedLocations);
  useEffect(() => {
    savedLocationsRef.current = savedLocations;
  }, [savedLocations]);

  const occasionsRef = useRef(occasions);
  useEffect(() => {
    occasionsRef.current = occasions;
  }, [occasions]);

  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Floating Action Button (+) intelligent visibility & scroll edge boundary management
  const {
    resetFabPosition,
    fabContainerStyle,
    fabContainerClassName,
  } = useFabVisibility({
    isMenuOpen: isCreateChoiceOpen,
    threshold: 6,
    settleDelay: 380,
    slideDistance: 40,
    baseRightOffset: 20,
  });

  // Automatic persistent backup & recall on every app open & close (Local YAAD folder)
  useEffect(() => {
    requestPersistentStorage();

    const saveFullSnapshotOnClose = () => {
      performAutoBackup({
        reminders: remindersRef.current,
        ideas: ideasRef.current,
        savedLocations: savedLocationsRef.current,
        occasions: occasionsRef.current,
        settings: settingsRef.current,
      });
    };

    const recallOnAppOpen = async () => {
      try {
        const { snapshot, source } = await retrieveLatestBackupWithPriority();
        if (snapshot) {
          applyRestoredBackupIfNeeded(snapshot, source);
        }
      } catch {
        // ignore
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        saveFullSnapshotOnClose();
      } else if (document.visibilityState === 'visible') {
        recallOnAppOpen();
      }
    };

    window.addEventListener('beforeunload', saveFullSnapshotOnClose);
    window.addEventListener('pagehide', saveFullSnapshotOnClose);
    document.addEventListener('visibilitychange', handleVisibility);

    let appStateSub: any = null;
    try {
      CapacitorApp.addListener('appStateChange', (state) => {
        if (!state.isActive) {
          saveFullSnapshotOnClose();
        } else {
          recallOnAppOpen();
        }
      }).then((sub) => {
        appStateSub = sub;
      }).catch(() => {});
    } catch {
      // ignore
    }

    return () => {
      window.removeEventListener('beforeunload', saveFullSnapshotOnClose);
      window.removeEventListener('pagehide', saveFullSnapshotOnClose);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (appStateSub && appStateSub.remove) {
        appStateSub.remove();
      }
    };
  }, [applyRestoredBackupIfNeeded]);

  const handleCompleteReminderRef = useRef<(id: string) => void>(() => {});
  const handlePostponeRef = useRef<(id: string, mins: number, explicitDueTimestamp?: number) => void>(() => {});
  const handleStopOrDismissReminderRef = useRef<(id: string) => void>(() => {});
  const handleNoReactionTimeoutRef = useRef<(id: string, nextDueTimestamp?: number) => void>(() => {});
  const ACTIONED_REMINDERS_KEY = 'yaad_actioned_reminders_map';
  const recentNotificationActionsRef = useRef<Map<string, number>>(new Map());

  // Restore actioned reminder timestamps from localStorage on mount
  useEffect(() => {
    try {
      const raw = localStorage.getItem(ACTIONED_REMINDERS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const map = new Map<string, number>();
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'number') {
            map.set(k, v);
          }
        }
        recentNotificationActionsRef.current = map;
      }
    } catch {
      // ignore
    }
  }, []);

  const recordNotificationAction = (id: string) => {
    const now = Date.now();
    recentNotificationActionsRef.current.set(id, now);
    try {
      const raw = localStorage.getItem(ACTIONED_REMINDERS_KEY);
      const map: Record<string, number> = raw ? JSON.parse(raw) : {};
      map[id] = now;
      const cutoff = now - 24 * 3600 * 1000;
      for (const k of Object.keys(map)) {
        if (map[k] < cutoff) delete map[k];
      }
      localStorage.setItem(ACTIONED_REMINDERS_KEY, JSON.stringify(map));
    } catch {
      // ignore
    }
  };

  // Setup Google Auth listener (Web/PWA only) and background alarm listeners on mount
  useEffect(() => {
    let unsubscribe = () => {};
    if (isNativeAndroidApp()) {
      setGoogleUser(null);
      setGoogleToken(null);
    } else {
      unsubscribe = initGoogleAuth(
        (user, token) => {
          setGoogleUser(user);
          setGoogleToken(token);
        },
        () => {
          setGoogleUser(null);
          setGoogleToken(null);
        }
      );
    }

    // Register Service Worker for PWA offline caching only in web browser environment
    if (!Capacitor.isNativePlatform()) {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
      }
    } else {
      // In native Android APK, all assets are bundled locally; unregister SW and purge cache
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations().then((registrations) => {
          for (const reg of registrations) {
            reg.unregister().catch(() => {});
          }
        }).catch(() => {});
      }
      if ('caches' in window) {
        caches.keys().then((keys) => {
          keys.forEach((k) => caches.delete(k).catch(() => {}));
        }).catch(() => {});
      }
    }

    const openEditModalForReminderId = (targetId: string) => {
      if (!targetId) {
        setShowSplash(false);
        setAppVisible(true);
        setIsCreateChoiceOpen(false);
        setActiveAlarmReminder(null);
        setActiveGeofenceAlert(null);
        setActiveMainTab('reminders');
        return;
      }
      openedFromNotificationEditRef.current = true;
      if (typeof window !== 'undefined') {
        (window as any).__yaadOpenedFromNotification = true;
      }
      stopAlarmRinging();
      clearOutOfAppPersistentNotification(targetId);
      cancelReminderNotification(targetId).catch(() => {});
      dismissDeliveredNotifications(targetId).catch(() => {});
      triggeredAlarmsRef.current.add(targetId);
      recordNotificationAction(targetId);

      // Always reveal UI first so the screen can never remain black even if the item was removed
      setShowSplash(false);
      setAppVisible(true);
      setIsCreateChoiceOpen(false);
      setActiveAlarmReminder(null);
      setActiveGeofenceAlert(null);
      setActiveMainTab('reminders');

      const strippedTarget = targetId.replace(/^(rem_|loc_)+/, '');
      const matchesTarget = (r: Reminder) =>
        r.id === targetId ||
        r.id === strippedTarget ||
        r.id === `rem_${strippedTarget}`;

      let found = remindersRef.current?.find(matchesTarget);
      if (!found) {
        try {
          const raw = localStorage.getItem(REMINDERS_STORAGE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              found = parsed.find(matchesTarget);
            }
          }
        } catch {
          // ignore
        }
      }

      if (found) {
        setEditingReminder(found);
        setIsFormOpen(true);
      }
    };

    const handleEditGeofenceRadiusEvent = (e: Event) => {
      const customEv = e as CustomEvent<{ geofenceItemId?: string }>;
      const rawId = customEv.detail?.geofenceItemId || '';

      openedFromNotificationEditRef.current = true;
      if (typeof window !== 'undefined') {
        (window as any).__yaadOpenedFromNotification = true;
      }
      stopSubmarineSonarLoop();
      stopAlarmRinging();
      setShowSplash(false);
      setAppVisible(true);
      setIsCreateChoiceOpen(false);
      setActiveAlarmReminder(null);

      if (!rawId) {
        setActiveGeofenceAlerts([]);
        setActiveMainTab('reminders');
        return;
      }

      const strippedId = rawId.replace(/^(rem_|loc_)+/, '');
      const matchesReminder = (r: Reminder) =>
        r.id === rawId || r.id === strippedId || r.id === `rem_${strippedId}`;
      const matchesLocation = (l: SavedLocation) =>
        l.id === rawId || l.id === strippedId || l.id === `loc_${strippedId}`;

      if (rawId.startsWith('rem_')) {
        setActiveMainTab('reminders');
        let foundRem = remindersRef.current?.find(matchesReminder);
        if (!foundRem) {
          try {
            const raw = localStorage.getItem(REMINDERS_STORAGE_KEY);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed)) {
                foundRem = parsed.find(matchesReminder);
              }
            }
          } catch {
            // ignore
          }
        }
        if (foundRem) {
          pauseGeofenceAlertTemporarily(rawId, 'edit');
          setActiveGeofenceAlerts((prev) =>
            prev.filter((item) => item.targetId.replace(/^(rem_|loc_)+/, '') !== strippedId)
          );
          setEditingReminder(foundRem);
          setFocusGeofenceRadius(true);
          setIsFormOpen(true);
        }
      } else {
        setActiveMainTab('locations');
        let foundLoc = savedLocationsRef.current?.find(matchesLocation);
        if (!foundLoc) {
          try {
            const raw = localStorage.getItem(LOCATIONS_STORAGE_KEY);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed)) {
                foundLoc = parsed.find(matchesLocation);
              }
            }
          } catch {
            // ignore
          }
        }
        if (foundLoc) {
          pauseGeofenceAlertTemporarily(rawId, 'edit');
          setActiveGeofenceAlerts((prev) =>
            prev.filter((item) => item.targetId.replace(/^(rem_|loc_)+/, '') !== strippedId)
          );
          setEditingLocation(foundLoc);
          setFocusGeofenceRadius(true);
          setIsLocationModalOpen(true);
        }
      }
    };
    window.addEventListener('yaad:edit-geofence-radius', handleEditGeofenceRadiusEvent);

    const openTimelineFromNotificationTap = (targetId?: string) => {
      openedFromNotificationEditRef.current = true;
      if (typeof window !== 'undefined') {
        (window as any).__yaadOpenedFromNotification = true;
      }
      stopAlarmRinging();

      if (targetId) {
        triggeredAlarmsRef.current.add(targetId);
      }

      setShowSplash(false);
      setAppVisible(true);
      setIsCreateChoiceOpen(false);
      setActiveAlarmReminder(null);
      setIsFormOpen(false);
      setEditingReminder(null);
      setIsSettingsOpen(false);
      setIsStatsOpen(false);
      setIsIdeaModalOpen(false);
      setIsLocationModalOpen(false);
      setIsOccasionModalOpen(false);
      setCategoryFilter('all');
      setActiveMainTab('reminders');
      triggerScrollToNow();
    };

    // Listen for Service Worker notification actions (done, complete, snooze, edit, stop, dismiss, open)
    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'YAAD_NOTIFICATION_ACTION') {
        const { action, reminderId } = event.data;

        if (action === 'open') {
          openTimelineFromNotificationTap(reminderId);
          return;
        }

        if (!reminderId) return;

        // Immediately stop audio ringing and dismiss delivered notification banner for explicit action buttons
        stopAlarmRinging();
        clearOutOfAppPersistentNotification(reminderId);

        if (action === 'complete' || action === 'done') {
          handleCompleteReminderRef.current(reminderId);
        } else if (action === 'snooze') {
          handlePostponeRef.current(reminderId, 15);
        } else if (action === 'edit') {
          openEditModalForReminderId(reminderId);
        } else if (action === 'stop' || action === 'dismiss') {
          handleStopOrDismissReminderRef.current(reminderId);
        }
      }
    };
    navigator.serviceWorker?.addEventListener('message', handleSwMessage);

    // Initialize Android Notification Channel & request Notification permission on initial install/entry
    initNotificationChannel()
      .then(() => requestNotificationPermission())
      .catch(() => {});
    const cleanupNotificationListeners = setupNotificationListeners(
      (id) => {
        handleCompleteReminderRef.current(id);
      },
      (id, mins, snoozedUntil) => {
        handlePostponeRef.current(id, mins, snoozedUntil);
      },
      (id) => {
        handleStopOrDismissReminderRef.current(id);
      },
      (id) => {
        openTimelineFromNotificationTap(id);
      },
      (id) => {
        openEditModalForReminderId(id);
      },
      (id, snoozedUntil) => {
        handleNoReactionTimeoutRef.current(id, snoozedUntil);
      }
    );

    // Listen for Chrome / Android PWA beforeinstallprompt event
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPromptEvent(e);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    // When the app is installed or re-installed, ensure Persian default language and request Notification permission first
    const handleAppInstalled = () => {
      setIsAppInstalled(true);
      setInstallPromptEvent(null);
      if (localStorage.getItem(USER_EXPLICIT_LANG_KEY) !== 'true') {
        setSettings((prev) => ({ ...prev, language: 'fa' }));
      }
      requestNotificationPermission().catch(() => {});
    };

    window.addEventListener('appinstalled', handleAppInstalled);

    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || (window.navigator as any).standalone === true;
    if (isStandalone) {
      setIsAppInstalled(true);
    }

    const handleOpenProPaywallEvent = () => {
      openProPaywall();
    };
    window.addEventListener('yaad:open-pro-paywall', handleOpenProPaywallEvent);

    // Reconcile 40-day Trial & Store Pro purchases on startup and foreground resume
    // Includes a 4s safety timeout so entitlementReady becomes true even if store/network hangs.
    const entitlementFallbackTimer = window.setTimeout(() => {
      setProEntitlement((prev) =>
        prev.entitlementReady ? prev : { ...prev, entitlementReady: true }
      );
    }, 4000);

    const syncEntitlementNow = () => {
      reconcileProEntitlement({
        language: settingsRef.current?.language === 'en' ? 'en' : 'fa',
      })
        .then((nextState) => {
          window.clearTimeout(entitlementFallbackTimer);
          setProEntitlement(nextState);
        })
        .catch(() => {
          window.clearTimeout(entitlementFallbackTimer);
          setProEntitlement((prev) =>
            prev.entitlementReady ? prev : { ...prev, entitlementReady: true }
          );
        });
    };
    syncEntitlementNow();

    // Support direct gift links (?gift=YAAD-GIFT-... on web, or yaad://gift?code=... on Android)
    const handleGiftUrl = (rawUrl: string) => {
      if (!rawUrl) return;
      const parsedGift = normalizeGiftCode(rawUrl);
      if (parsedGift) {
        setPendingGiftCode(parsedGift);
        openProPaywall();
      }
    };
    try {
      if (window.location.search) {
        handleGiftUrl(window.location.href);
      }
    } catch {}

    let proAppResumeListener: { remove: () => Promise<void> } | null = null;
    let giftUrlOpenListener: { remove: () => Promise<void> } | null = null;
    try {
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          syncEntitlementNow();
        }
      })
        .then((handle) => {
          proAppResumeListener = handle;
        })
        .catch(() => {});

      CapacitorApp.addListener('appUrlOpen', ({ url }) => {
        handleGiftUrl(url);
      })
        .then((handle) => {
          giftUrlOpenListener = handle;
        })
        .catch(() => {});
    } catch {}

    return () => {
      window.clearTimeout(entitlementFallbackTimer);
      unsubscribe();
      cleanupNotificationListeners();
      navigator.serviceWorker?.removeEventListener('message', handleSwMessage);
      window.removeEventListener('yaad:edit-geofence-radius', handleEditGeofenceRadiusEvent);
      window.removeEventListener('yaad:open-pro-paywall', handleOpenProPaywallEvent);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      if (proAppResumeListener) {
        proAppResumeListener.remove().catch(() => {});
      }
      if (giftUrlOpenListener) {
        giftUrlOpenListener.remove().catch(() => {});
      }
    };
  }, [applyRestoredBackupIfNeeded, openProPaywall]);

  const clockTamperedNotifiedRef = useRef(false);
  useEffect(() => {
    if (!proEntitlement.entitlementReady) return;
    if (
      proEntitlement.trial.clockTampered &&
      !proEntitlement.hasPaidPro &&
      !clockTamperedNotifiedRef.current
    ) {
      clockTamperedNotifiedRef.current = true;
      showSyncNotification(
        settingsRef.current.language === 'en'
          ? 'Device clock does not match real time'
          : 'ساعت دستگاه با زمان واقعی همخوان نیست'
      );
    }
  }, [proEntitlement.entitlementReady, proEntitlement.trial.clockTampered, proEntitlement.hasPaidPro]);

  // Non-destructive Geofence deactivation when Pro trial expires (marks `disabledByTrialExpiry: true`),
  // and automatic re-activation of ONLY those geofences when Pro becomes active again (purchase, restore, or launch gift).
  // Manually disabled geofences (`disabledByTrialExpiry` not true) remain untouched.
  useEffect(() => {
    if (!proEntitlement.entitlementReady) return;

    if (!proEntitlement.hasProAccess) {
      if (isGeofenceActiveRef.current) {
        isGeofenceActiveRef.current = false;
        setIsGeofenceActive(false);
        setGeofenceTrackingEnabled(false);
        stopSubmarineSonarLoop();
        setGeofenceMinimizedState(undefined, false, false);
        setActiveGeofenceAlerts([]);
      }

      let locationsChanged = false;
      const nextLocations = savedLocationsRef.current.map((loc) => {
        if (loc.geofence?.enabled) {
          locationsChanged = true;
          return {
            ...loc,
            geofence: {
              ...loc.geofence,
              enabled: false,
              disabledByTrialExpiry: true,
            },
          };
        }
        return loc;
      });
      if (locationsChanged) {
        savedLocationsRef.current = nextLocations;
        setSavedLocations(nextLocations);
      }

      let remindersChanged = false;
      const nextReminders = remindersRef.current.map((rem) => {
        if (rem.geofence?.enabled) {
          remindersChanged = true;
          return {
            ...rem,
            geofence: {
              ...rem.geofence,
              enabled: false,
              disabledByTrialExpiry: true,
            },
          };
        }
        return rem;
      });
      if (remindersChanged) {
        remindersRef.current = nextReminders;
        setReminders(nextReminders);
      }

      if (locationsChanged || remindersChanged) {
        syncGeofencesWithNativeAndroid(
          false,
          nextReminders,
          nextLocations,
          settingsRef.current.language || 'fa'
        );
      }
      return;
    }

    // Pro access is active: automatically re-enable ONLY geofences that were disabled by trial expiry
    let locationsRestored = false;
    let anyActiveAfterRestore = false;
    const restoredLocations = savedLocationsRef.current.map((loc) => {
      if (loc.geofence?.disabledByTrialExpiry) {
        locationsRestored = true;
        const shouldEnable = !loc.deletedAt;
        if (shouldEnable) anyActiveAfterRestore = true;
        return {
          ...loc,
          geofence: {
            ...loc.geofence,
            enabled: shouldEnable ? true : loc.geofence.enabled,
            disabledByTrialExpiry: false,
          },
        };
      }
      if (!loc.deletedAt && loc.geofence?.enabled) {
        anyActiveAfterRestore = true;
      }
      return loc;
    });
    if (locationsRestored) {
      savedLocationsRef.current = restoredLocations;
      setSavedLocations(restoredLocations);
    }

    let remindersRestored = false;
    const restoredReminders = remindersRef.current.map((rem) => {
      if (rem.geofence?.disabledByTrialExpiry) {
        remindersRestored = true;
        const shouldEnable = !rem.deletedAt && rem.status !== 'completed';
        if (shouldEnable) anyActiveAfterRestore = true;
        return {
          ...rem,
          geofence: {
            ...rem.geofence,
            enabled: shouldEnable ? true : rem.geofence.enabled,
            disabledByTrialExpiry: false,
          },
        };
      }
      if (!rem.deletedAt && rem.status !== 'completed' && rem.geofence?.enabled) {
        anyActiveAfterRestore = true;
      }
      return rem;
    });
    if (remindersRestored) {
      remindersRef.current = restoredReminders;
      setReminders(restoredReminders);
    }

    if (locationsRestored || remindersRestored) {
      if (anyActiveAfterRestore) {
        isGeofenceActiveRef.current = true;
        setIsGeofenceActive(true);
        setGeofenceTrackingEnabled(true);
      }
      syncGeofencesWithNativeAndroid(
        anyActiveAfterRestore || isGeofenceActiveRef.current,
        restoredReminders,
        restoredLocations,
        settingsRef.current.language || 'fa'
      );
    }
  }, [proEntitlement.entitlementReady, proEntitlement.hasProAccess]);

  // Save to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(reminders));
    } catch (err) {
      console.error('Failed to save reminders:', err);
    }
  }, [reminders]);

  useEffect(() => {
    try {
      localStorage.setItem(IDEAS_STORAGE_KEY, JSON.stringify(ideas));
    } catch (err) {
      console.error('Failed to save ideas:', err);
    }
  }, [ideas]);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch (err) {
      console.error('Failed to save settings:', err);
    }
  }, [settings]);

  // Check URL params for alarmId or editReminderId when launched from notification click
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const queryEditId = params.get('editReminderId');
      if (queryEditId) {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('editReminderId');
        window.history.replaceState({}, '', cleanUrl.pathname + (cleanUrl.search ? cleanUrl.search : ''));

        openedFromNotificationEditRef.current = true;
        (window as any).__yaadOpenedFromNotification = true;
        stopAlarmRinging();
        clearOutOfAppPersistentNotification(queryEditId);
        setShowSplash(false);
        setAppVisible(true);
        setIsCreateChoiceOpen(false);
        setActiveAlarmReminder(null);
        setActiveGeofenceAlert(null);
        setActiveMainTab('reminders');

        const strippedQueryEditId = queryEditId.replace(/^(rem_|loc_)+/, '');
        const matchesQueryEdit = (r: Reminder) =>
          r.id === queryEditId ||
          r.id === strippedQueryEditId ||
          r.id === `rem_${strippedQueryEditId}`;

        let found = reminders.find(matchesQueryEdit);
        if (!found) {
          try {
            const raw = localStorage.getItem(REMINDERS_STORAGE_KEY);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed)) {
                found = parsed.find(matchesQueryEdit);
              }
            }
          } catch {
            // ignore
          }
        }
        if (found) {
          setEditingReminder(found);
          setIsFormOpen(true);
        }
        return;
      }

      const queryTimelineRemId = params.get('openTimelineReminderId') || params.get('alarmId');
      const queryOpenTimeline = params.get('openTimeline');
      if (queryTimelineRemId || queryOpenTimeline) {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('openTimelineReminderId');
        cleanUrl.searchParams.delete('openTimeline');
        cleanUrl.searchParams.delete('alarmId');
        window.history.replaceState({}, '', cleanUrl.pathname + (cleanUrl.search ? cleanUrl.search : ''));

        openedFromNotificationEditRef.current = true;
        (window as any).__yaadOpenedFromNotification = true;
        stopAlarmRinging();
        if (queryTimelineRemId) {
          triggeredAlarmsRef.current.add(queryTimelineRemId);
        }
        setShowSplash(false);
        setAppVisible(true);
        setIsCreateChoiceOpen(false);
        setActiveAlarmReminder(null);
        setCategoryFilter('all');
        setActiveMainTab('reminders');
      }
    } catch {
      // Ignore
    }
  }, [reminders]);

  // Reconcile pending reminders with the phone's local timezone / DST so travel or clock offset shifts keep local wall-clock time stable
  const lastObservedTzSignatureRef = useRef<string>('');
  useEffect(() => {
    const checkTimezoneStability = () => {
      let currentTzName = '';
      try {
        currentTzName = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      } catch {}
      const currentOffset = -new Date().getTimezoneOffset();
      const tzSignature = `${currentTzName}|${currentOffset}`;

      let anyChanged = false;
      const currentList = remindersRef.current;
      const reconciledList = currentList.map((rem) => {
        const { reminder: reconciled, changed } = reconcileReminderWithCurrentTimezone(rem);
        if (changed) {
          anyChanged = true;
        }
        return reconciled;
      });

      if (anyChanged) {
        remindersRef.current = reconciledList;
        setReminders(reconciledList);
        try {
          localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(reconciledList));
        } catch {}
        syncAllRemindersWithLocalNotifications(reconciledList, settingsRef.current).catch(() => {});
      } else if (
        lastObservedTzSignatureRef.current &&
        lastObservedTzSignatureRef.current !== tzSignature
      ) {
        syncAllRemindersWithLocalNotifications(currentList, settingsRef.current).catch(() => {});
      }
      lastObservedTzSignatureRef.current = tzSignature;
    };

    checkTimezoneStability();
    const tzInterval = setInterval(checkTimezoneStability, 30000);
    window.addEventListener('focus', checkTimezoneStability);
    document.addEventListener('visibilitychange', checkTimezoneStability);
    return () => {
      clearInterval(tzInterval);
      window.removeEventListener('focus', checkTimezoneStability);
      document.removeEventListener('visibilitychange', checkTimezoneStability);
    };
  }, []);

  // Robust live time & alarm triggers (with unthrottled Web Worker for background tabs)
  // Includes Simultaneous Notification Bundling / Queuing so reminders due at the same time (or within ~30s) merge into a single grouped Full-Screen Modal
  const lastTimeStateUpdateRef = useRef<number>(0);
  const lastAlarmCheckRunRef = useRef<number>(0);
  useEffect(() => {
    const checkAlarms = (forceStateUpdate: boolean = false) => {
      const now = Date.now();
      if (!forceStateUpdate && now - lastAlarmCheckRunRef.current < 400) {
        return;
      }
      lastAlarmCheckRunRef.current = now;

      // Throttle top-level currentTime React state updates to once every 15s (or when forced)
      // so the 4,900-line App component tree is never re-rendered 4 times per second!
      if (
        forceStateUpdate ||
        now - lastTimeStateUpdateRef.current >= 15000 ||
        Math.floor(now / 60000) !== Math.floor(lastTimeStateUpdateRef.current / 60000)
      ) {
        lastTimeStateUpdateRef.current = now;
        setCurrentTime(now);
      }

      const newlyDueBundle: Reminder[] = [];
      const recoveredRecurringMap = new Map<string, Reminder>();
      const SIMULTANEOUS_WINDOW_MS = 30 * 1000; // 30s lookahead window to bundle near-simultaneous reminders together

      remindersRef.current.forEach((r) => {
        // Check if this reminder was actioned recently (e.g. Done, Snooze, or Stop via notification)
        const lastActionTime = recentNotificationActionsRef.current.get(r.id) || r.lastActionAt || 0;
        const isRecentlyActioned = (now - lastActionTime) < 300000; // 5 min protection window

        // If reminder is deleted (in recycle bin), completed, cancelled, acknowledged, or actioned via notification, NEVER trigger in-app alarm!
        if (
          r.deletedAt ||
          r.status === 'completed' ||
          r.status === 'cancelled' ||
          r.acknowledged === true ||
          isRecentlyActioned
        ) {
          triggeredAlarmsRef.current.add(r.id);
          return;
        }

        // Trigger 1-minute alarm ONLY when reminder is currently due within the 60-second active window (0 <= elapsedMs < 60,000).
        // If a recurring reminder missed its window (e.g., background/frozen tab), advance it to its next valid occurrence.
        const ONE_MINUTE_MS = 60 * 1000; // 1 minute active alarm window
        const elapsedMs = now - r.dueTimestamp;
        if (
          (r.status === 'pending' || r.status === 'postponed') &&
          elapsedMs >= 0
        ) {
          if (elapsedMs >= ONE_MINUTE_MS) {
            if (
              r.recurrence &&
              r.recurrence !== 'none' &&
              !activeAlarmRemindersRef.current.some((active) => active.id === r.id)
            ) {
              const recovered = recoverMissedRecurringReminder(r, now - ONE_MINUTE_MS, now);
              if (recovered.advanced) {
                recoveredRecurringMap.set(r.id, recovered.reminder);
                return;
              }
            }
            triggeredAlarmsRef.current.add(r.id);
            return;
          }

          const cycleKey = `${r.id}_${r.dueTimestamp}_0`;
          if (
            !triggeredAlarmsRef.current.has(cycleKey) &&
            !triggeredAlarmsRef.current.has(r.id)
          ) {
            triggeredAlarmsRef.current.add(cycleKey);
            newlyDueBundle.push({ ...r });
          }
        }
      });

      if (recoveredRecurringMap.size > 0) {
        recoveredRecurringMap.forEach((recoveredRem, id) => {
          triggeredAlarmsRef.current.delete(id);
          scheduleReminderNotification(recoveredRem, settingsRef.current).catch(() => {});
        });
        setReminders((prev) => {
          const next = prev.map((item) => recoveredRecurringMap.get(item.id) || item);
          remindersRef.current = next;
          try {
            localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(next));
          } catch {}
          return next;
        });
      }

      // If at least one reminder triggered right now, also check if any other pending reminder is scheduled within SIMULTANEOUS_WINDOW_MS (same minute/cluster)
      if (newlyDueBundle.length > 0) {
        lastTimeStateUpdateRef.current = now;
        setCurrentTime(now);
        remindersRef.current.forEach((candidate) => {
          if (
            candidate.deletedAt ||
            candidate.status === 'completed' ||
            candidate.status === 'cancelled' ||
            candidate.acknowledged === true
          ) {
            return;
          }
          if (newlyDueBundle.some((b) => b.id === candidate.id)) return;
          const lastActionTime = recentNotificationActionsRef.current.get(candidate.id) || candidate.lastActionAt || 0;
          if (now - lastActionTime < 300000) return;

          const diffMs = Math.abs(candidate.dueTimestamp - now);
          if (diffMs <= SIMULTANEOUS_WINDOW_MS) {
            const cycleKey = `${candidate.id}_${candidate.dueTimestamp}_0`;
            triggeredAlarmsRef.current.add(cycleKey);
            newlyDueBundle.push({ ...candidate });
          }
        });

        upsertBundledAlarmReminders(newlyDueBundle);
        const combinedBundle = sortAlarmBundle([
          ...activeAlarmRemindersRef.current.filter(
            (existing) => !newlyDueBundle.some((n) => n.id === existing.id)
          ),
          ...newlyDueBundle,
        ]);
        triggerOutOfAppPersistentNotification(
          combinedBundle[0],
          settingsRef.current,
          undefined,
          combinedBundle
        ).catch(() => {});
      }
    };

    // Listen to immediate native broadcast when a scheduled alarm fires while the app is open (<50ms latency)
    const handleNativeReminderDue = (e: Event) => {
      const customEv = e as CustomEvent<{
        reminderId?: string;
        notificationId?: number;
        bundledReminderIds?: string[];
      }>;
      const remId = customEv.detail?.reminderId;
      const bundledIds = Array.isArray(customEv.detail?.bundledReminderIds)
        ? customEv.detail.bundledReminderIds
        : remId
        ? [remId]
        : [];
      if (bundledIds.length > 0) {
        const now = Date.now();
        const dueItems: Reminder[] = [];
        for (const id of bundledIds) {
          const target = remindersRef.current.find((item) => item.id === id);
          if (target && !target.deletedAt && target.status !== 'completed' && !target.acknowledged) {
            dueItems.push({ ...target });
          }
        }
        // Also collect any other reminders scheduled within 30s of now
        for (const candidate of remindersRef.current) {
          if (
            !candidate.deletedAt &&
            candidate.status !== 'completed' &&
            candidate.status !== 'cancelled' &&
            !candidate.acknowledged &&
            !dueItems.some((d) => d.id === candidate.id) &&
            Math.abs(candidate.dueTimestamp - now) <= 30000
          ) {
            dueItems.push({ ...candidate });
          }
        }
        if (dueItems.length > 0) {
          dueItems.forEach((item) => {
            triggeredAlarmsRef.current.add(`${item.id}_${item.dueTimestamp}_0`);
          });
          upsertBundledAlarmReminders(dueItems);
          return;
        }
      }
      checkAlarms(true);
    };

    // Run immediately
    checkAlarms(true);

    const timer = setInterval(() => checkAlarms(false), 1000);

    // Visibility and focus listeners to trigger alarms immediately upon returning
    const handleVisibilityOrFocus = () => {
      checkAlarms(true);
    };
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('yaad:native-reminder-due', handleNativeReminderDue);

    // Unthrottled Web Worker timer (1000ms) so background tabs / minimized windows trigger notifications in <= 1s
    let worker: Worker | null = null;
    let workerUrl: string | null = null;
    try {
      const blob = new Blob(
        ['setInterval(() => postMessage("tick"), 1000);'],
        { type: 'application/javascript' }
      );
      workerUrl = URL.createObjectURL(blob);
      worker = new Worker(workerUrl);
      URL.revokeObjectURL(workerUrl);
      workerUrl = null;
      worker.onmessage = () => {
        checkAlarms(false);
      };
    } catch {
      if (workerUrl) {
        try {
          URL.revokeObjectURL(workerUrl);
        } catch {
          // ignore
        }
        workerUrl = null;
      }
    }

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('yaad:native-reminder-due', handleNativeReminderDue);
      if (worker) {
        worker.terminate();
      }
    };
  }, [sortAlarmBundle, upsertBundledAlarmReminders]);

  const verifyGpsTurnedOnForGeofence = useCallback(async (): Promise<boolean> => {
    try {
      const gpsEnabled = await checkDeviceGpsEnabled();
      deviceGpsEnabledRef.current = gpsEnabled;
      if (!gpsEnabled) {
        setActiveGeofenceAlerts((prev) => prev.filter((a) => a.id.startsWith('sim_geo_')));
        stopSubmarineSonarLoop();
        setAndroidPermissionModal({
          isOpen: true,
          type: 'gps_disabled',
          onRetry: () => {
            verifyGpsTurnedOnForGeofence();
          },
        });
        return false;
      }
      if (!hasBackgroundLocationPermission() && !hasShownBgLocationPromptRef.current) {
        hasShownBgLocationPromptRef.current = true;
        setAndroidPermissionModal({
          isOpen: true,
          type: 'background_location',
          onRetry: () => {
            hasShownBgLocationPromptRef.current = false;
            verifyGpsTurnedOnForGeofence();
          },
        });
      } else if (
        isNativeAndroidApp() &&
        !hasFullScreenIntentPermission() &&
        !hasShownFullScreenIntentPromptRef.current
      ) {
        hasShownFullScreenIntentPromptRef.current = true;
        setAndroidPermissionModal({
          isOpen: true,
          type: 'full_screen_intent',
          onRetry: () => {
            hasShownFullScreenIntentPromptRef.current = false;
            verifyGpsTurnedOnForGeofence();
          },
        });
      }
      return true;
    } catch {
      return true;
    }
  }, []);

  // Stops a geofence operation completely (both in-app and out-of-app) and disables the geofence for that item
  const handleStopGeofenceOperation = useCallback(
    (rawItemId?: string, fromNative: boolean = false) => {
      if (!rawItemId) {
        stopSubmarineSonarLoop();
        stopAlarmRinging();
        setActiveGeofenceAlerts((prev) => (prev.length === 0 ? prev : []));
        return;
      }

      const cleanId = rawItemId.replace(/^(loc_|rem_)/, '');
      acknowledgeGeofenceAlert(cleanId, !fromNative);

      setSavedLocations((prev) => {
        let changed = false;
        const next = prev.map((loc) => {
          if ((loc.id === cleanId || loc.id === rawItemId) && loc.geofence?.enabled) {
            changed = true;
            return {
              ...loc,
              geofence: {
                ...loc.geofence,
                enabled: false,
                disabledByTrialExpiry: false,
                lastTriggeredAt: undefined,
                hasTriggered: false,
              },
            };
          }
          return loc;
        });
        if (changed) {
          savedLocationsRef.current = next;
          syncGeofencesWithNativeAndroid(
            isGeofenceActive,
            remindersRef.current,
            next,
            settings.language || 'fa'
          );
        }
        return changed ? next : prev;
      });

      setReminders((prev) => {
        let changed = false;
        const next = prev.map((rem) => {
          if ((rem.id === cleanId || rem.id === rawItemId) && rem.geofence?.enabled) {
            changed = true;
            return {
              ...rem,
              geofence: {
                ...rem.geofence,
                enabled: false,
                disabledByTrialExpiry: false,
                lastTriggeredAt: undefined,
                hasTriggered: false,
              },
            };
          }
          return rem;
        });
        if (changed) {
          remindersRef.current = next;
          syncGeofencesWithNativeAndroid(
            isGeofenceActive,
            next,
            savedLocationsRef.current,
            settings.language || 'fa'
          );
        }
        return changed ? next : prev;
      });

      setActiveGeofenceAlerts((prevList) => {
        const remaining = prevList.filter((item) => {
          const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
          return itemClean !== cleanId && item.targetId !== rawItemId;
        });
        if (remaining.length === 0) {
          stopSubmarineSonarLoop();
          stopAlarmRinging();
        }
        return remaining.length === prevList.length ? prevList : remaining;
      });
    },
    [isGeofenceActive, settings.language]
  );

  // Listen ONLY to explicit one-shot GPS check requests when a user activates a geofence,
  // and listen for native out-of-app "توقف عملیات" (Stop Operation) events.
  useEffect(() => {
    const handleVerifyGpsEvent = () => {
      verifyGpsTurnedOnForGeofence();
    };
    const handleNativeStopGeofenceItem = (e: Event) => {
      const customEv = e as CustomEvent<{ itemId?: string }>;
      if (customEv.detail?.itemId) {
        handleStopGeofenceOperation(customEv.detail.itemId, true);
      }
    };
    const handleNativeSnoozeGeofenceItem = (e: Event) => {
      const customEv = e as CustomEvent<{ itemId?: string; durationMs?: number }>;
      const rawId = customEv.detail?.itemId;
      if (!rawId) return;
      const cleanId = rawId.replace(/^(loc_|rem_)/, '');
      const durationMs =
        typeof customEv.detail?.durationMs === 'number' && customEv.detail.durationMs >= 60_000
          ? customEv.detail.durationMs
          : undefined;
      snoozeGeofenceAlertPassThrough(cleanId, durationMs, false);
      setActiveGeofenceAlerts((prevList) => {
        const remaining = prevList.filter((item) => {
          const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
          return itemClean !== cleanId && item.targetId !== rawId;
        });
        if (remaining.length === 0) {
          stopSubmarineSonarLoop();
          stopAlarmRinging();
        }
        return remaining.length === prevList.length ? prevList : remaining;
      });
    };
    const applyAcknowledgedGeofenceItemInApp = (rawId?: string) => {
      setGeofenceMinimizedState(undefined, false, false);
      if (!rawId || rawId === '*') {
        remindersRef.current.forEach((r) => {
          if (r.geofence?.enabled) {
            acknowledgeGeofenceAlert(r.id, false);
          }
        });
        savedLocationsRef.current.forEach((l) => {
          if (l.geofence?.enabled) {
            acknowledgeGeofenceAlert(l.id, false);
          }
        });
        setActiveGeofenceAlerts((prevList) => {
          prevList.forEach((item) => {
            const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
            acknowledgeGeofenceAlert(itemClean, false);
          });
          return prevList.length === 0 ? prevList : [];
        });
        stopSubmarineSonarLoop();
        stopAlarmRinging();
        return;
      }
      const cleanId = rawId.replace(/^(loc_|rem_)/, '');
      acknowledgeGeofenceAlert(cleanId, false);
      setActiveGeofenceAlerts((prevList) => {
        const remaining = prevList.filter((item) => {
          const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
          return itemClean !== cleanId && item.targetId !== rawId;
        });
        if (remaining.length === 0) {
          stopSubmarineSonarLoop();
          stopAlarmRinging();
        }
        return remaining.length === prevList.length ? prevList : remaining;
      });
    };
    const handleNativeAcknowledgeGeofenceItem = (e: Event) => {
      const customEv = e as CustomEvent<{ itemId?: string }>;
      applyAcknowledgedGeofenceItemInApp(customEv.detail?.itemId);
    };
    const handleNativeCloseTimedAlarm = (e: Event) => {
      const customEv = e as CustomEvent<{ reminderId?: string }>;
      const rawId = customEv.detail?.reminderId;
      stopAlarmRinging();
      const currentBundled = [...activeAlarmRemindersRef.current];
      if (!rawId || rawId === '*') {
        currentBundled.forEach((rem) => {
          handleStopOrDismissReminderRef.current(rem.id);
        });
        setActiveAlarmReminders([]);
        activeAlarmRemindersRef.current = [];
      } else {
        handleStopOrDismissReminderRef.current(rawId);
        if (currentBundled.length <= 1) {
          setActiveAlarmReminders([]);
          activeAlarmRemindersRef.current = [];
        }
      }
    };
    const handleNativeDisableGeofenceRadar = () => {
      stopSubmarineSonarLoop();
      stopAlarmRinging();
      setActiveGeofenceAlerts((prev) => (prev.length === 0 ? prev : []));
      isGeofenceActiveRef.current = false;
      setIsGeofenceActive(false);
      setGeofenceTrackingEnabled(false);
    };
    const handleNativeGpsDisabled = () => {
      deviceGpsEnabledRef.current = false;
      stopSubmarineSonarLoop();
      setActiveGeofenceAlerts((prev) => {
        const sims = prev.filter((a) => a.id.startsWith('sim_geo_'));
        return sims.length === prev.length ? prev : sims;
      });
    };
    const flushNativeStoppedGeofenceItems = () => {
      try {
        const syncGps = isDeviceGpsCurrentlyOnSync();
        if (syncGps !== null) {
          deviceGpsEnabledRef.current = syncGps;
          if (!syncGps) {
            handleNativeGpsDisabled();
          }
        }
        const bridge = (window as any).YaadGeofenceBridge;
        if (bridge && typeof bridge.consumeRadarDisabledFromBackground === 'function') {
          const wasDisabledInBg = bridge.consumeRadarDisabledFromBackground();
          if (wasDisabledInBg) {
            handleNativeDisableGeofenceRadar();
          }
        }
        if (bridge && typeof bridge.consumeStoppedGeofenceItems === 'function') {
          const rawJson = bridge.consumeStoppedGeofenceItems();
          if (rawJson) {
            const ids: string[] = JSON.parse(rawJson);
            if (Array.isArray(ids)) {
              ids.forEach((id) => {
                if (id) handleStopGeofenceOperation(id, true);
              });
            }
          }
        }
        if (bridge && typeof bridge.consumeAcknowledgedGeofenceItems === 'function') {
          const rawAckJson = bridge.consumeAcknowledgedGeofenceItems();
          if (rawAckJson) {
            const ackIds: string[] = JSON.parse(rawAckJson);
            if (Array.isArray(ackIds) && ackIds.length > 0) {
              ackIds.forEach((id) => {
                applyAcknowledgedGeofenceItemInApp(id);
              });
            }
          }
        }
        if (bridge && typeof bridge.consumeTimedAlarmClosedOutside === 'function') {
          const rawClosedJson = bridge.consumeTimedAlarmClosedOutside();
          if (rawClosedJson) {
            const closedIds: string[] = JSON.parse(rawClosedJson);
            if (Array.isArray(closedIds) && closedIds.length > 0) {
              stopAlarmRinging();
              const currentBundled = [...activeAlarmRemindersRef.current];
              if (closedIds.includes('*')) {
                currentBundled.forEach((rem) => {
                  handleStopOrDismissReminderRef.current(rem.id);
                });
                setActiveAlarmReminders([]);
                activeAlarmRemindersRef.current = [];
              } else {
                closedIds.forEach((id) => {
                  if (id) handleStopOrDismissReminderRef.current(id);
                });
                if (currentBundled.length <= 1) {
                  setActiveAlarmReminders([]);
                  activeAlarmRemindersRef.current = [];
                }
              }
            }
          }
        }
      } catch {
        // ignore
      }
    };

    const handleNativeSetGeofenceMinimized = (e: Event) => {
      const customEv = e as CustomEvent<{ itemId?: string; minimized?: boolean }>;
      const rawId = customEv.detail?.itemId;
      const minimized = Boolean(customEv.detail?.minimized);
      setGeofenceMinimizedState(rawId, minimized, false);
      if (minimized) {
        setSubmarineSonarMuted(true);
        stopSubmarineSonarLoop();
      }
    };

    flushNativeStoppedGeofenceItems();
    window.addEventListener('yaad:verify-gps-for-geofence', handleVerifyGpsEvent);
    window.addEventListener('yaad:stop-geofence-item', handleNativeStopGeofenceItem);
    window.addEventListener('yaad:snooze-geofence-item', handleNativeSnoozeGeofenceItem);
    window.addEventListener('yaad:acknowledge-geofence-item', handleNativeAcknowledgeGeofenceItem);
    window.addEventListener('yaad:close-timed-alarm', handleNativeCloseTimedAlarm);
    window.addEventListener('yaad:disable-geofence-radar', handleNativeDisableGeofenceRadar);
    window.addEventListener('yaad:gps-disabled', handleNativeGpsDisabled);
    window.addEventListener('yaad:set-geofence-minimized', handleNativeSetGeofenceMinimized);
    window.addEventListener('focus', flushNativeStoppedGeofenceItems);
    document.addEventListener('visibilitychange', flushNativeStoppedGeofenceItems);
    return () => {
      window.removeEventListener('yaad:verify-gps-for-geofence', handleVerifyGpsEvent);
      window.removeEventListener('yaad:stop-geofence-item', handleNativeStopGeofenceItem);
      window.removeEventListener('yaad:snooze-geofence-item', handleNativeSnoozeGeofenceItem);
      window.removeEventListener('yaad:acknowledge-geofence-item', handleNativeAcknowledgeGeofenceItem);
      window.removeEventListener('yaad:close-timed-alarm', handleNativeCloseTimedAlarm);
      window.removeEventListener('yaad:disable-geofence-radar', handleNativeDisableGeofenceRadar);
      window.removeEventListener('yaad:gps-disabled', handleNativeGpsDisabled);
      window.removeEventListener('yaad:set-geofence-minimized', handleNativeSetGeofenceMinimized);
      window.removeEventListener('focus', flushNativeStoppedGeofenceItems);
      document.removeEventListener('visibilitychange', flushNativeStoppedGeofenceItems);
    };
  }, [verifyGpsTurnedOnForGeofence, handleStopGeofenceOperation]);

  // Sync active geofences with Native Android Background Service (YaadGeofenceService)
  useEffect(() => {
    syncGeofencesWithNativeAndroid(
      isGeofenceActive,
      reminders,
      savedLocations,
      settings.language || 'fa'
    );
  }, [isGeofenceActive, reminders, savedLocations, settings.language]);

  const hasActiveGeofences = useMemo(() => {
    const hasLocFence = savedLocations.some(
      (l) => !l.deletedAt && l.geofence && l.geofence.enabled
    );
    const hasRemFence = reminders.some(
      (r) => !r.deletedAt && r.status !== 'completed' && r.geofence && r.geofence.enabled
    );
    return hasLocFence || hasRemFence;
  }, [savedLocations, reminders]);

  const currentUserPositionRef = useRef<UserPosition | null>(currentUserPosition);
  useEffect(() => {
    currentUserPositionRef.current = currentUserPosition;
  }, [currentUserPosition]);

  const hadActiveSonarRef = useRef<boolean>(false);
  const lastUiPositionUpdateMsRef = useRef<number>(0);

  const areGeofenceAlertListsEqual = useCallback(
    (prev: GeofenceAlertData[], next: GeofenceAlertData[]): boolean => {
      if (prev === next) return true;
      if (prev.length === 0 && next.length === 0) return true;
      if (prev.length !== next.length) return false;
      for (let i = 0; i < prev.length; i++) {
        const a = prev[i];
        const b = next[i];
        if (
          a.id !== b.id ||
          a.targetId !== b.targetId ||
          a.scenarioPhase !== b.scenarioPhase ||
          a.triggerType !== b.triggerType ||
          a.triggerOn !== b.triggerOn ||
          a.initialDistance !== b.initialDistance ||
          a.targetDistance !== b.targetDistance ||
          a.radius !== b.radius ||
          a.isVisualOnly !== b.isVisualOnly ||
          a.isAudioMuted !== b.isAudioMuted ||
          a.phaseRemainingSeconds !== b.phaseRemainingSeconds ||
          a.customMessage !== b.customMessage ||
          a.visualBannerMessage !== b.visualBannerMessage ||
          a.entryToastMessage !== b.entryToastMessage ||
          a.entryToastRemainingSeconds !== b.entryToastRemainingSeconds
        ) {
          return false;
        }
      }
      return true;
    },
    []
  );

  const consumePendingNativeGeofenceAcksBeforeEval = useCallback(() => {
    try {
      const bridge = (window as any).YaadGeofenceBridge;
      if (bridge && typeof bridge.consumeAcknowledgedGeofenceItems === 'function') {
        const rawAckJson = bridge.consumeAcknowledgedGeofenceItems();
        if (rawAckJson) {
          const ackIds: string[] = JSON.parse(rawAckJson);
          if (Array.isArray(ackIds) && ackIds.length > 0) {
            setGeofenceMinimizedState(undefined, false, false);
            ackIds.forEach((rawId) => {
              if (!rawId || rawId === '*') {
                remindersRef.current.forEach((r) => {
                  if (r.geofence?.enabled) acknowledgeGeofenceAlert(r.id, false);
                });
                savedLocationsRef.current.forEach((l) => {
                  if (l.geofence?.enabled) acknowledgeGeofenceAlert(l.id, false);
                });
              } else {
                acknowledgeGeofenceAlert(rawId.replace(/^(loc_|rem_)/, ''), false);
              }
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const evaluateUserPositionAgainstAllGeofences = useCallback(
    (userPos: UserPosition, bypassStabilizer: boolean = false) => {
      const syncGps = isDeviceGpsCurrentlyOnSync();
      if (syncGps !== null) {
        deviceGpsEnabledRef.current = syncGps;
      }
      if (!isGeofenceActiveRef.current || !deviceGpsEnabledRef.current) {
        setActiveGeofenceAlerts((prev) => {
          const sims = prev.filter((a) => a.id.startsWith('sim_geo_'));
          return sims.length === prev.length ? prev : sims;
        });
        if (hadActiveSonarRef.current) {
          hadActiveSonarRef.current = false;
          stopSubmarineSonarLoop();
        }
        return;
      }

      if (!bypassStabilizer && !shouldAcceptLocationUpdate(userPos)) {
        return;
      }

      consumePendingNativeGeofenceAcksBeforeEval();

      const curReminders = remindersRef.current;
      const curSavedLocations = savedLocationsRef.current;
      const curLang = settingsRef.current.language || 'fa';

      const prevPos = currentUserPositionRef.current;
      currentUserPositionRef.current = userPos;
      const nowMs = Date.now();
      const movedMeters = prevPos
        ? calculateHaversineDistance(
            prevPos.latitude,
            prevPos.longitude,
            userPos.latitude,
            userPos.longitude
          )
        : 999;

      if (
        bypassStabilizer ||
        !prevPos ||
        movedMeters >= 2 ||
        nowMs - lastUiPositionUpdateMsRef.current >= 2500
      ) {
        lastUiPositionUpdateMsRef.current = nowMs;
        setCurrentUserPosition(userPos);
        saveLastKnownPosition(userPos);
      }

      const evaluatedAlerts = evaluateAllActiveGeofenceScenarios(
        userPos,
        curReminders,
        curSavedLocations,
        curLang,
        formatSavedLocationTitle
      );

      setActiveGeofenceAlerts((prev) =>
        areGeofenceAlertListsEqual(prev, evaluatedAlerts) ? prev : evaluatedAlerts
      );

      if (evaluatedAlerts.length === 0) {
        if (hadActiveSonarRef.current) {
          hadActiveSonarRef.current = false;
          stopSubmarineSonarLoop();
        }
        return;
      }

      // Priority #1 alert (index 0) drives the submarine sonar audio if not muted, not minimized, and not in visual-only phase
      const topPriority = evaluatedAlerts[0];
      const isTopMinimized = getGeofenceMinimizedState(topPriority.targetId);
      const effectiveMuted = Boolean(topPriority.isAudioMuted) || isTopMinimized;
      setSubmarineSonarMuted(effectiveMuted);
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        dismissActiveGeofenceStatusBarNotification();
      }
      if (!topPriority.isVisualOnly && topPriority.playAudio !== false && !effectiveMuted) {
        hadActiveSonarRef.current = true;
        updateSubmarineSonarDistance(
          topPriority.initialDistance,
          topPriority.radius || 200,
          topPriority.sonarMode || 'enter'
        );
      } else if (hadActiveSonarRef.current) {
        hadActiveSonarRef.current = false;
        stopSubmarineSonarLoop();
      }
    },
    [areGeofenceAlertListsEqual, consumePendingNativeGeofenceAcksBeforeEval]
  );

  // Resume temporarily paused geofence alerts when Edit modals close or when user returns from / cancels Google Maps navigation
  useEffect(() => {
    if (!isFormOpen && !isLocationModalOpen) {
      const resumed = resumeGeofenceAlertFromPause(undefined, 'edit');
      if (resumed && isGeofenceActive) {
        const pos = currentUserPositionRef.current || getLastKnownPosition();
        if (pos) {
          evaluateUserPositionAgainstAllGeofences(pos, true);
        }
      }
    }
  }, [isFormOpen, isLocationModalOpen, isGeofenceActive, evaluateUserPositionAgainstAllGeofences]);

  useEffect(() => {
    const handleReturnFromDirections = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const resumed = resumeGeofenceAlertFromPause(undefined, 'directions');
      if (resumed && isGeofenceActive) {
        const pos = currentUserPositionRef.current || getLastKnownPosition();
        if (pos) {
          evaluateUserPositionAgainstAllGeofences(pos, true);
        }
      }
    };
    window.addEventListener('focus', handleReturnFromDirections);
    document.addEventListener('visibilitychange', handleReturnFromDirections);
    return () => {
      window.removeEventListener('focus', handleReturnFromDirections);
      document.removeEventListener('visibilitychange', handleReturnFromDirections);
    };
  }, [isGeofenceActive, evaluateUserPositionAgainstAllGeofences]);

  // 500ms live scenario ticker while geofence radar is active
  useEffect(() => {
    if (!isGeofenceActive) {
      setActiveGeofenceAlerts((prev) => {
        const sims = prev.filter((a) => a.id.startsWith('sim_geo_'));
        return sims.length === prev.length ? prev : sims;
      });
      if (hadActiveSonarRef.current) {
        hadActiveSonarRef.current = false;
        stopSubmarineSonarLoop();
      }
      return;
    }
    const tickInterval = setInterval(() => {
      const syncGps = isDeviceGpsCurrentlyOnSync();
      if (syncGps !== null) {
        deviceGpsEnabledRef.current = syncGps;
      }
      if (!isGeofenceActiveRef.current || !deviceGpsEnabledRef.current) {
        setActiveGeofenceAlerts((prev) => {
          const sims = prev.filter((a) => a.id.startsWith('sim_geo_'));
          return sims.length === prev.length ? prev : sims;
        });
        if (hadActiveSonarRef.current) {
          hadActiveSonarRef.current = false;
          stopSubmarineSonarLoop();
        }
        return;
      }
      consumePendingNativeGeofenceAcksBeforeEval();
      const pos = currentUserPositionRef.current || getLastKnownPosition();
      if (!pos || (pos.timestamp && Date.now() - pos.timestamp > 3 * 60 * 1000)) return;
      const evaluated = evaluateAllActiveGeofenceScenarios(
        pos,
        remindersRef.current,
        savedLocationsRef.current,
        settingsRef.current.language || 'fa',
        formatSavedLocationTitle
      );
      setActiveGeofenceAlerts((prev) =>
        areGeofenceAlertListsEqual(prev, evaluated) ? prev : evaluated
      );
      if (evaluated.length === 0) {
        if (hadActiveSonarRef.current) {
          hadActiveSonarRef.current = false;
          stopSubmarineSonarLoop();
        }
      } else {
        const topPriority = evaluated[0];
        const isTopMinimized = getGeofenceMinimizedState(topPriority.targetId);
        const effectiveMuted = Boolean(topPriority.isAudioMuted) || isTopMinimized;
        setSubmarineSonarMuted(effectiveMuted);
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          dismissActiveGeofenceStatusBarNotification();
        }
        if (!topPriority.isVisualOnly && topPriority.playAudio !== false && !effectiveMuted) {
          hadActiveSonarRef.current = true;
          updateSubmarineSonarDistance(
            topPriority.initialDistance,
            topPriority.radius || 200,
            topPriority.sonarMode || 'enter'
          );
        } else if (hadActiveSonarRef.current) {
          hadActiveSonarRef.current = false;
          stopSubmarineSonarLoop();
        }
      }
    }, 500);
    return () => clearInterval(tickInterval);
  }, [
    isGeofenceActive,
    areGeofenceAlertListsEqual,
    consumePendingNativeGeofenceAcksBeforeEval,
  ]);

  // Whenever reminders or savedLocations are added/edited/toggled while geofence radar is active,
  // re-evaluate ONLY if device GPS is enabled AND we have a genuinely fresh coordinate from this session!
  useEffect(() => {
    if (!isGeofenceActive || !hasActiveGeofences) return;
    if (isDeviceGpsCurrentlyOnSync() === false || !deviceGpsEnabledRef.current) return;
    const pos = currentUserPositionRef.current;
    if (pos && pos.timestamp && Date.now() - pos.timestamp <= 90_000) {
      evaluateUserPositionAgainstAllGeofences(pos, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminders, savedLocations, isGeofenceActive, hasActiveGeofences]);

  // Geofence Evaluation Engine: Monitors user coordinates in-app & in background and evaluates both location-based reminders and saved location geofences
  useEffect(() => {
    if (!isGeofenceActive || !hasActiveGeofences) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;

    let isMounted = true;
    let timerId: any = null;
    let watchId: number | null = null;
    let lastReceivedFixMs = 0;

    const handlePositionUpdate = (pos: GeolocationPosition) => {
      if (!isMounted) return;
      if (isDeviceGpsCurrentlyOnSync() === false) {
        deviceGpsEnabledRef.current = false;
        return;
      }
      deviceGpsEnabledRef.current = true;
      lastReceivedFixMs = Date.now();
      const userPos: UserPosition = {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        speed: typeof pos.coords.speed === 'number' && Number.isFinite(pos.coords.speed) ? pos.coords.speed : null,
        timestamp: pos.timestamp || Date.now(),
      };
      evaluateUserPositionAgainstAllGeofences(userPos);
    };

    // Also listen for direct native Android LocationManager fixes dispatched from YaadGeofenceService
    const handleNativeLocationEvent = (e: Event) => {
      if (!isMounted) return;
      if (!isGeofenceActiveRef.current || isDeviceGpsCurrentlyOnSync() === false) return;
      deviceGpsEnabledRef.current = true;
      const customEv = e as CustomEvent<UserPosition>;
      if (
        customEv.detail &&
        typeof customEv.detail.latitude === 'number' &&
        typeof customEv.detail.longitude === 'number'
      ) {
        lastReceivedFixMs = Date.now();
        evaluateUserPositionAgainstAllGeofences({
          latitude: customEv.detail.latitude,
          longitude: customEv.detail.longitude,
          accuracy: customEv.detail.accuracy || 10,
          speed: typeof customEv.detail.speed === 'number' && Number.isFinite(customEv.detail.speed) ? customEv.detail.speed : null,
          timestamp: customEv.detail.timestamp || Date.now(),
        });
      }
    };
    window.addEventListener('yaad:native-location', handleNativeLocationEvent);

    const runGeofenceCheck = async (forceCurrentPosition: boolean = false) => {
      const syncGps = isDeviceGpsCurrentlyOnSync();
      if (syncGps === false) {
        deviceGpsEnabledRef.current = false;
        setActiveGeofenceAlerts((prev) => prev.filter((a) => a.id.startsWith('sim_geo_')));
        if (hadActiveSonarRef.current) {
          hadActiveSonarRef.current = false;
          stopSubmarineSonarLoop();
        }
        if (isMounted) {
          if (timerId) clearTimeout(timerId);
          timerId = setTimeout(() => runGeofenceCheck(false), 5000);
        }
        return;
      }
      if (!forceCurrentPosition && isNativeAndroidApp() && Date.now() - lastReceivedFixMs < 2500) {
        const cachedPos = currentUserPositionRef.current || getLastKnownPosition();
        const nextInterval = cachedPos
          ? getAdaptivePollingInterval(cachedPos, remindersRef.current, savedLocationsRef.current)
          : 2000;
        if (timerId) clearTimeout(timerId);
        timerId = setTimeout(() => runGeofenceCheck(false), nextInterval);
        return;
      }
      if (navigator.permissions && navigator.permissions.query) {
        try {
          const permStatus = await navigator.permissions.query({ name: 'geolocation' as any });
          if (permStatus.state === 'denied') {
            return;
          }
        } catch {
          // ignore
        }
      }
      if (!isMounted) return;

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!isMounted) return;
          handlePositionUpdate(pos);
          const userPos: UserPosition = {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            speed: typeof pos.coords.speed === 'number' && Number.isFinite(pos.coords.speed) ? pos.coords.speed : null,
            timestamp: pos.timestamp || Date.now(),
          };
          const nextInterval = getAdaptivePollingInterval(
            userPos,
            remindersRef.current,
            savedLocationsRef.current
          );
          if (timerId) clearTimeout(timerId);
          timerId = setTimeout(() => runGeofenceCheck(false), nextInterval);
        },
        (err) => {
          if (!isMounted) return;
          if ((err && err.code === 2) || isDeviceGpsCurrentlyOnSync() === false) {
            deviceGpsEnabledRef.current = false;
            setActiveGeofenceAlerts((prev) => prev.filter((a) => a.id.startsWith('sim_geo_')));
            if (hadActiveSonarRef.current) {
              hadActiveSonarRef.current = false;
              stopSubmarineSonarLoop();
            }
          }
          if (timerId) clearTimeout(timerId);
          timerId = setTimeout(() => runGeofenceCheck(false), 10000);
        },
        { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
      );
    };

    // Start continuous watchPosition alongside fallback polling for <2s boundary detection
    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          handlePositionUpdate(pos);
        },
        (err) => {
          if ((err && err.code === 2) || isDeviceGpsCurrentlyOnSync() === false) {
            deviceGpsEnabledRef.current = false;
          }
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 }
      );
    } catch {
      // ignore if watchPosition fails
    }

    // Re-check immediately when app returns from background or visibility changes
    const handleVisibilityOrAppResume = () => {
      if (isMounted) {
        runGeofenceCheck(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityOrAppResume);
    let appStateListener: { remove: () => Promise<void> } | null = null;
    try {
      CapacitorApp.addListener('appStateChange', () => {
        if (isMounted) {
          runGeofenceCheck(true);
        }
      })
        .then((sub) => {
          appStateListener = sub;
        })
        .catch(() => {});
    } catch {
      // ignore
    }

    // Initial check
    runGeofenceCheck(true);

    return () => {
      isMounted = false;
      if (timerId) clearTimeout(timerId);
      if (watchId !== null) {
        try {
          navigator.geolocation.clearWatch(watchId);
        } catch {
          // ignore
        }
      }
      window.removeEventListener('yaad:native-location', handleNativeLocationEvent);
      document.removeEventListener('visibilitychange', handleVisibilityOrAppResume);
      if (appStateListener) {
        appStateListener.remove().catch(() => {});
      }
    };
  }, [isGeofenceActive, hasActiveGeofences, evaluateUserPositionAgainstAllGeofences, verifyGpsTurnedOnForGeofence]);

  const activateGeofenceMonitoringFlow = useCallback(
    (
      nextReminders?: Reminder[],
      nextLocations?: SavedLocation[]
    ) => {
      const remList = nextReminders ?? remindersRef.current;
      const locList = nextLocations ?? savedLocationsRef.current;
      const lang = settingsRef.current.language || 'fa';

      syncGeofencesWithNativeAndroid(true, remList, locList, lang);

      requestLocationPermission()
        .then((granted) => {
          if (!granted) {
            setAndroidPermissionModal({
              isOpen: true,
              type: 'location',
              onRetry: () => activateGeofenceMonitoringFlow(),
            });
            return;
          }
          // Re-sync immediately after permission dialog resolves so YaadGeofenceService starts in foreground
          syncGeofencesWithNativeAndroid(
            true,
            remindersRef.current,
            savedLocationsRef.current,
            settingsRef.current.language || 'fa'
          );
          verifyGpsTurnedOnForGeofence();

          if (typeof navigator !== 'undefined' && navigator.geolocation) {
            navigator.geolocation.getCurrentPosition(
              (pos) => {
                if (isDeviceGpsCurrentlyOnSync() === false) return;
                deviceGpsEnabledRef.current = true;
                evaluateUserPositionAgainstAllGeofences(
                  {
                    latitude: pos.coords.latitude,
                    longitude: pos.coords.longitude,
                    accuracy: pos.coords.accuracy,
                    timestamp: pos.timestamp || Date.now(),
                  },
                  true
                );
              },
              () => {},
              { enableHighAccuracy: true, timeout: 6000, maximumAge: 0 }
            );
          }
        })
        .catch(() => {});
    },
    [verifyGpsTurnedOnForGeofence, evaluateUserPositionAgainstAllGeofences]
  );

  const handleToggleGeofenceService = (newState?: boolean) => {
    const nextVal = typeof newState === 'boolean' ? newState : !isGeofenceActiveRef.current;
    if (nextVal && !proEntitlementRef.current.hasProAccess) {
      openProPaywall('geofence');
      return;
    }
    isGeofenceActiveRef.current = nextVal;
    setIsGeofenceActive(nextVal);
    setGeofenceTrackingEnabled(nextVal);

    if (nextVal) {
      resetGeofenceProximityState();
      activateGeofenceMonitoringFlow();
    } else {
      stopSubmarineSonarLoop();
      stopAlarmRinging();
      setGeofenceMinimizedState(undefined, false, false);
      setActiveGeofenceAlerts((prev) => prev.filter((a) => a.id.startsWith('sim_geo_')));
      syncGeofencesWithNativeAndroid(
        false,
        remindersRef.current,
        savedLocationsRef.current,
        settingsRef.current.language || 'fa'
      );
    }

    showSyncNotification(
      nextVal
        ? (isEn ? 'Geofence radar activated' : 'رادار پایش حصار مکانی فعال شد')
        : (isEn ? 'Geofence radar paused' : 'رادار پایش حصار مکانی متوقف شد')
    );
  };

  const handleToggleLocationCheckpoint = (locationId: string) => {
    if (!proEntitlementRef.current.hasProAccess) {
      openProPaywall('geofence');
      return;
    }
    const lang = settingsRef.current.language || 'fa';
    const isEnLang = lang === 'en';
    resetGeofenceProximityState(locationId);
    const nextLocations = savedLocationsRef.current.map((loc) => {
      if (loc.id !== locationId) return loc;
      if (!loc.geofence) return loc;
      const willBeActive = !loc.geofence.enabled;
      if (willBeActive) {
        isGeofenceActiveRef.current = true;
        setIsGeofenceActive(true);
        setGeofenceTrackingEnabled(true);
      }
      showSyncNotification(
        willBeActive
          ? (isEnLang ? `Geofence activated for ${loc.title}` : `حصار مکانی ${loc.title} فعال شد`)
          : (isEnLang ? `Geofence paused for ${loc.title}` : `حصار مکانی ${loc.title} متوقف شد`)
      );
      return {
        ...loc,
        geofence: {
          ...loc.geofence,
          enabled: willBeActive,
          disabledByTrialExpiry: false,
          lastTriggeredAt: undefined,
          hasTriggered: false,
        },
      };
    });
    savedLocationsRef.current = nextLocations;
    setSavedLocations(nextLocations);
    const toggledLoc = nextLocations.find((l) => l.id === locationId);
    if (toggledLoc?.geofence?.enabled) {
      activateGeofenceMonitoringFlow(remindersRef.current, nextLocations);
    } else {
      const cleanId = locationId.replace(/^(loc_|rem_)/, '');
      acknowledgeGeofenceAlert(cleanId, true);
      setActiveGeofenceAlerts((prevList) => {
        const remaining = prevList.filter((item) => {
          const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
          return itemClean !== cleanId && item.targetId !== locationId;
        });
        if (remaining.length === 0) {
          stopSubmarineSonarLoop();
        }
        return remaining.length === prevList.length ? prevList : remaining;
      });
      syncGeofencesWithNativeAndroid(
        isGeofenceActiveRef.current,
        remindersRef.current,
        nextLocations,
        lang
      );
    }
  };

  const handleUpdateLocationGeofence = (
    locationId: string,
    updates: { radius?: number; triggerOn?: 'enter' | 'exit' }
  ) => {
    if (!proEntitlementRef.current.hasProAccess) {
      openProPaywall('geofence');
      return;
    }
    resetGeofenceProximityState(locationId);
    const nextLocations = savedLocationsRef.current.map((loc) => {
      if (loc.id !== locationId || !loc.geofence) return loc;
      return {
        ...loc,
        geofence: {
          ...loc.geofence,
          ...(typeof updates.radius === 'number'
            ? { radius: Math.max(10, Math.min(25000, Math.round(updates.radius))) }
            : {}),
          ...(updates.triggerOn ? { triggerOn: updates.triggerOn } : {}),
          lastTriggeredAt: undefined,
          hasTriggered: false,
        },
      };
    });
    savedLocationsRef.current = nextLocations;
    setSavedLocations(nextLocations);

    syncGeofencesWithNativeAndroid(
      isGeofenceActiveRef.current,
      remindersRef.current,
      nextLocations,
      settingsRef.current.language || 'fa'
    );

    const updatedLoc = nextLocations.find((l) => l.id === locationId);
    if (
      isGeofenceActiveRef.current &&
      updatedLoc?.geofence?.enabled &&
      isDeviceGpsCurrentlyOnSync() !== false &&
      typeof navigator !== 'undefined' &&
      navigator.geolocation
    ) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (isDeviceGpsCurrentlyOnSync() === false) return;
          deviceGpsEnabledRef.current = true;
          evaluateUserPositionAgainstAllGeofences(
            {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy,
              speed: typeof pos.coords.speed === 'number' && Number.isFinite(pos.coords.speed) ? pos.coords.speed : null,
              timestamp: pos.timestamp || Date.now(),
            },
            true
          );
        },
        () => {},
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 0 }
      );
    }
  };

  // Google sign in / out handlers (Web/PWA only; disabled on native Android APK)
  const handleGoogleSignIn = async (options?: {
    openCalendar?: boolean;
  }) => {
    if (isNativeAndroidApp()) return;
    try {
      const result = await signInWithGoogle(options);
      setGoogleUser(result.user);
      setGoogleToken(result.accessToken);
      showSyncNotification(
        isEn
          ? 'Google Calendar connected.'
          : 'حساب تقویم گوگل (Google Calendar) متصل و باز شد.'
      );
    } catch (err: any) {
      showSyncNotification(
        (isEn ? 'Google connection error: ' : 'خطا در اتصال به حساب گوگل: ') + (err?.message || '')
      );
    }
  };

  const handleGoogleSignOut = async () => {
    try {
      await signOutGoogle();
      setGoogleUser(null);
      setGoogleToken(null);
      showSyncNotification('از حساب گوگل خارج شدید.');
    } catch (err: any) {
      console.error('Sign out error:', err);
    }
  };

  const showSyncNotification = (msg: string) => {
    setSyncToast(msg);
    setTimeout(() => setSyncToast(null), 3500);
  };

  // Handler: Save Reminder
  const handleSaveReminder = async (
    data: Omit<Reminder, 'id' | 'createdAt' | 'status' | 'postponeCount'>,
    syncGoogle?: boolean,
    stayOnCurrentTab?: boolean
  ) => {
    let calendarEventId: string | undefined = undefined;

    // Check native notification, exact alarm (Android 12+), and full-screen intent (Android 14+) permissions
    if (isNativeAndroidApp()) {
      const perms = await checkAllPermissionsStatus().catch(() => null);
      if (perms && !perms.notifications) {
        const granted = await requestNotificationPermission().catch(() => false);
        if (!granted) {
          setAndroidPermissionModal({
            isOpen: true,
            type: 'notifications',
            onRetry: () => requestNotificationPermission(),
          });
        }
      } else if (perms && perms.exactAlarm === false) {
        setAndroidPermissionModal({
          isOpen: true,
          type: 'exact_alarm',
        });
      } else if (perms && perms.fullScreenIntent === false) {
        setAndroidPermissionModal({
          isOpen: true,
          type: 'full_screen_intent',
        });
      }
    } else if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      requestNotificationPermission().then((granted) => {
        if (!granted) {
          setAndroidPermissionModal({
            isOpen: true,
            type: 'notifications',
            onRetry: () => requestNotificationPermission(),
          });
        }
      });
    }

    const curSettings = settingsRef.current;

    // Optional Google Calendar sync (Web/PWA only)
    if (!isNativeAndroidApp() && syncGoogle && googleToken) {
      try {
        const dummyReminder: Reminder = {
          ...data,
          id: 'temp',
          createdAt: Date.now(),
          status: 'pending',
          postponeCount: 0,
        };
        calendarEventId = await syncReminderToCalendar(dummyReminder, googleToken);
        showSyncNotification('یادآور با Google Calendar همگام‌سازی شد.');
      } catch (err: any) {
        console.warn('Calendar sync error:', err);
        showSyncNotification('ذخیره محلی انجام شد (همگام‌سازی تقویم با خطا مواجه شد)');
      }
    }

    if (editingReminder) {
      const editedId = editingReminder.id;
      const cleanId = editedId.replace(/^(loc_|rem_)/, '');
      removeAlarmReminderFromBundle(editedId);
      triggeredAlarmsRef.current.delete(editedId);
      recentNotificationActionsRef.current.delete(editedId);
      resetGeofenceProximityState(editedId);

      const isFutureSchedule = data.dueTimestamp >= Date.now();
      const updatedReminder: Reminder = {
        ...editingReminder,
        ...data,
        status: isFutureSchedule ? 'pending' : editingReminder.status,
        acknowledged: false,
        lastActionAt: undefined,
        postponeCount: isFutureSchedule ? 0 : editingReminder.postponeCount,
        autoRepeatCount: isFutureSchedule ? 0 : editingReminder.autoRepeatCount,
        postponedAt: isFutureSchedule ? undefined : editingReminder.postponedAt,
        notifiedAt: isFutureSchedule ? undefined : editingReminder.notifiedAt,
        completedAt: isFutureSchedule ? undefined : editingReminder.completedAt,
        googleCalendarEventId: calendarEventId || editingReminder.googleCalendarEventId,
      };

      // Reschedule Android Local Notification
      rescheduleReminderNotification(editedId, updatedReminder, curSettings).catch(() => {});

      const nextReminders = remindersRef.current.map((r) =>
        r.id === editedId ? updatedReminder : r
      );
      remindersRef.current = nextReminders;
      setReminders(nextReminders);
      try {
        localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(nextReminders));
      } catch {}

      if (updatedReminder.geofence?.enabled) {
        isGeofenceActiveRef.current = true;
        setIsGeofenceActive(true);
        setGeofenceTrackingEnabled(true);
        activateGeofenceMonitoringFlow(nextReminders, savedLocationsRef.current);
      } else {
        acknowledgeGeofenceAlert(cleanId, true);
        setActiveGeofenceAlerts((prevList) => {
          const remaining = prevList.filter((item) => {
            const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
            return itemClean !== cleanId && item.targetId !== editedId;
          });
          if (remaining.length === 0) {
            stopSubmarineSonarLoop();
          }
          return remaining.length === prevList.length ? prevList : remaining;
        });
        syncGeofencesWithNativeAndroid(
          isGeofenceActiveRef.current,
          nextReminders,
          savedLocationsRef.current,
          curSettings.language || 'fa'
        );
      }

      setEditingReminder(null);
    } else {
      const newId = 'rem_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
      const newReminder: Reminder = {
        ...data,
        id: newId,
        notificationId: getNotificationId(newId),
        createdAt: Date.now(),
        status: 'pending',
        acknowledged: false,
        postponeCount: 0,
        googleCalendarEventId: calendarEventId,
      };

      // Schedule Android Local Notification
      scheduleReminderNotification(newReminder, curSettings).catch(() => {});

      const nextReminders = [newReminder, ...remindersRef.current];
      remindersRef.current = nextReminders;
      setReminders(nextReminders);
      triggerReviewFlow({ delayMs: 800 }).catch(() => {});

      if (newReminder.geofence?.enabled) {
        resetGeofenceProximityState(newId);
        isGeofenceActiveRef.current = true;
        setIsGeofenceActive(true);
        setGeofenceTrackingEnabled(true);
        activateGeofenceMonitoringFlow(nextReminders, savedLocationsRef.current);
      }
    }
    if (!stayOnCurrentTab && activeMainTab === 'reminders') {
      triggerScrollToNow();
    }
  };

  // Handler: Save / Edit Idea Note (with optional Reminder from the bottom expandable menu)
  const handleSaveIdea = (
    newIdeaData: Omit<IdeaNote, 'id' | 'createdAt'>,
    reminderData?: Omit<Reminder, 'id' | 'createdAt' | 'status' | 'postponeCount'> | null
  ) => {
    if (!proEntitlementRef.current.hasProAccess) {
      openProPaywall('ideas');
      return;
    }
    let linkedRemId = editingIdea?.linkedReminderId;

    if (reminderData) {
      const existingRem = linkedRemId ? remindersRef.current.find((r) => r.id === linkedRemId) : undefined;
      if (existingRem && linkedRemId) {
        triggeredAlarmsRef.current.delete(linkedRemId);
        recentNotificationActionsRef.current.delete(linkedRemId);
        const updatedRem: Reminder = {
          ...existingRem,
          ...reminderData,
          status: reminderData.dueTimestamp >= Date.now() ? 'pending' : existingRem.status,
          acknowledged: false,
          lastActionAt: undefined,
        };
        rescheduleReminderNotification(linkedRemId, updatedRem, settings).catch(() => {});
        const nextReminders = remindersRef.current.map((r) => (r.id === linkedRemId ? updatedRem : r));
        remindersRef.current = nextReminders;
        setReminders(nextReminders);
      } else {
        const newRemId = 'rem_idea_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        linkedRemId = newRemId;
        const newRem: Reminder = {
          ...reminderData,
          id: newRemId,
          notificationId: getNotificationId(newRemId),
          createdAt: Date.now(),
          status: 'pending',
          acknowledged: false,
          postponeCount: 0,
        };
        scheduleReminderNotification(newRem, settings).catch(() => {});
        const nextReminders = [newRem, ...remindersRef.current];
        remindersRef.current = nextReminders;
        setReminders(nextReminders);
        triggerReviewFlow({ delayMs: 800 }).catch(() => {});
      }
    } else if (editingIdea?.linkedReminderId) {
      // User turned off the reminder for this idea
      const oldRemId = editingIdea.linkedReminderId;
      cancelReminderNotification(oldRemId).catch(() => {});
      const nextReminders = remindersRef.current.filter((r) => r.id !== oldRemId);
      remindersRef.current = nextReminders;
      setReminders(nextReminders);
      linkedRemId = undefined;
    }

    const finalIdeaData: Omit<IdeaNote, 'id' | 'createdAt'> = {
      ...newIdeaData,
      linkedReminderId: reminderData ? linkedRemId : undefined,
    };

    if (editingIdea) {
      setIdeas((prev) =>
        prev.map((i) => (i.id === editingIdea.id ? { ...i, ...finalIdeaData } : i))
      );
      setEditingIdea(null);
      showSyncNotification(
        reminderData
          ? (settings.language === 'en' ? 'Idea & Reminder updated!' : 'ایده و یادآور آن با موفقیت بروزرسانی شد.')
          : (settings.language === 'en' ? 'Idea updated.' : 'ایده با موفقیت ویرایش شد.')
      );
    } else {
      const newIdea: IdeaNote = {
        ...finalIdeaData,
        id: 'idea_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
        createdAt: Date.now(),
      };
      setIdeas((prev) => [newIdea, ...prev]);
      showSyncNotification(
        reminderData
          ? (settings.language === 'en' ? 'Idea & Reminder saved!' : 'ایده به همراه یادآور با موفقیت ثبت شد.')
          : (settings.language === 'en' ? 'Idea saved.' : 'ایده با موفقیت ذخیره شد.')
      );
    }
    setOpenIdeaReminderMenuByDefault(false);
  };

  const handleDeleteIdea = (id: string) => {
    setIdeas((prev) =>
      prev.map((i) => (i.id === id ? { ...i, deletedAt: Date.now() } : i))
    );
    showSyncNotification(settings.language === 'en' ? 'Idea moved to recycle bin.' : 'ایده به سطل بازیافت منتقل شد.');
  };

  // Handler: Save / Edit Location (ثبت لوکیشن با تکیه بر GPS و گوگل مپ)
  const handleSaveLocation = (
    newLocData: Omit<SavedLocation, 'id' | 'createdAt'>,
    alsoCreateReminder?: boolean
  ) => {
    if (!proEntitlementRef.current.hasProAccess) {
      openProPaywall('locations');
      return;
    }
    const curSettings = settingsRef.current;
    if (editingLocation) {
      const editedId = editingLocation.id;
      const cleanId = editedId.replace(/^(loc_|rem_)/, '');
      const updatedLoc: SavedLocation = { ...editingLocation, ...newLocData };
      resetGeofenceProximityState(editedId);

      const nextLocations = savedLocationsRef.current.map((l) =>
        l.id === editedId ? updatedLoc : l
      );
      savedLocationsRef.current = nextLocations;
      setSavedLocations(nextLocations);

      if (updatedLoc.geofence?.enabled) {
        isGeofenceActiveRef.current = true;
        setIsGeofenceActive(true);
        setGeofenceTrackingEnabled(true);
        activateGeofenceMonitoringFlow(remindersRef.current, nextLocations);
      } else {
        acknowledgeGeofenceAlert(cleanId, true);
        setActiveGeofenceAlerts((prevList) => {
          const remaining = prevList.filter((item) => {
            const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
            return itemClean !== cleanId && item.targetId !== editedId;
          });
          if (remaining.length === 0) {
            stopSubmarineSonarLoop();
          }
          return remaining.length === prevList.length ? prevList : remaining;
        });
        syncGeofencesWithNativeAndroid(
          isGeofenceActiveRef.current,
          remindersRef.current,
          nextLocations,
          curSettings.language || 'fa'
        );
      }

      setEditingLocation(null);
      showSyncNotification(curSettings.language === 'en' ? 'Location updated successfully.' : 'موقعیت مکانی با موفقیت ویرایش شد.');
    } else {
      const newLocation: SavedLocation = {
        ...newLocData,
        id: 'loc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
        createdAt: Date.now(),
      };
      resetGeofenceProximityState(newLocation.id);
      const nextLocations = [newLocation, ...savedLocationsRef.current];
      savedLocationsRef.current = nextLocations;
      setSavedLocations(nextLocations);

      if (newLocation.geofence?.enabled) {
        isGeofenceActiveRef.current = true;
        setIsGeofenceActive(true);
        setGeofenceTrackingEnabled(true);
        activateGeofenceMonitoringFlow(remindersRef.current, nextLocations);
      }

      showSyncNotification(curSettings.language === 'en' ? 'Location saved successfully.' : 'موقعیت مکانی با موفقیت ذخیره شد.');

      // If user checked "ثبت همزمان در لیست یادآورها"
      if (alsoCreateReminder) {
        const remId = 'rem_loc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        const reminderPayload: Reminder = {
          id: remId,
          notificationId: getNotificationId(remId),
          title: curSettings.language === 'en' ? `Visit place: ${newLocData.title}` : `مراجعه به مکان: ${newLocData.title}`,
          description: `${newLocData.description ? newLocData.description + '\n' : ''}${curSettings.language === 'en' ? 'Google Maps link:' : 'لینک گوگل مپ:'} ${newLocData.googleMapsUrl}`,
          category: 'work',
          priority: 'medium',
          dueTimestamp: Date.now() + 3600000 * 2, // 2 hours from now
          status: 'pending',
          acknowledged: false,
          createdAt: Date.now(),
          postponeCount: 0,
          ringTune: 'work',
          voiceReadAloud: false,
          imageUrl: newLocData.photoUrl,
        };
        scheduleReminderNotification(reminderPayload, curSettings).catch(() => {});
        const nextReminders = [reminderPayload, ...remindersRef.current];
        remindersRef.current = nextReminders;
        setReminders(nextReminders);
      }
    }
    scrollToLocationsTop();
  };

  const scrollToLocationsTop = () => {
    if (typeof window === 'undefined') return;
    const doScroll = () => {
      try {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      } catch {
        window.scrollTo(0, 0);
      }
    };
    doScroll();
    setTimeout(doScroll, 60);
  };

  useEffect(() => {
    if (activeMainTab === 'locations') {
      scrollToLocationsTop();
    }
  }, [activeMainTab, isLocationModalOpen, locationFilter]);

  const handleDeleteLocation = (id: string) => {
    const nextLocations = savedLocationsRef.current.map((loc) =>
      loc.id === id ? { ...loc, deletedAt: Date.now() } : loc
    );
    savedLocationsRef.current = nextLocations;
    setSavedLocations(nextLocations);

    resetGeofenceProximityState(id);
    const cleanId = id.replace(/^(loc_|rem_)/, '');
    acknowledgeGeofenceAlert(cleanId, true);
    setActiveGeofenceAlerts((prevList) => {
      const remaining = prevList.filter((item) => {
        const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
        return itemClean !== cleanId && item.targetId !== id;
      });
      if (remaining.length === 0) {
        stopSubmarineSonarLoop();
      }
      return remaining.length === prevList.length ? prevList : remaining;
    });
    syncGeofencesWithNativeAndroid(
      isGeofenceActiveRef.current,
      remindersRef.current,
      nextLocations,
      settings.language
    );

    showSyncNotification(settings.language === 'en' ? 'Location moved to recycle bin.' : 'مکان به سطل بازیافت منتقل شد.');
  };

  // Handler: Save / Edit Occasion (مناسبت‌ها: تولد، سالگردها و رویدادهای مهم)
  const handleSaveOccasion = (
    newOccData: Omit<Occasion, 'id' | 'createdAt'>,
    alsoCreateReminder?: boolean
  ) => {
    if (!proEntitlementRef.current.hasProAccess) {
      openProPaywall('occasions');
      return;
    }
    setDefaultOccasionType(newOccData.type);
    setSelectedOccasionTypeFilter((prev) => (prev === 'all' ? prev : newOccData.type));

    if (editingOccasion) {
      setOccasions((prev) =>
        prev.map((o) => (o.id === editingOccasion.id ? { ...o, ...newOccData } : o))
      );
      setEditingOccasion(null);
      showSyncNotification(settings.language === 'en' ? 'Occasion updated successfully.' : 'مناسبت با موفقیت ویرایش شد.');
    } else {
      const newOccasion: Occasion = {
        ...newOccData,
        id: 'occ_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
        createdAt: Date.now(),
      };
      setOccasions((prev) => [newOccasion, ...prev]);
      showSyncNotification(settings.language === 'en' ? 'New occasion saved successfully.' : 'مناسبت جدید با موفقیت ثبت شد.');

      // Automatically create a Reminder with alarm if requested (staying on current page!)
      if (alsoCreateReminder) {
        const reminderPayload = createReminderFromOccasion(newOccasion, {
          language: settings.language === 'en' ? 'en' : 'fa',
        });
        handleSaveReminder(reminderPayload, false, true);
      }
    }
  };

  const handleDeleteOccasion = (id: string) => {
    setOccasions((prev) =>
      prev.map((o) => (o.id === id ? { ...o, deletedAt: Date.now() } : o))
    );
    showSyncNotification(settings.language === 'en' ? 'Occasion moved to recycle bin.' : 'مناسبت به سطل بازیافت منتقل شد.');
  };

  const handleCreateReminderFromOccasion = (occasion: Occasion) => {
    const reminderPayload = createReminderFromOccasion(occasion, {
      language: settings.language === 'en' ? 'en' : 'fa',
    });
    handleSaveReminder(reminderPayload, false, true);
    showSyncNotification(
      settings.language === 'en'
        ? `Reminder set for "${occasion.title}".`
        : `آلارم یادآور برای مناسبت «${occasion.title}» تنظیم شد.`
    );
  };

  // Handler: Restore local backup data (پشتیبان‌گیری و بازیابی محلی)
  const handleRestoreData = (
    data: {
      reminders?: Reminder[];
      ideas?: IdeaNote[];
      savedLocations?: SavedLocation[];
      occasions?: Occasion[];
      settings?: Partial<AppSettings>;
    },
    mode: 'replace' | 'merge',
    shouldReload = false
  ) => {
    // 1. Sanitize incoming arrays (mark past-due restored reminders as acknowledged so they don't fire false alarms)
    const restoreNow = Date.now();
    const cleanReminders = (data.reminders || [])
      .filter((r) => r?.id && !r.id.startsWith('seed-'))
      .map((r) => {
        if (r.dueTimestamp <= restoreNow || r.deletedAt) {
          if (r.deletedAt) {
            triggeredAlarmsRef.current.add(r.id);
            return r;
          }
          const recovered = recoverMissedRecurringReminder(r, restoreNow, restoreNow);
          if (!recovered.advanced) {
            triggeredAlarmsRef.current.add(r.id);
          }
          return recovered.reminder;
        }
        return r;
      });
    const cleanIdeas = (data.ideas || []).filter(
      (i) => i?.id && i.id !== 'idea-1' && !i.id.startsWith('seed-')
    );
    const cleanLocations = (data.savedLocations || []).filter(
      (l) => l?.id && !l.id.startsWith('seed-') && !l.id.startsWith('sample_')
    );
    const cleanOccasions = (data.occasions || []).filter(
      (o) =>
        o?.id &&
        o.id !== 'sample_occ_1' &&
        o.id !== 'sample_occ_2' &&
        !o.id.startsWith('sample_') &&
        !o.id.startsWith('seed-')
    );

    let finalReminders: Reminder[] = [];
    let finalIdeas: IdeaNote[] = [];
    let finalLocations: SavedLocation[] = [];
    let finalOccasions: Occasion[] = [];
    let finalSettings: AppSettings = settingsRef.current;

    if (mode === 'replace') {
      finalReminders = cleanReminders;
      finalIdeas = cleanIdeas;
      finalLocations = cleanLocations;
      finalOccasions = cleanOccasions;
      if (data.settings) {
        finalSettings = { ...settingsRef.current, ...data.settings };
      }
    } else {
      // Merge mode: keep unique IDs and un-delete items that are active in the backup
      const curR = remindersRef.current;
      const backupRMap = new Map(cleanReminders.map((r) => [r.id, r]));
      const curRIds = new Set(curR.map((r) => r.id));
      const newR = cleanReminders.filter((r) => !curRIds.has(r.id));
      const mergedExistingR = curR.map((r) => {
        const b = backupRMap.get(r.id);
        return r.deletedAt && b && !b.deletedAt ? b : r;
      });
      finalReminders = [...newR, ...mergedExistingR];

      const curI = ideasRef.current;
      const backupIMap = new Map(cleanIdeas.map((i) => [i.id, i]));
      const curIIds = new Set(curI.map((i) => i.id));
      const newI = cleanIdeas.filter((i) => !curIIds.has(i.id));
      const mergedExistingI = curI.map((i) => {
        const b = backupIMap.get(i.id);
        return i.deletedAt && b && !b.deletedAt ? b : i;
      });
      finalIdeas = [...newI, ...mergedExistingI];

      const curL = savedLocationsRef.current;
      const backupLMap = new Map(cleanLocations.map((l: SavedLocation) => [l.id, l]));
      const curLIds = new Set(curL.map((l: SavedLocation) => l.id));
      const newL = cleanLocations.filter((l: SavedLocation) => !curLIds.has(l.id));
      const mergedExistingL = curL.map((l: SavedLocation) => {
        const b = backupLMap.get(l.id);
        return l.deletedAt && b && !b.deletedAt ? b : l;
      });
      finalLocations = [...newL, ...mergedExistingL];

      const curO = occasionsRef.current;
      const backupOMap = new Map(cleanOccasions.map((o) => [o.id, o]));
      const curOIds = new Set(curO.map((o) => o.id));
      const newO = cleanOccasions.filter((o) => !curOIds.has(o.id));
      const mergedExistingO = curO.map((o) => {
        const b = backupOMap.get(o.id);
        return o.deletedAt && b && !b.deletedAt ? b : o;
      });
      finalOccasions = [...newO, ...mergedExistingO];

      if (data.settings) {
        finalSettings = { ...settingsRef.current, ...data.settings };
      }
    }

    // 2. Persist directly and immediately into the exact localStorage keys
    try {
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(finalReminders));
      localStorage.setItem(IDEAS_STORAGE_KEY, JSON.stringify(finalIdeas));
      localStorage.setItem(LOCATIONS_STORAGE_KEY, JSON.stringify(finalLocations));
      localStorage.setItem(OCCASIONS_STORAGE_KEY, JSON.stringify(finalOccasions));
      if (finalSettings) {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(finalSettings));
      }

      // Also update backup vault in localStorage
      const vaultPayload = {
        version: 3,
        updatedAt: Date.now(),
        folder: LOCAL_BACKUP_FOLDER_NAME,
        source: 'local_folder',
        reminders: finalReminders,
        ideas: finalIdeas,
        savedLocations: finalLocations,
        occasions: finalOccasions,
        settings: finalSettings,
      };
      localStorage.setItem(AUTO_BACKUP_STORAGE_KEY, JSON.stringify(vaultPayload));
      localStorage.setItem(LAST_LOCAL_BACKUP_KEY, String(Date.now()));
    } catch (err) {
      console.warn('[handleRestoreData] Error writing to localStorage:', err);
    }

    // 3. Synchronize refs, clear stale geofence runtime states, and update React states
    remindersRef.current = finalReminders;
    ideasRef.current = finalIdeas;
    savedLocationsRef.current = finalLocations;
    occasionsRef.current = finalOccasions;
    settingsRef.current = finalSettings;

    resetGeofenceProximityState();
    setGeofenceMinimizedState(undefined, false, false);
    stopSubmarineSonarLoop();
    setActiveGeofenceAlerts([]);

    const hasRestoredActiveGeofences =
      finalReminders.some(
        (r) => !r.deletedAt && r.status !== 'completed' && r.geofence?.enabled
      ) || finalLocations.some((l) => !l.deletedAt && l.geofence?.enabled);

    let nextGeofenceActive = isGeofenceActiveRef.current;
    if (hasRestoredActiveGeofences && proEntitlementRef.current.hasProAccess) {
      nextGeofenceActive = true;
    } else if (mode === 'replace' && !hasRestoredActiveGeofences) {
      nextGeofenceActive = false;
    }
    isGeofenceActiveRef.current = nextGeofenceActive;
    setIsGeofenceActive(nextGeofenceActive);
    setGeofenceTrackingEnabled(nextGeofenceActive);

    setReminders(finalReminders);
    setIdeas(finalIdeas);
    setSavedLocations(finalLocations);
    setOccasions(finalOccasions);
    setSettings(finalSettings);

    performAutoBackup(
      {
        reminders: finalReminders,
        ideas: finalIdeas,
        savedLocations: finalLocations,
        occasions: finalOccasions,
        settings: finalSettings,
      },
      { forceReplace: mode === 'replace' }
    ).catch(() => {});

    // 4. Re-schedule local notifications and sync restored geofences immediately with Native Android
    syncAllRemindersWithLocalNotifications(finalReminders, finalSettings).catch(() => {});
    syncGeofencesWithNativeAndroid(
      nextGeofenceActive,
      finalReminders,
      finalLocations,
      finalSettings.language || 'fa'
    );
    if (!shouldReload && nextGeofenceActive && hasRestoredActiveGeofences) {
      activateGeofenceMonitoringFlow(finalReminders, finalLocations);
    }

    // 5. Success toast
    const totalCount =
      finalReminders.length + finalIdeas.length + finalLocations.length + finalOccasions.length;
    showSyncNotification(
      finalSettings.language === 'en'
        ? `Data restored successfully (${totalCount} items).`
        : `داده‌ها با موفقیت بازیابی و در حافظه ذخیره شدند (${toPersianDigits(totalCount)} مورد).`
    );

    if (shouldReload) {
      setTimeout(() => {
        window.location.reload();
      }, 1200);
    }
  };

  // Handler: Complete reminder explicitly (called by Alarm Modal, notifications, and complete actions)
  // Guarantees stopping sound when bundle empties, closing modal item, and prevents re-triggering
  const handleCompleteReminder = (id: string) => {
    removeAlarmReminderFromBundle(id);
    triggeredAlarmsRef.current.add(id);
    recordNotificationAction(id);

    // Clear continuous out-of-app & Android Local Notification for completed reminder
    clearOutOfAppPersistentNotification(id);
    cancelReminderNotification(id).catch(() => {});
    dismissDeliveredNotifications(id).catch(() => {});

    resetGeofenceProximityState(id);
    const cleanId = id.replace(/^(loc_|rem_)/, '');
    acknowledgeGeofenceAlert(cleanId, true);
    setActiveGeofenceAlerts((prevList) => {
      const remaining = prevList.filter((item) => {
        const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
        return itemClean !== cleanId && item.targetId !== id;
      });
      if (remaining.length === 0) {
        stopSubmarineSonarLoop();
      }
      return remaining.length === prevList.length ? prevList : remaining;
    });

    const curSettings = settingsRef.current;
    const updated = remindersRef.current.map((r) => {
      if (r.id === id) {
        // If recurring reminder is being marked completed, advance to next recurrence (unless recurrenceCount reached 1)
        const hasRemainingRepeats = r.recurrenceCount === undefined || r.recurrenceCount > 1;
        if (r.recurrence && r.recurrence !== 'none' && hasRemainingRepeats) {
          const nextDue = getNextRecurrenceTimestamp(r, Date.now());
          if (nextDue) {
            const recurringUpdated: Reminder = {
              ...r,
              dueTimestamp: nextDue,
              recurrenceCount: r.recurrenceCount && r.recurrenceCount > 1 ? r.recurrenceCount - 1 : undefined,
              status: 'pending',
              completedAt: undefined,
              postponeCount: 0,
              acknowledged: false,
              lastActionAt: Date.now(),
            };
            // Schedule next recurrence in Android Local Notifications
            scheduleReminderNotification(recurringUpdated, curSettings).catch(() => {});

            showSyncNotification(`✓ انجام شد! نوبت بعدی برای ${formatJalaliFull(nextDue)} زمان‌بندی شد.`);
            return recurringUpdated;
          }
        }

        // Non-recurring or completed custom dates
        return {
          ...r,
          status: 'completed' as ReminderStatus,
          completedAt: Date.now(),
          acknowledged: true,
          lastActionAt: Date.now(),
        };
      }
      return r;
    });

    remindersRef.current = updated;
    setReminders(updated);
    try {
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(updated));
    } catch (err) {
      console.error('Failed to sync completed reminder to localStorage:', err);
    }
    syncGeofencesWithNativeAndroid(
      isGeofenceActiveRef.current,
      updated,
      savedLocationsRef.current,
      curSettings.language || 'fa'
    );

    // Trigger two-step review flow after task completion
    triggerReviewFlow({ delayMs: 700 }).catch(() => {});
  };

  const handleCompleteAllReminders = (ids: string[]) => {
    stopAlarmRinging();
    setActiveAlarmReminders([]);
    activeAlarmRemindersRef.current = [];
    ids.forEach((id) => {
      handleCompleteReminder(id);
    });
  };

  handleCompleteReminderRef.current = handleCompleteReminder;

  // Handler: Toggle complete from reminder card list checkbox
  const handleToggleComplete = (id: string) => {
    removeAlarmReminderFromBundle(id);

    const curList = remindersRef.current;
    const target = curList.find((r) => r.id === id);
    if (!target) return;

    const curSettings = settingsRef.current;
    const cleanId = id.replace(/^(loc_|rem_)/, '');
    resetGeofenceProximityState(id);

    let nextList: Reminder[];
    if (target.status !== 'completed') {
      triggeredAlarmsRef.current.add(id);
      recordNotificationAction(id);
      // Clear continuous out-of-app & Android Local Notification
      clearOutOfAppPersistentNotification(id);
      cancelReminderNotification(id).catch(() => {});
      dismissDeliveredNotifications(id).catch(() => {});
      acknowledgeGeofenceAlert(cleanId, true);
      setActiveGeofenceAlerts((prevList) => {
        const remaining = prevList.filter((item) => {
          const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
          return itemClean !== cleanId && item.targetId !== id;
        });
        if (remaining.length === 0) {
          stopSubmarineSonarLoop();
        }
        return remaining.length === prevList.length ? prevList : remaining;
      });

      const hasRemainingRepeats = target.recurrenceCount === undefined || target.recurrenceCount > 1;
      if (target.recurrence && target.recurrence !== 'none' && hasRemainingRepeats) {
        const nextDue = getNextRecurrenceTimestamp(target, Date.now());
        if (nextDue) {
          const recurringNext: Reminder = {
            ...target,
            dueTimestamp: nextDue,
            recurrenceCount: target.recurrenceCount && target.recurrenceCount > 1 ? target.recurrenceCount - 1 : undefined,
            status: 'pending',
            completedAt: undefined,
            postponeCount: 0,
            acknowledged: false,
            lastActionAt: Date.now(),
          };
          scheduleReminderNotification(recurringNext, curSettings).catch(() => {});
          showSyncNotification(`✓ انجام شد! نوبت بعدی برای ${formatJalaliFull(nextDue)} زمان‌بندی شد.`);
          nextList = curList.map((r) => (r.id === id ? recurringNext : r));
        } else {
          nextList = curList.map((r) =>
            r.id === id
              ? {
                  ...r,
                  status: 'completed' as const,
                  completedAt: Date.now(),
                  acknowledged: true,
                  lastActionAt: Date.now(),
                }
              : r
          );
          triggerReviewFlow({ delayMs: 700 }).catch(() => {});
        }
      } else {
        nextList = curList.map((r) =>
          r.id === id
            ? {
                ...r,
                status: 'completed' as const,
                completedAt: Date.now(),
                acknowledged: true,
                lastActionAt: Date.now(),
              }
            : r
        );
        triggerReviewFlow({ delayMs: 700 }).catch(() => {});
      }
    } else {
      // If user deliberately un-completes a completed reminder in the list
      triggeredAlarmsRef.current.delete(id);
      if (target.dueTimestamp > Date.now()) {
        scheduleReminderNotification({ ...target, status: 'pending', acknowledged: false }, curSettings).catch(() => {});
      }
      nextList = curList.map((r) =>
        r.id === id
          ? {
              ...r,
              status: 'pending' as const,
              completedAt: undefined,
              acknowledged: false,
            }
          : r
      );
    }

    remindersRef.current = nextList;
    setReminders(nextList);
    try {
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(nextList));
    } catch {}
    syncGeofencesWithNativeAndroid(
      isGeofenceActiveRef.current,
      nextList,
      savedLocationsRef.current,
      curSettings.language || 'fa'
    );
  };

  // Handler: Postpone reminder
  const handlePostpone = (id: string, minutes: number, explicitDueTimestamp?: number) => {
    removeAlarmReminderFromBundle(id);
    recordNotificationAction(id);
    clearOutOfAppPersistentNotification(id);
    cancelReminderNotification(id).catch(() => {});
    dismissDeliveredNotifications(id).catch(() => {});

    setReminders((prev) => {
      const updated = prev.map((r) => {
        if (r.id === id) {
          const newDue =
            typeof explicitDueTimestamp === 'number' && explicitDueTimestamp > 0
              ? explicitDueTimestamp
              : Math.max(Date.now(), r.dueTimestamp) + minutes * 60000;
          triggeredAlarmsRef.current.delete(id);
          const postponedRem: Reminder = {
            ...r,
            dueTimestamp: newDue,
            status: 'postponed' as ReminderStatus,
            postponedAt: Date.now(),
            postponeCount: (r.postponeCount || 0) + 1,
            autoRepeatCount: 0,
            acknowledged: false,
            lastActionAt: Date.now(),
          };
          // Reschedule notification for the new postponed time if it is still in the future
          if (newDue > Date.now()) {
            rescheduleReminderNotification(id, postponedRem, settings).catch(() => {});
          }
          return postponedRem;
        }
        return r;
      });

      try {
        localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(updated));
      } catch (err) {
        console.error('Failed to sync postponed reminder to localStorage:', err);
      }
      return updated;
    });
  };

  const handlePostponeAllReminders = (ids: string[], minutes: number) => {
    stopAlarmRinging();
    setActiveAlarmReminders([]);
    activeAlarmRemindersRef.current = [];
    ids.forEach((id) => {
      handlePostpone(id, minutes);
    });
  };

  handlePostponeRef.current = handlePostpone;

  // Handler: Stop / Dismiss alarm explicitly (called by Alarm Modal onDismiss, notification Stop action)
  const handleStopOrDismissReminder = (id: string) => {
    removeAlarmReminderFromBundle(id);
    triggeredAlarmsRef.current.add(id);
    recordNotificationAction(id);

    // Cancel continuous out-of-app & Android Local Notification immediately
    clearOutOfAppPersistentNotification(id);
    cancelReminderNotification(id).catch(() => {});
    dismissDeliveredNotifications(id).catch(() => {});

    setReminders((prev) => {
      const updated = prev.map((r) => {
        if (r.id === id) {
          return {
            ...r,
            acknowledged: true,
            notifiedAt: Date.now(),
            lastActionAt: Date.now(),
          };
        }
        return r;
      });

      try {
        localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(updated));
      } catch (err) {
        console.error('Failed to sync dismissed reminder to localStorage:', err);
      }
      return updated;
    });
  };

  handleStopOrDismissReminderRef.current = handleStopOrDismissReminder;

  // Handler: When 1-minute alarm finishes ringing without user reaction:
  // 1. Silence current 1-minute ring (do NOT close in-app full-screen alarm modal so it stays open until user reaction!)
  // 2. Keep the dropdown shade notification pinned at the top (do NOT dismiss delivered notification)
  // 3. Move the reminder's dueTimestamp to +15 minutes in the future (capped at 4 auto-repeats to avoid all-night loops).
  const handleNoReactionTimeout = (id: string, explicitNextDueTimestamp?: number) => {
    stopAlarmRinging();
    const MAX_AUTO_REPEATS = 4;

    setReminders((prev) => {
      const now = Date.now();
      const updated = prev.map((r) => {
        if (r.id === id) {
          const currentRepeats = r.autoRepeatCount || 0;
          if (currentRepeats >= MAX_AUTO_REPEATS && typeof explicitNextDueTimestamp !== 'number') {
            return r;
          }
          const nextDue =
            typeof explicitNextDueTimestamp === 'number' && explicitNextDueTimestamp > now
              ? explicitNextDueTimestamp
              : Math.max(now, r.dueTimestamp) + 15 * 60000;
          const nextRepeatCount = currentRepeats + 1;
          triggeredAlarmsRef.current.delete(id);
          const nextRem: Reminder = {
            ...r,
            dueTimestamp: nextDue,
            status: 'postponed' as ReminderStatus,
            postponedAt: now,
            autoRepeatCount: nextRepeatCount,
            acknowledged: false,
          };
          if (nextDue > now && nextRepeatCount <= MAX_AUTO_REPEATS) {
            scheduleReminderRepeatNotification(nextRem, settingsRef.current).catch(() => {});
          }
          return nextRem;
        }
        return r;
      });

      remindersRef.current = updated;
      try {
        localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(updated));
      } catch (err) {
        console.error('Failed to sync 1m unanswered reminder to localStorage:', err);
      }
      return updated;
    });
  };

  handleNoReactionTimeoutRef.current = handleNoReactionTimeout;

  // Handler: Delete reminder (soft delete into Recycle Bin)
  const handleDelete = (id: string) => {
    stopAlarmRinging();
    setActiveAlarmReminders((prevList) => prevList.filter((r) => r.id !== id));
    triggeredAlarmsRef.current.delete(id);

    // Clear any active geofence popup / sonar alert for this deleted reminder
    resetGeofenceProximityState(id);
    const cleanId = id.replace(/^(loc_|rem_)/, '');
    acknowledgeGeofenceAlert(cleanId, true);
    setActiveGeofenceAlerts((prevList) => {
      const remaining = prevList.filter((item) => {
        const itemClean = item.targetId.replace(/^(loc_|rem_)/, '');
        return itemClean !== cleanId && item.targetId !== id;
      });
      if (remaining.length === 0) {
        stopSubmarineSonarLoop();
      }
      return remaining.length === prevList.length ? prevList : remaining;
    });

    // Cancel continuous out-of-app & Android Local Notification immediately
    clearOutOfAppPersistentNotification(id);
    cancelReminderNotification(id).catch(() => {});

    const targetIndex = remindersRef.current.findIndex((r) => r.id === id);
    const targetReminder = remindersRef.current[targetIndex];

    if (targetReminder) {
      if (undoToast?.timer) {
        clearTimeout(undoToast.timer);
      }

      const timer = setTimeout(() => {
        setUndoToast(null);
      }, 5000);

      setUndoToast({
        reminder: targetReminder,
        index: targetIndex >= 0 ? targetIndex : 0,
        timer,
      });
    }

    // Soft delete: keep in storage with deletedAt timestamp for Recycle Bin
    const nextReminders = remindersRef.current.map((r) =>
      r.id === id ? { ...r, deletedAt: Date.now() } : r
    );
    remindersRef.current = nextReminders;
    setReminders(nextReminders);
    syncGeofencesWithNativeAndroid(
      isGeofenceActiveRef.current,
      nextReminders,
      savedLocationsRef.current,
      settings.language
    );
    showSyncNotification(settings.language === 'en' ? 'Reminder moved to recycle bin.' : 'یادآور به سطل بازیافت منتقل شد.');
  };

  const handleUndoDelete = () => {
    if (!undoToast) return;
    if (undoToast.timer) clearTimeout(undoToast.timer);

    const restored = undoToast.reminder;
    const curSettings = settingsRef.current;

    // Reschedule restored reminder if pending and in the future
    if (restored.status === 'pending' && restored.dueTimestamp > Date.now()) {
      scheduleReminderNotification(restored, curSettings).catch(() => {});
    }

    resetGeofenceProximityState(restored.id);
    const nextReminders = remindersRef.current.map((r) =>
      r.id === restored.id ? { ...r, deletedAt: undefined } : r
    );
    remindersRef.current = nextReminders;
    setReminders(nextReminders);
    syncGeofencesWithNativeAndroid(
      isGeofenceActiveRef.current,
      nextReminders,
      savedLocationsRef.current,
      curSettings.language || 'fa'
    );

    setUndoToast(null);
    showSyncNotification(curSettings.language === 'en' ? 'Reminder restored' : 'یادآور با موفقیت بازگردانده شد');
  };

  // Handler: Restore item from Recycle Bin
  const handleRestoreItem = (id: string, type: 'reminder' | 'location' | 'occasion' | 'idea') => {
    const curSettings = settingsRef.current;
    if (type === 'reminder') {
      resetGeofenceProximityState(id);
      const nextReminders = remindersRef.current.map((r) => {
        if (r.id === id) {
          const restored: Reminder = { ...r, deletedAt: undefined };
          if (restored.status === 'pending' && restored.dueTimestamp > Date.now()) {
            scheduleReminderNotification(restored, curSettings).catch(() => {});
          }
          return restored;
        }
        return r;
      });
      remindersRef.current = nextReminders;
      setReminders(nextReminders);
      syncGeofencesWithNativeAndroid(
        isGeofenceActiveRef.current,
        nextReminders,
        savedLocationsRef.current,
        curSettings.language || 'fa'
      );
      showSyncNotification(curSettings.language === 'en' ? 'Reminder restored' : 'یادآور با موفقیت بازیابی شد');
    } else if (type === 'location') {
      resetGeofenceProximityState(id);
      const nextLocations = savedLocationsRef.current.map((l) =>
        l.id === id ? { ...l, deletedAt: undefined } : l
      );
      savedLocationsRef.current = nextLocations;
      setSavedLocations(nextLocations);
      syncGeofencesWithNativeAndroid(
        isGeofenceActiveRef.current,
        remindersRef.current,
        nextLocations,
        curSettings.language || 'fa'
      );
      showSyncNotification(curSettings.language === 'en' ? 'Location restored' : 'مکان با موفقیت بازیابی شد');
    } else if (type === 'occasion') {
      const nextOccasions = occasionsRef.current.map((o) =>
        o.id === id ? { ...o, deletedAt: undefined } : o
      );
      occasionsRef.current = nextOccasions;
      setOccasions(nextOccasions);
      showSyncNotification(curSettings.language === 'en' ? 'Occasion restored' : 'مناسبت با موفقیت بازیابی شد');
    } else if (type === 'idea') {
      const nextIdeas = ideasRef.current.map((i) =>
        i.id === id ? { ...i, deletedAt: undefined } : i
      );
      ideasRef.current = nextIdeas;
      setIdeas(nextIdeas);
      showSyncNotification(curSettings.language === 'en' ? 'Idea restored' : 'ایده با موفقیت بازیابی شد');
    }
  };

  // Handler: Permanent delete item from Recycle Bin
  const handlePermanentDeleteItem = (id: string, type: 'reminder' | 'location' | 'occasion' | 'idea') => {
    const curIdeas = ideasRef.current;
    const curOccasions = occasionsRef.current;
    const curSettings = settingsRef.current;
    const nextReminders = type === 'reminder' ? remindersRef.current.filter((r) => r.id !== id) : remindersRef.current;
    const nextLocations = type === 'location' ? savedLocationsRef.current.filter((l) => l.id !== id) : savedLocationsRef.current;
    const nextOccasions = type === 'occasion' ? curOccasions.filter((o) => o.id !== id) : curOccasions;
    const nextIdeas =
      type === 'idea'
        ? curIdeas.filter((i) => i.id !== id)
        : type === 'reminder'
        ? curIdeas.map((i) =>
            i.linkedReminderId === id
              ? { ...i, linkedReminderId: undefined, reminderDueTimestamp: undefined }
              : i
          )
        : curIdeas;

    if (type === 'reminder') {
      cancelReminderNotification(id).catch(() => {});
      resetGeofenceProximityState(id);
      remindersRef.current = nextReminders;
      setReminders(nextReminders);
      if (nextIdeas.some((i, idx) => i !== curIdeas[idx])) {
        ideasRef.current = nextIdeas;
        setIdeas(nextIdeas);
      }
      syncGeofencesWithNativeAndroid(
        isGeofenceActiveRef.current,
        nextReminders,
        nextLocations,
        curSettings.language || 'fa'
      );
    } else if (type === 'location') {
      resetGeofenceProximityState(id);
      savedLocationsRef.current = nextLocations;
      setSavedLocations(nextLocations);
      syncGeofencesWithNativeAndroid(
        isGeofenceActiveRef.current,
        nextReminders,
        nextLocations,
        curSettings.language || 'fa'
      );
    } else if (type === 'occasion') {
      occasionsRef.current = nextOccasions;
      setOccasions(nextOccasions);
    } else if (type === 'idea') {
      ideasRef.current = nextIdeas;
      setIdeas(nextIdeas);
    }
    performAutoBackup(
      {
        reminders: nextReminders,
        ideas: nextIdeas,
        savedLocations: nextLocations,
        occasions: nextOccasions,
        settings: curSettings,
      },
      { forceReplace: true }
    ).catch(() => {});
    showSyncNotification(curSettings.language === 'en' ? 'Permanently deleted' : 'مورد به صورت دائمی حذف شد');
  };

  // Handler: Empty Recycle Bin
  const handleEmptyRecycleBin = () => {
    const curSettings = settingsRef.current;
    const deletedReminderIds = new Set<string>();
    remindersRef.current.forEach((r) => {
      if (r.deletedAt) {
        deletedReminderIds.add(r.id);
        cancelReminderNotification(r.id).catch(() => {});
        resetGeofenceProximityState(r.id);
      }
    });
    savedLocationsRef.current.forEach((l) => {
      if (l.deletedAt) {
        resetGeofenceProximityState(l.id);
      }
    });
    const nextReminders = remindersRef.current.filter((r) => !r.deletedAt);
    const nextIdeas = ideasRef.current
      .filter((i) => !i.deletedAt)
      .map((i) =>
        i.linkedReminderId && deletedReminderIds.has(i.linkedReminderId)
          ? { ...i, linkedReminderId: undefined, reminderDueTimestamp: undefined }
          : i
      );
    const nextLocations = savedLocationsRef.current.filter((l) => !l.deletedAt);
    const nextOccasions = occasionsRef.current.filter((o) => !o.deletedAt);

    remindersRef.current = nextReminders;
    ideasRef.current = nextIdeas;
    savedLocationsRef.current = nextLocations;
    occasionsRef.current = nextOccasions;
    setReminders(nextReminders);
    setIdeas(nextIdeas);
    setSavedLocations(nextLocations);
    setOccasions(nextOccasions);
    syncGeofencesWithNativeAndroid(
      isGeofenceActiveRef.current,
      nextReminders,
      nextLocations,
      curSettings.language || 'fa'
    );

    performAutoBackup(
      {
        reminders: nextReminders,
        ideas: nextIdeas,
        savedLocations: nextLocations,
        occasions: nextOccasions,
        settings: curSettings,
      },
      { forceReplace: true }
    ).catch(() => {});
    showSyncNotification(curSettings.language === 'en' ? 'Recycle bin emptied' : 'سطل بازیافت خالی شد');
  };

  // Handler: Install PWA
  const handleInstallClick = async () => {
    if (installPromptEvent) {
      try {
        installPromptEvent.prompt();
        const choiceResult = await installPromptEvent.userChoice;
        if (choiceResult.outcome === 'accepted') {
          setIsAppInstalled(true);
          setInstallPromptEvent(null);
        }
      } catch (err) {
        setIsInstallModalOpen(true);
      }
    } else {
      setIsInstallModalOpen(true);
    }
  };

  // Filtered lists across ALL user-entered collections (Reminders, Ideas, Saved Locations, Occasions) supporting Persian & English
  const filteredReminders = activeReminders.filter((r) => {
    if (categoryFilter === 'completed') {
      if (r.status !== 'completed') return false;
    } else if (categoryFilter !== 'all') {
      if (r.category !== categoryFilter) return false;
    }

    if (searchQuery.trim()) {
      return matchesReminderSearch(r, searchQuery);
    }

    return true;
  });

  const filteredGlobalIdeas = useMemo(
    () => (searchQuery.trim() ? activeIdeas.filter((i) => matchesIdeaSearch(i, searchQuery)) : activeIdeas),
    [activeIdeas, searchQuery]
  );

  const filteredGlobalLocations = useMemo(
    () => (searchQuery.trim() ? activeSavedLocations.filter((l) => matchesLocationSearch(l, searchQuery)) : activeSavedLocations),
    [activeSavedLocations, searchQuery]
  );

  const filteredGlobalOccasions = useMemo(
    () => (searchQuery.trim() ? activeOccasions.filter((o) => matchesOccasionSearch(o, searchQuery)) : activeOccasions),
    [activeOccasions, searchQuery]
  );

  const totalGlobalSearchMatches =
    filteredReminders.length +
    filteredGlobalIdeas.length +
    filteredGlobalLocations.length +
    filteredGlobalOccasions.length;

  // Automatically switch to the first tab with results if current tab has 0 matches during global search
  useEffect(() => {
    if (!searchQuery.trim() || totalGlobalSearchMatches === 0) return;
    if (activeMainTab === 'reminders' && filteredReminders.length > 0) return;
    if (activeMainTab === 'occasions' && filteredGlobalOccasions.length > 0) return;
    if (activeMainTab === 'locations' && filteredGlobalLocations.length > 0) return;
    if (activeMainTab === 'ideas' && filteredGlobalIdeas.length > 0) return;

    if (filteredReminders.length > 0) setActiveMainTab('reminders');
    else if (filteredGlobalOccasions.length > 0) setActiveMainTab('occasions');
    else if (filteredGlobalLocations.length > 0) setActiveMainTab('locations');
    else if (filteredGlobalIdeas.length > 0) setActiveMainTab('ideas');
  }, [
    searchQuery,
    totalGlobalSearchMatches,
    activeMainTab,
    filteredReminders.length,
    filteredGlobalOccasions.length,
    filteredGlobalLocations.length,
    filteredGlobalIdeas.length,
  ]);

  const todayJalali = getJalaliComponents(currentTime);
  const todayGregorian = getGregorianComponents(currentTime);

  // Dynamic Theme CSS container styling
  const getThemeClass = (theme: AppTheme) => {
    if (theme === 'system') {
      return systemPrefersDark
        ? 'bg-[#14171A] text-[#F1F5F9] selection:bg-teal-500 selection:text-white'
        : 'bg-[#F3F5F7] text-[#1E293B] selection:bg-teal-600 selection:text-white';
    }
    switch (theme) {
      case 'dark-gold':
        return 'bg-[#07070D] text-[#F3F4F8] selection:bg-indigo-500 selection:text-white';
      case 'dark-slate':
        return 'bg-[#0A1628] text-[#EFF6FF] selection:bg-sky-500 selection:text-slate-950';
      case 'light-clean':
        return 'bg-stone-50 text-stone-900 selection:bg-indigo-600 selection:text-white';
      case 'sketch-contrast':
        return 'bg-[#1D1322] text-[#FDF2F8] selection:bg-[#DB2777] selection:text-white';
      case 'jade_warm_light':
        return 'bg-[#F7F6F0] text-[#202A29] selection:bg-[#168779] selection:text-white';
      case 'midnight_blue_silver':
        return 'bg-[#101722] text-[#F0F3F7] selection:bg-[#9CBCE0] selection:text-[#101722]';
      case 'monoline_carbon':
        return 'bg-[#080A0F] text-[#F1F5F9] selection:bg-[#F1F5F9] selection:text-[#080A0F]';
      default:
        return 'bg-[#07070D] text-[#F3F4F8] selection:bg-indigo-500 selection:text-white';
    }
  };

  return (
    <>
      <div 
        data-theme={settings.theme}
        className={`min-h-screen flex flex-col transition-opacity duration-700 ease-out ${
          appVisible ? 'opacity-100' : 'opacity-0'
        } ${getThemeClass(settings.theme)}`}
      >
      {/* Toast Notification for Google Sync */}
      {syncToast && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-2xl bg-indigo-500 text-white font-bold text-xs shadow-2xl flex items-center gap-2 animate-bounce">
          <Check className="w-4 h-4" />
          <span>{syncToast}</span>
        </div>
      )}

      {/* 5-SECOND UNDO TOAST NOTIFICATION */}
      {undoToast && (
        <div 
          className="fixed bottom-22 sm:bottom-10 left-1/2 -translate-x-1/2 z-50 px-4 py-3 rounded-2xl bg-stone-900 border-2 border-indigo-500/80 text-white shadow-2xl shadow-black/95 flex items-center gap-3.5 animate-in fade-in slide-in-from-bottom-4 duration-200"
          dir={isEn ? 'ltr' : 'rtl'}
        >
          <div className="flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-red-400 shrink-0" />
            <span className="text-xs sm:text-sm font-bold truncate max-w-[170px] sm:max-w-xs">
              {isEn ? `Deleted "${undoToast.reminder.title}"` : `«${undoToast.reminder.title}» حذف شد`}
            </span>
          </div>

          <button
            type="button"
            onClick={handleUndoDelete}
            className="px-3.5 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-black text-xs flex items-center gap-1.5 transition-all shadow-md active:scale-95 cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5 stroke-[2.5]" />
            <span>{isEn ? 'Undo' : 'بازگردانی'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (undoToast.timer) clearTimeout(undoToast.timer);
              setUndoToast(null);
            }}
            className="p-1 rounded-lg text-stone-400 hover:text-white transition-colors cursor-pointer"
            title={isEn ? 'Dismiss' : 'بستن'}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Top Navigation Bar */}
      <header className={`sticky top-0 z-30 border-b transition-colors duration-200 ${
        settings.theme === 'monoline_carbon'
          ? 'bg-[#11161F]/95 border-[#1E293B] text-[#F1F5F9]'
          : settings.theme === 'jade_warm_light'
          ? 'bg-[#F7F6F0]/95 border-[#DDE1DA] text-[#202A29] shadow-xs'
          : settings.theme === 'sketch-contrast'
          ? 'bg-[#231629]/95 border-[#523360] text-[#FDF2F8] shadow-md'
          : settings.theme === 'midnight_blue_silver'
          ? 'bg-[#101722]/95 border-[#39475A] text-[#F0F3F7]'
          : settings.theme === 'dark-slate'
          ? 'bg-[#11223D]/95 border-[#1E3A5F] text-[#EFF6FF]'
          : settings.theme === 'dark-gold'
          ? 'bg-[#101222]/95 border-[#22253E] text-[#F3F4F8]'
          : settings.theme === 'system'
          ? (isDarkMode ? 'bg-[#1C2126]/95 border-[#2B333C] text-[#F1F5F9]' : 'bg-white/95 border-[#DCE3EA] text-[#1E293B] shadow-sm')
          : isDarkMode 
          ? 'bg-stone-900/95 border-stone-800/90 text-stone-100' 
          : 'bg-white/95 border-stone-200 text-stone-900 shadow-sm'
      }`}>
        <div className="w-full px-2.5 sm:px-4 md:px-6 h-16 sm:h-18 flex items-center justify-between gap-2">
          {/* Main App Logo & Title (کادر لوگو هم‌اندازه کادر جستجو و تنظیمات، ثابت در تمام صفحات با منوی مینیمال اطلاعات و لینک‌ها) */}
          <div className="flex items-center gap-2.5 flex-shrink-0 relative" ref={logoMenuRef}>
            <button
              id="header-logo-menu-btn"
              type="button"
              onClick={() => {
                setIsLogoMenuOpen((prev) => {
                  const next = !prev;
                  if (!next) setLogoMenuInfoSection(null);
                  return next;
                });
              }}
              className={`min-h-[48px] min-w-[48px] w-12 h-12 rounded-2xl border flex items-center justify-center flex-shrink-0 group cursor-pointer active:scale-95 transition-all duration-200 shadow-md overflow-hidden ${
                settings.theme === 'monoline_carbon'
                  ? isLogoMenuOpen
                    ? 'bg-[#11161F] border-[#F1F5F9] shadow-none'
                    : 'bg-[#080A0F] border-[#1E293B] hover:border-[#334155] shadow-none'
                  : isLogoMenuOpen
                  ? 'bg-stone-900 border-[#FF8C00] ring-1 ring-[#FF8C00]/50 shadow-[#FF8C00]/20'
                  : 'bg-stone-950 border-stone-700/90 hover:border-[#FF8C00]/80 shadow-[#FF8C00]/10'
              }`}
              title={isEn ? 'App Info & Support' : 'اطلاعات برنامه و پشتیبانی'}
              aria-label={isEn ? 'App Info & Support' : 'اطلاعات برنامه و پشتیبانی'}
            >
              {settings.theme === 'monoline_carbon' ? (
                <svg
                  viewBox="0 0 1024 1024"
                  className="w-8 h-8 transition-transform duration-200 group-hover:scale-105"
                  fill="none"
                  data-monoline-exempt="true"
                  aria-hidden="true"
                >
                  <path
                    fill="#FFB020"
                    fillRule="evenodd"
                    d="M 512 51.2
                       C 700.9 51.2, 854 204.3, 854 393.2
                       C 854 576.0, 692.0 788.0, 545.5 956.5
                       C 527.8 976.8, 496.2 976.8, 478.5 956.5
                       C 332.0 788.0, 170 576.0, 170 393.2
                       C 170 204.3, 323.1 51.2, 512 51.2 Z
                       M 512 135.2
                       C 369.5 135.2, 254 250.7, 254 393.2
                       C 254 538.0, 388.0 722.0, 512 863.0
                       C 636.0 722.0, 770 538.0, 770 393.2
                       C 770 250.7, 654.5 135.2, 512 135.2 Z"
                  />
                  <path
                    d="M 512 237 L 512 393.2 L 625 458.5"
                    fill="none"
                    stroke="#FFB020"
                    strokeWidth="72"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <img
                  src={appIcon}
                  alt="YAAD"
                  className="w-full h-full object-contain rounded-xl transition-transform duration-200 group-hover:scale-105"
                  draggable={false}
                />
              )}
            </button>

            {/* Minimal App Info, Privacy, About & Support Dropdown Menu */}
            {isLogoMenuOpen && (
              <div
                dir={isEn ? 'ltr' : 'rtl'}
                className={`absolute top-full mt-2 ${
                  isEn ? 'left-0' : 'right-0'
                } w-64 sm:w-72 max-w-[calc(100vw-1.5rem)] max-h-[70vh] overflow-y-auto overscroll-contain rounded-2xl bg-stone-900 border border-stone-800 p-3 shadow-2xl z-50 space-y-2 animate-in fade-in zoom-in-95 duration-150`}
              >
                {/* 1. App Version */}
                <div className="flex items-center justify-between px-2.5 py-2 rounded-xl bg-stone-950/80 border border-stone-800/80">
                  <div className="flex items-center gap-2">
                    {settings.theme === 'monoline_carbon' ? (
                      <svg viewBox="0 0 1024 1024" className="w-5 h-5 shrink-0" fill="none" aria-hidden="true">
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
                      <img src={appIcon} alt="YAAD" className="w-5 h-5 rounded-md object-cover" />
                    )}
                    <span className="text-xs font-bold text-stone-200">
                      {isEn ? 'App Version' : 'ورژن اپ'}
                    </span>
                  </div>
                  <span className="font-mono text-xs font-black text-indigo-400 bg-indigo-500/10 border border-indigo-500/25 px-2 py-0.5 rounded-lg" dir="ltr">
                    v{APP_VERSION}
                  </span>
                </div>

                {/* 1.5 YAAD Pro Status / Upgrade Entry */}
                <button
                  type="button"
                  onClick={() => {
                    setIsLogoMenuOpen(false);
                    openProPaywall();
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-black flex items-center justify-between transition-all cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <Crown className="w-4 h-4 text-amber-300 shrink-0" />
                    <span>
                      {!proEntitlement.entitlementReady
                        ? isEn
                          ? 'YAAD Pro (Checking...)'
                          : 'نسخه Pro (در حال بررسی...)'
                        : proEntitlement.hasPaidPro
                        ? isEn
                          ? 'YAAD Pro (Active)'
                          : 'نسخه حرفه‌ای یاد (فعال)'
                        : proEntitlement.trial.isTrialActive
                        ? isEn
                          ? `YAAD Pro (${proEntitlement.trial.remainingDays}d trial)`
                          : `نسخه Pro (${toPersianDigits(proEntitlement.trial.remainingDays)} روز هدیه)`
                        : isEn
                        ? 'Upgrade to YAAD Pro'
                        : 'ارتقا به نسخه حرفه‌ای (Pro)'}
                    </span>
                  </div>
                  <span className="text-[10px] font-bold">←</span>
                </button>

                {/* 2. Privacy Policy Link */}
                <button
                  type="button"
                  onClick={() => setLogoMenuInfoSection(logoMenuInfoSection === 'privacy' ? null : 'privacy')}
                  className={`w-full px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-between transition-all cursor-pointer ${
                    logoMenuInfoSection === 'privacy'
                      ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                      : 'bg-stone-950/60 hover:bg-stone-800/90 border-stone-800/80 text-stone-300 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400 drop-shadow-[0_0_6px_rgba(16,185,129,0.4)] shrink-0" />
                    <span>{isEn ? 'Privacy Policy' : 'حریم خصوصی'}</span>
                  </div>
                  <span className="text-[10px] text-stone-400">{logoMenuInfoSection === 'privacy' ? '▲' : '▼'}</span>
                </button>

                {logoMenuInfoSection === 'privacy' && (
                  <div className="p-2.5 rounded-xl bg-stone-950 border border-stone-800 text-[11px] text-stone-300 leading-relaxed space-y-2 animate-in fade-in">
                    <ul className="space-y-1">
                      {isEn ? (
                        <>
                          <li>• Data stays only on your device.</li>
                          <li>• No broad storage permissions are requested.</li>
                          <li>• Backups save to your chosen folder (optional).</li>
                        </>
                      ) : (
                        <>
                          <li>• داده‌ها فقط روی گوشی شما می‌مانند.</li>
                          <li>• هیچ مجوز گسترده‌ی حافظه گرفته نمی‌شود.</li>
                          <li>• پشتیبان‌گیری در پوشه‌ی دلخواه شما (اختیاری).</li>
                        </>
                      )}
                    </ul>
                    <a
                      href="/privacy.html"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-bold text-[11px] flex items-center justify-center gap-1.5 transition-all"
                    >
                      <span>{isEn ? 'Read Full Privacy Policy' : 'مطالعه کامل سیاست حریم خصوصی'}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  </div>
                )}

                {/* 3. About Link */}
                <button
                  type="button"
                  onClick={() => setLogoMenuInfoSection(logoMenuInfoSection === 'about' ? null : 'about')}
                  className={`w-full px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-between transition-all cursor-pointer ${
                    logoMenuInfoSection === 'about'
                      ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-300'
                      : 'bg-stone-950/60 hover:bg-stone-800/90 border-stone-800/80 text-stone-300 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Info className="w-4 h-4 text-indigo-400 shrink-0" />
                    <span>{isEn ? 'About YAAD' : 'درباره‌ی'}</span>
                  </div>
                  <span className="text-[10px] text-stone-400">{logoMenuInfoSection === 'about' ? '▲' : '▼'}</span>
                </button>

                {logoMenuInfoSection === 'about' && (
                  <div className="p-2.5 rounded-xl bg-stone-950 border border-stone-800 text-[11px] text-stone-300 leading-relaxed space-y-1.5 animate-in fade-in">
                    <p>
                      {isEn
                        ? `Smart assistant for spoken reminders, occasions, ideas, and location Geofence alerts • Version ${APP_VERSION}`
                        : `دستیار هوشمند یادآورهای گفتاری، مناسبت‌ها، ایده‌ها و حصار مکانی مکان‌محور (Geofence) • نسخه ${toPersianDigits(APP_VERSION)}`}
                    </p>
                    <p className="text-stone-400 font-bold">
                      {isEn ? 'Developer: Narvan Technology Team' : 'توسعه‌دهنده: تیم فناوری نارون'}
                    </p>
                    <a
                      href="https://narvanteam.ir"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-mono text-[10.5px]"
                      dir="ltr"
                    >
                      <span>narvanteam.ir</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}

                {/* 4. Support Email Link (mailto:info@narvanteam.ir) */}
                <a
                  href="mailto:info@narvanteam.ir?subject=YAAD%20App%20Support"
                  className="w-full px-3 py-2.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-indigo-300 hover:text-white text-xs font-bold flex items-center justify-between gap-2 transition-all cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Mail className="w-4 h-4 text-indigo-400 shrink-0" />
                    <div className="flex flex-col min-w-0">
                      <span>{isEn ? 'Support (Narvan Technology Team)' : 'پشتیبانی (تیم فناوری نارون)'}</span>
                      <span className="text-[10px] font-mono text-stone-400 truncate" dir="ltr">
                        info@narvanteam.ir
                      </span>
                    </div>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                </a>
              </div>
            )}

            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className={`font-black text-sm sm:text-base tracking-tight ${
                  settings.theme === 'monoline_carbon' ? 'text-[#F1F5F9]' : 'text-indigo-400'
                }`}>
                  {isEn ? 'YAAD' : 'یاد'}
                </span>
              </div>
              <span className="text-[10px] sm:text-xs text-stone-400 font-medium">
                {isEn
                  ? `${todayGregorian.weekday}, ${todayGregorian.monthName} ${todayGregorian.day}, ${todayGregorian.year}`
                  : toPersianDigits(`${todayJalali.weekday} ${todayJalali.day} ${todayJalali.monthName} ${todayJalali.year}`)}
              </span>
            </div>
          </div>

          {/* Desktop/Tablet Navigation Tabs (Minimal text-color highlight per theme, no border or background box) */}
          <div className="hidden md:flex items-center px-2 py-1 text-xs gap-3">
            <button
              type="button"
              onClick={() => {
                setActiveMainTab('reminders');
                triggerScrollToNow();
              }}
              className={`main-nav-tab px-2.5 py-1.5 font-bold transition-colors duration-200 whitespace-nowrap cursor-pointer ${
                activeMainTab === 'reminders'
                  ? 'main-nav-tab-active font-black'
                  : 'main-nav-tab-inactive'
              }`}
            >
              <span>{t.tabReminders}</span>
              <span className="opacity-90 text-xs font-mono mr-1 ml-1">
                ({settings.language === 'en' ? activeReminders.length : toPersianDigits(activeReminders.length)})
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveMainTab('occasions')}
              className={`main-nav-tab flex items-center gap-1 px-2.5 py-1.5 font-bold transition-colors duration-200 whitespace-nowrap cursor-pointer ${
                activeMainTab === 'occasions'
                  ? 'main-nav-tab-active font-black'
                  : 'main-nav-tab-inactive'
              }`}
            >
              <Cake className="w-3.5 h-3.5 shrink-0" />
              <span>{t.tabOccasions}</span>
              <span className="opacity-90 text-xs font-mono mr-1 ml-1">
                ({settings.language === 'en' ? activeOccasions.length : toPersianDigits(activeOccasions.length)})
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveMainTab('locations')}
              className={`main-nav-tab flex items-center gap-1 px-2.5 py-1.5 font-bold transition-colors duration-200 whitespace-nowrap cursor-pointer ${
                activeMainTab === 'locations'
                  ? 'main-nav-tab-active font-black'
                  : 'main-nav-tab-inactive'
              }`}
            >
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              <span>{t.tabLocations}</span>
              <span className="opacity-90 text-xs font-mono mr-1 ml-1">
                ({settings.language === 'en' ? activeSavedLocations.length : toPersianDigits(activeSavedLocations.length)})
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveMainTab('ideas')}
              className={`main-nav-tab flex items-center gap-1 px-2.5 py-1.5 font-bold transition-colors duration-200 whitespace-nowrap cursor-pointer ${
                activeMainTab === 'ideas'
                  ? 'main-nav-tab-active font-black'
                  : 'main-nav-tab-inactive'
              }`}
            >
              <Lightbulb className="w-3.5 h-3.5 shrink-0" />
              <span>{t.tabIdeas}</span>
              <span className="opacity-90 text-xs font-mono mr-1 ml-1">
                ({settings.language === 'en' ? activeIdeas.length : toPersianDigits(activeIdeas.length)})
              </span>
            </button>
          </div>

          {/* Header Action Buttons - Prominent Settings & Action */}
          <div className="flex items-center gap-2 flex-shrink-0">

            {/* Install App Button (Desktop / Supported Mobile) */}
            {!isAppInstalled && (
              <button
                type="button"
                onClick={handleInstallClick}
                className="hidden sm:flex min-h-[48px] items-center gap-1.5 px-3 py-2 rounded-2xl bg-indigo-500 hover:bg-indigo-400 text-white font-black text-xs sm:text-sm transition-all duration-200 active:scale-95 cursor-pointer shadow-md shadow-indigo-500/20 whitespace-nowrap"
                title={t.installApp}
              >
                <Download className="w-4 h-4 stroke-[2.5]" />
                <span>{t.installApp}</span>
              </button>
            )}

            {/* Search Button in Header - minimal magnifying glass beside Settings Button */}
            <button
              id="header-toggle-search-btn"
              type="button"
              onClick={() => {
                setIsSearchOpen((prev) => {
                  const next = !prev;
                  if (!next) {
                    setSearchQuery('');
                  } else {
                    setTimeout(() => searchInputRef.current?.focus(), 80);
                  }
                  return next;
                });
              }}
              className={`min-h-[48px] min-w-[48px] p-2.5 rounded-2xl border flex items-center justify-center cursor-pointer shadow-md active:scale-95 transition-all duration-200 ${
                isSearchOpen || searchQuery.trim()
                  ? 'bg-indigo-500/20 border-indigo-500 text-indigo-300 shadow-sm shadow-indigo-500/20'
                  : 'bg-stone-800/95 hover:bg-stone-700 text-stone-100 hover:text-white border-stone-700/90'
              }`}
              title={isEn ? 'Search Reminders' : 'جستجوی یادآورها'}
              aria-label={isEn ? 'Search' : 'جستجو'}
            >
              <Search className={`w-5 h-5 shrink-0 ${isSearchOpen || searchQuery.trim() ? 'text-indigo-400' : 'text-stone-300'}`} />
            </button>

            {/* Settings Button in Header - PROMINENT, ACCESSIBLE, MIN 48px TOUCH TARGET (فقط آیکون) */}
            <button
              id="header-open-settings-btn"
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className="min-h-[48px] min-w-[48px] p-2.5 rounded-2xl bg-stone-800/95 hover:bg-stone-700 text-stone-100 hover:text-white border border-stone-700/90 flex items-center justify-center cursor-pointer shadow-md active:scale-95 transition-all duration-200"
              title={t.settings}
              aria-label={t.settings}
            >
              <SettingsIcon className="w-5 h-5 text-indigo-400 shrink-0" />
            </button>

            {/* Desktop Primary Action Button */}
            {activeMainTab === 'reminders' ? (
              <button
                id="header-create-reminder-btn"
                type="button"
                onClick={() => {
                  setEditingReminder(null);
                  setIsFormOpen(true);
                }}
                className="btn-brand-submit hidden lg:flex min-h-[48px] items-center gap-2 px-4 py-2 rounded-2xl bg-[#FF8C00] hover:bg-[#FF9E1F] text-white text-xs sm:text-sm font-black shadow-lg shadow-[#FF8C00]/25 transition-all duration-200 active:scale-95 cursor-pointer"
              >
                <Plus className="w-4 h-4 text-white stroke-[3]" />
                <span>{t.newReminder}</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Expandable Search Input Bar (جستجوی جامع دو زبانه در همه اطلاعات وارد شده توسط کاربر) */}
        {isSearchOpen && (
          <div className="w-full px-3 sm:px-6 py-2.5 bg-stone-900 border-t border-stone-800/90 animate-in slide-in-from-top-2 duration-150">
            <div className="max-w-2xl mx-auto space-y-2" dir={isEn ? 'ltr' : 'rtl'}>
              <div className="relative flex items-center">
                <Search className={`absolute ${isEn ? 'left-3.5' : 'right-3.5'} w-4 h-4 text-stone-400 pointer-events-none`} />
                <input
                  ref={searchInputRef}
                  type="text"
                  dir="auto"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                  }}
                  placeholder={
                    isEn
                      ? 'Search all reminders, ideas, notes, places & occasions (EN / FA)...'
                      : 'جستجو در همه اطلاعات: یادآورها، ایده‌ها، مکان‌ها، مناسبت‌ها، متن و تاریخ (فارسی و انگلیسی)...'
                  }
                  className={`w-full bg-stone-950 border border-stone-700 focus:border-indigo-500 rounded-2xl ${
                    isEn ? 'pl-10 pr-10' : 'pr-10 pl-10'
                  } py-2.5 text-xs sm:text-sm text-white placeholder-stone-500 focus:outline-none transition-all shadow-inner`}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className={`absolute ${isEn ? 'right-3' : 'left-3'} p-1 rounded-lg text-stone-400 hover:text-white hover:bg-stone-800 transition-colors cursor-pointer`}
                    title={isEn ? 'Clear' : 'پاک کردن'}
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Unified Search Feedback across all 4 user collections */}
              {searchQuery.trim() && (
                totalGlobalSearchMatches === 0 ? (
                  <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-between gap-2 text-xs text-rose-300 animate-in fade-in duration-150">
                    <div className="flex items-center gap-2 font-bold">
                      <Search className="w-4 h-4 text-rose-400 shrink-0" />
                      <span>
                        {isEn
                          ? `No results found — "${searchQuery}" does not exist in Reminders, Ideas, Places, or Occasions`
                          : `موردی یافت نشد — «${searchQuery}» در یادآورها، ایده‌ها، مکان‌ها و مناسبت‌ها وجود ندارد`}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="px-3 py-2 rounded-xl bg-stone-950/90 border border-stone-800 space-y-1.5 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between text-[11px] text-indigo-300 font-bold">
                      <span>
                        {isEn
                          ? `${totalGlobalSearchMatches} match(es) found across your data`
                          : `${toPersianDigits(totalGlobalSearchMatches)} مورد در اطلاعات شما یافت شد`}
                      </span>
                      <span className="text-stone-400 text-[10px]">
                        {isEn ? 'Tap any item to view or edit' : 'برای مشاهده یا ویرایش روی مورد کلیک کنید'}
                      </span>
                    </div>
                    <div className="max-h-52 overflow-y-auto space-y-1 pr-0.5">
                      {/* 1. Matching Reminders */}
                      {filteredReminders.map((rem) => (
                        <button
                          key={`search-rem-${rem.id}`}
                          type="button"
                          onClick={() => {
                            setActiveMainTab('reminders');
                            setEditingReminder(rem);
                            setIsFormOpen(true);
                          }}
                          className="w-full text-start p-2 rounded-lg bg-stone-900 hover:bg-stone-800 border border-stone-800/80 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="px-1.5 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 text-[9px] font-bold shrink-0">
                                {isEn ? 'Reminder' : 'یادآور'}
                              </span>
                              <p className="text-xs font-bold text-white truncate">{rem.title}</p>
                            </div>
                            {rem.description && (
                              <p className="text-[10px] text-stone-400 truncate mt-0.5">{rem.description}</p>
                            )}
                          </div>
                          <span className="text-[10px] font-mono text-indigo-300 shrink-0">
                            {formatJalaliFull(rem.dueTimestamp, isEn ? 'en' : 'fa')}
                          </span>
                        </button>
                      ))}

                      {/* 2. Matching Occasions */}
                      {filteredGlobalOccasions.map((occ) => (
                        <button
                          key={`search-occ-${occ.id}`}
                          type="button"
                          onClick={() => {
                            setActiveMainTab('occasions');
                            setEditingOccasion(occ);
                            setIsOccasionModalOpen(true);
                          }}
                          className="w-full text-start p-2 rounded-lg bg-stone-900 hover:bg-stone-800 border border-stone-800/80 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="px-1.5 py-0.5 rounded-md bg-pink-500/15 text-pink-300 text-[9px] font-bold shrink-0">
                                {isEn ? 'Occasion' : 'مناسبت'}
                              </span>
                              <p className="text-xs font-bold text-white truncate">{occ.title}</p>
                            </div>
                            {(occ.personName || occ.customNote) && (
                              <p className="text-[10px] text-stone-400 truncate mt-0.5">
                                {[occ.personName, occ.customNote].filter(Boolean).join(' • ')}
                              </p>
                            )}
                          </div>
                          <span className="text-[10px] font-mono text-indigo-300 shrink-0">
                            {isEn ? `${occ.solarMonth}/${occ.solarDay}` : toPersianDigits(`${occ.solarMonth}/${occ.solarDay}`)}
                          </span>
                        </button>
                      ))}

                      {/* 3. Matching Saved Locations */}
                      {filteredGlobalLocations.map((loc) => (
                        <button
                          key={`search-loc-${loc.id}`}
                          type="button"
                          onClick={() => {
                            setActiveMainTab('locations');
                            setEditingLocation(loc);
                            setIsLocationModalOpen(true);
                          }}
                          className="w-full text-start p-2 rounded-lg bg-stone-900 hover:bg-stone-800 border border-stone-800/80 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 text-[9px] font-bold shrink-0">
                                {isEn ? 'Place' : 'مکان'}
                              </span>
                              <p className="text-xs font-bold text-white truncate">{formatSavedLocationTitle(loc.title, settings.language)}</p>
                            </div>
                            {(loc.address || loc.description) && (
                              <p className="text-[10px] text-stone-400 truncate mt-0.5">
                                {loc.address || loc.description}
                              </p>
                            )}
                          </div>
                          <span className="text-[10px] font-mono text-indigo-300 shrink-0">
                            {formatJalaliFull(loc.createdAt, isEn ? 'en' : 'fa')}
                          </span>
                        </button>
                      ))}

                      {/* 4. Matching Ideas & Notes */}
                      {filteredGlobalIdeas.map((idea) => (
                        <button
                          key={`search-idea-${idea.id}`}
                          type="button"
                          onClick={() => {
                            setActiveMainTab('ideas');
                            if (proEntitlement.hasProAccess) {
                              setEditingIdea(idea);
                              setIsIdeaModalOpen(true);
                            }
                          }}
                          className="w-full text-start p-2 rounded-lg bg-stone-900 hover:bg-stone-800 border border-stone-800/80 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 text-[9px] font-bold shrink-0">
                                {isEn ? 'Idea' : 'ایده'}
                              </span>
                              <p className="text-xs font-bold text-white truncate">{idea.title}</p>
                            </div>
                            {idea.content && (
                              <p className="text-[10px] text-stone-400 truncate mt-0.5">{idea.content}</p>
                            )}
                          </div>
                          <span className="text-[10px] font-mono text-indigo-300 shrink-0">
                            {formatJalaliFull(idea.createdAt, isEn ? 'en' : 'fa')}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )
              )}
            </div>
          </div>
        )}
      </header>

      {/* Main Container - Maximum Width coverage across screen with ample padding for bottom nav and FAB */}
      <main className="flex-1 w-full px-3 sm:px-6 py-4 sm:py-6 space-y-6 pb-36 sm:pb-44">

        {/* Soft 40-Day Trial Countdown / Expiry Banner */}
        {!proEntitlement.hasPaidPro &&
          proEntitlement.trial.shouldShowSoftBanner &&
          !trialBannerDismissedInSession && (
            <div
              dir={isEn ? 'ltr' : 'rtl'}
              className="p-3.5 rounded-2xl bg-gradient-to-r from-amber-950/55 via-stone-900/95 to-indigo-950/55 border border-amber-500/40 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="p-2 rounded-xl bg-amber-500/20 border border-amber-400/40 text-amber-300 shrink-0">
                  <Crown className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-black text-white">
                    {proEntitlement.trial.isTrialActive
                      ? isEn
                        ? `${proEntitlement.trial.remainingDays} day(s) left in your 40-day YAAD Pro trial`
                        : `${toPersianDigits(proEntitlement.trial.remainingDays)} روز تا پایان دوره ۴۰ روزه رایگان امکانات Pro`
                      : isEn
                      ? 'Your 40-day YAAD Pro trial has ended'
                      : 'دوره ۴۰ روزه رایگان یاد به پایان رسید'}
                  </p>
                  <p className="text-[11px] text-stone-300 leading-relaxed mt-0.5">
                    {proEntitlement.trial.isTrialActive
                      ? isEn
                        ? 'Occasions, locations/geofences & idea creation are unlocked for 40 days. Reminders & full-screen alarms stay free forever.'
                        : 'ثبت مناسبت، مکان و حصار مکانی و ثبت ایده در دوره ۴۰ روزه باز است. یادآور و اعلان تمام‌صفحه همیشه رایگان می‌مانند.'
                      : isEn
                      ? 'Creating occasions, locations/geofences & ideas is now restricted (your saved data stays viewable). Reminders & full-screen alarms stay free forever — upgrade to 1-Year (99k) or Lifetime (299k).'
                      : 'ثبت مناسبت، مکان/حصار مکانی و ایده محدود شده است (اطلاعات قبلی شما حفظ و قابل مشاهده هستند). یادآور و اعلان تمام‌صفحه همیشه رایگان می‌مانند؛ ارتقا با پرو یک‌ساله (۹۹ هزار تومان) یا مادام‌العمر (۲۹۹ هزار تومان).'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                <button
                  type="button"
                  onClick={() => openProPaywall()}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-stone-950 text-xs font-black shadow-sm active:scale-95 transition-all cursor-pointer"
                >
                  {isEn ? '1Y (99k) / Lifetime (299k)' : 'ارتقا (۹۹ / ۲۹۹ هزار تومان)'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    dismissTrialBanner();
                    setTrialBannerDismissedInSession(true);
                  }}
                  className="px-3 py-2 rounded-xl bg-stone-800/90 hover:bg-stone-700 text-stone-300 text-xs font-bold transition-colors cursor-pointer"
                >
                  {isEn ? 'Later' : 'بعداً'}
                </button>
              </div>
            </div>
          )}

        {/* Gentle 30-day Manual Backup Prompt */}
        {showPeriodicBackupBanner && (
          <div
            dir={isEn ? 'ltr' : 'rtl'}
            className="p-3.5 rounded-2xl bg-emerald-950/50 border border-emerald-500/40 shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="p-2 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 shrink-0">
                <Download className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-black text-white">
                  {isEn ? 'Back up your YAAD data' : 'از اطلاعاتت بک‌آپ بگیر'}
                </p>
                <p className="text-[11px] text-stone-300 leading-relaxed mt-0.5">
                  {isEn
                    ? 'Save an external JSON backup file so your reminders and ideas remain safe even if you uninstall or switch phones.'
                    : 'برای حفظ یادآورها و ایده‌هایت هنگام حذف برنامه یا تعویض گوشی، هر ۳۰ روز یک فایل پشتیبان ذخیره کن.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
              <button
                type="button"
                onClick={async () => {
                  const res = await exportBackupToFile(
                    { reminders, ideas, savedLocations, occasions, settings },
                    settings.language
                  );
                  if (res.ok) {
                    setShowPeriodicBackupBanner(false);
                    showSyncNotification(
                      isEn ? 'Backup exported successfully.' : 'فایل پشتیبان با موفقیت آماده و ذخیره شد.'
                    );
                  } else {
                    showSyncNotification(
                      res.error || (isEn ? 'Backup export failed.' : 'خروجی گرفتن از پشتیبان انجام نشد.')
                    );
                  }
                }}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black shadow-sm active:scale-95 transition-all cursor-pointer flex items-center gap-1.5"
              >
                <span>{isEn ? 'Export Backup' : 'خروجی گرفتن'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  snoozePeriodicBackupPrompt();
                  setShowPeriodicBackupBanner(false);
                }}
                className="px-3 py-2 rounded-xl bg-stone-800/90 hover:bg-stone-700 text-stone-300 text-xs font-bold transition-colors cursor-pointer"
              >
                {isEn ? 'Later' : 'بعداً'}
              </button>
            </div>
          </div>
        )}
        
        {/* VIEW 1: REMINDERS TAB - SINGLE VERTICAL TIMELINE */}
        {activeMainTab === 'reminders' && (
          <div className="yaad-page-enter">
            <VerticalTimelineView
              reminders={reminders}
              categoryFilter={categoryFilter === 'completed' ? 'all' : categoryFilter}
              onSetCategoryFilter={(filter) => setCategoryFilter(filter)}
              onToggleComplete={handleToggleComplete}
              onPostpone={handlePostpone}
              onEdit={(rem) => {
                setEditingReminder(rem);
                setIsFormOpen(true);
              }}
              onDelete={handleDelete}
              onCreateNew={() => {
                setEditingReminder(null);
                setIsFormOpen(true);
              }}
              language={settings.language}
              searchQuery={searchQuery}
              onClearSearch={() => setSearchQuery('')}
              scrollToNowTrigger={scrollToNowTrigger}
            />
          </div>
        )}

        {/* VIEW 2: IDEAS & THOUGHTS SECTION */}
        {activeMainTab === 'ideas' && (
          <section className="space-y-4 yaad-page-enter">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-3 border-b border-stone-800">
              <h3 className="font-bold text-base sm:text-lg text-white flex items-center gap-2">
                <Lightbulb className="w-5 h-5 text-indigo-400" />
                <span>{isEn ? 'Organize Ideas & Notes' : 'ثبت و سازماندهی ایده و افکار'}</span>
              </h3>

              <button
                type="button"
                onClick={() => {
                  if (!proEntitlement.hasProAccess) {
                    openProPaywall('ideas');
                    return;
                  }
                  setEditingIdea(null);
                  setOpenIdeaReminderMenuByDefault(false);
                  setIsIdeaModalOpen(true);
                }}
                className="btn-brand-submit flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#FF8C00] hover:bg-[#FF9E1F] !text-white font-bold text-xs shadow-md shadow-[#FF8C00]/25 transition-all self-stretch sm:self-auto justify-center active:scale-95 cursor-pointer"
              >
                <Plus className="w-4 h-4 text-white stroke-[3]" />
                <span className="text-white font-black">
                  {isEn ? 'Capture New Idea' : 'ثبت فکر یا ایده جدید'}
                </span>
                <ProBadge locked={!proEntitlement.hasProAccess} />
              </button>
            </div>

            {filteredGlobalIdeas.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {filteredGlobalIdeas.map((idea) => (
                  <IdeaCard
                    key={idea.id}
                    idea={idea}
                    onDelete={handleDeleteIdea}
                    onEdit={(item) => {
                      if (!proEntitlement.hasProAccess) {
                        openProPaywall('ideas');
                        return;
                      }
                      setEditingIdea(item);
                      setOpenIdeaReminderMenuByDefault(false);
                      setIsIdeaModalOpen(true);
                    }}
                    onSetReminder={(item) => {
                      if (!proEntitlement.hasProAccess) {
                        openProPaywall('ideas');
                        return;
                      }
                      setEditingIdea(item);
                      setOpenIdeaReminderMenuByDefault(true);
                      setIsIdeaModalOpen(true);
                    }}
                    onViewImage={(url) => setViewingImageUrl(url)}
                    language={settings.language}
                    hasProAccess={proEntitlement.hasProAccess}
                  />
                ))}
              </div>
            ) : (
              <div className="py-12 px-4 text-center rounded-3xl border border-dashed border-stone-800/80 bg-stone-900/30 space-y-3.5 transition-all duration-200">
                <div className="w-14 h-14 rounded-2xl bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 flex items-center justify-center mx-auto shadow-inner">
                  <Lightbulb className="w-7 h-7" />
                </div>
                <div className="space-y-1">
                  <h4 className="font-bold text-base text-white">
                    {searchQuery.trim()
                      ? (isEn ? 'No matching ideas found' : 'ایده‌ای با این عبارت یافت نشد')
                      : (isEn ? 'No ideas recorded yet!' : 'هنوز ایده‌ای ثبت نکرده‌اید!')}
                  </h4>
                  <p className="text-xs text-stone-400 max-w-sm mx-auto leading-relaxed">
                    {isEn 
                      ? 'Capture your thoughts quickly with text, voice memos, videos, or sketch canvas.' 
                      : 'هر فکری که به ذهنتان رسید، سریع با یادداشت متنی، ویس صوتی، ویدیو یا نقاشی ذخیره کنید.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!proEntitlement.hasProAccess) {
                      openProPaywall('ideas');
                      return;
                    }
                    setEditingIdea(null);
                    setOpenIdeaReminderMenuByDefault(false);
                    setIsIdeaModalOpen(true);
                  }}
                  className="btn-brand-submit min-h-[48px] inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-[#FF8C00] hover:bg-[#FF9E1F] text-white font-black text-xs sm:text-sm transition-all duration-200 shadow-lg shadow-[#FF8C00]/25 active:scale-95 cursor-pointer mx-auto"
                >
                  <Plus className="w-4 h-4 text-white stroke-[3]" />
                  <span>{isEn ? 'Create New Idea' : 'ثبت اولین ایده'}</span>
                  <ProBadge locked={!proEntitlement.hasProAccess} />
                </button>
              </div>
            )}
          </section>
        )}

        {/* VIEW 3: LOCATIONS TAB (ثبت لوکیشن با تکیه بر GPS و گوگل مپ) */}
        {activeMainTab === 'locations' && (() => {
          const activeGeofencesCount = activeSavedLocations.filter((l) => l.geofence && l.geofence.enabled).length;
          const effectiveLocationQuery = locationSearchQuery.trim() || searchQuery.trim();
          const displayedLocations = activeSavedLocations.filter((loc) => {
            if (locationFilter === 'checkpoints' && (!loc.geofence || !loc.geofence.enabled)) {
              return false;
            }
            if (!effectiveLocationQuery) return true;
            return matchesLocationSearch(loc, effectiveLocationQuery);
          });

          return (
            <section className="space-y-4 yaad-page-enter">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-stone-800/80">
                <div className="flex items-center justify-between sm:justify-start gap-2.5 flex-wrap">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-400 flex items-center justify-center flex-shrink-0">
                      <MapPin className="w-4 h-4" />
                    </div>
                    <h3 className="font-bold text-base sm:text-lg text-white flex items-center gap-2 flex-wrap">
                      <span>{isEn ? 'Saved Places with GPS' : 'مکان‌های ثبت‌شده با GPS'}</span>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-stone-800 text-stone-300 border border-stone-700 font-mono">
                        {formatNumber(activeSavedLocations.length)}
                      </span>
                    </h3>
                  </div>

                  {/* Sliding Geofence Toggle Switch in Header next to Title (دکمه کشویی بزرگ‌تر فعال‌سازی حصار مکانی کنار عنوان) */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isGeofenceActive}
                    onClick={() => handleToggleGeofenceService()}
                    className={`min-h-[44px] flex items-center gap-2.5 px-3.5 py-2 rounded-2xl border-2 cursor-pointer group focus:outline-none transition-all shadow-sm ${
                      isGeofenceActive
                        ? 'bg-emerald-950/60 border-emerald-500/60 hover:border-emerald-400 shadow-emerald-500/15'
                        : 'bg-stone-900/95 border-stone-700 hover:border-emerald-500/50'
                    }`}
                    title={
                      isGeofenceActive
                        ? (isEn ? 'Disable Geofence Radar' : 'غیرفعال کردن رادار حصار مکانی')
                        : (isEn ? 'Activate Geofence Radar' : 'فعال‌سازی رادار حصار مکانی')
                    }
                  >
                    <Radio className={`w-4.5 h-4.5 shrink-0 ${isGeofenceActive ? 'text-emerald-400 animate-pulse' : 'text-stone-400 group-hover:text-emerald-300'}`} />
                    <span className={`text-xs sm:text-sm font-black transition-colors whitespace-nowrap ${
                      isGeofenceActive ? 'text-emerald-300' : 'text-stone-200 group-hover:text-white'
                    }`}>
                      {isEn ? 'Activate Geofence' : 'فعال‌سازی حصار مکانی'}
                    </span>
                    <ProBadge locked={!proEntitlement.hasProAccess} />
                    <div
                      dir="ltr"
                      className={`w-14 h-8 rounded-full border-2 p-1 flex items-center transition-all duration-200 shadow-inner shrink-0 ${
                        isGeofenceActive
                          ? 'bg-emerald-500 border-emerald-200 justify-end shadow-[0_0_12px_rgba(16,185,129,0.5)]'
                          : 'bg-stone-700 border-stone-400 justify-start group-hover:border-white'
                      }`}
                    >
                      <span
                        style={{ backgroundColor: '#FFFFFF' }}
                        className="w-5.5 h-5.5 rounded-full !bg-white shadow-md transition-all duration-200"
                      />
                    </div>
                  </button>
                </div>

                <div className="flex items-center gap-2 self-stretch sm:self-auto">
                  <button
                    type="button"
                    onClick={() => {
                      if (!proEntitlement.hasProAccess) {
                        openProPaywall('locations');
                        return;
                      }
                      setEditingLocation(null);
                      setIsLocationModalOpen(true);
                    }}
                    className="btn-brand-submit flex-1 sm:flex-initial flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#FF8C00] hover:bg-[#FF9E1F] text-white font-black text-xs shadow-md shadow-[#FF8C00]/25 transition-all justify-center cursor-pointer active:scale-95"
                  >
                    <Plus className="w-4 h-4 text-white stroke-[3]" />
                    <span className="text-white font-black">
                      {isEn ? 'Save New Location' : 'ثبت مکان جدید'}
                    </span>
                    <ProBadge locked={!proEntitlement.hasProAccess} />
                  </button>
                </div>
              </div>

              {/* Sub-Filters: All Places vs Active Geofences */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setLocationFilter('all')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap active:scale-95 ${
                    locationFilter === 'all'
                      ? 'bg-indigo-500 text-white font-black shadow-sm'
                      : 'bg-stone-900 border border-stone-800 text-stone-300 hover:text-white'
                  }`}
                >
                  <span>{isEn ? 'All Places' : 'همه مکان‌ها'}</span>
                  <span className="ms-1 opacity-80 font-mono">({formatNumber(activeSavedLocations.length)})</span>
                </button>

                <button
                  type="button"
                  onClick={() => setLocationFilter('checkpoints')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap active:scale-95 flex items-center gap-1.5 ${
                    locationFilter === 'checkpoints'
                      ? 'bg-indigo-500 text-white font-black shadow-sm'
                      : 'bg-stone-900 border border-stone-800 text-stone-300 hover:text-white'
                  }`}
                >
                  <Radio className={`w-3.5 h-3.5 text-stone-400 ${isGeofenceActive && activeGeofencesCount > 0 ? 'animate-pulse' : ''}`} />
                  <span>{isEn ? 'Active Geofences' : 'دارای حصار مکانی فعال'}</span>
                  <span className="ms-0.5 opacity-80 font-mono">({formatNumber(activeGeofencesCount)})</span>
                </button>
              </div>

              {/* Location Search Bar */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
                <div
                  dir={isEn ? 'ltr' : 'rtl'}
                  className="flex-1 flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-stone-900 border border-stone-800 focus-within:border-indigo-500 transition-colors"
                >
                  <Search className="w-4 h-4 text-indigo-400 shrink-0 stroke-[2.5]" />
                  <input
                    type="text"
                    dir={isEn ? 'ltr' : 'rtl'}
                    value={locationSearchQuery}
                    onChange={(e) => setLocationSearchQuery(e.target.value)}
                    placeholder={isEn ? 'Search places by name, address or notes...' : 'جست‌وجوی مکان بر اساس نام، آدرس یا توضیحات...'}
                    className="w-full bg-transparent border-0 text-white placeholder-stone-400 text-xs focus:outline-none min-w-0"
                  />
                  {locationSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setLocationSearchQuery('')}
                      className="p-1 text-stone-400 hover:text-white shrink-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {displayedLocations.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                  {displayedLocations.map((loc) => (
                      <SavedLocationCard
                        key={loc.id}
                        location={loc}
                        onDelete={handleDeleteLocation}
                        onEdit={(item) => {
                          if (!proEntitlement.hasProAccess) {
                            openProPaywall('locations');
                            return;
                          }
                          setEditingLocation(item);
                          setIsLocationModalOpen(true);
                        }}
                        onCreateIdeaFromLocation={(targetLoc) => {
                          if (!proEntitlement.hasProAccess) {
                            openProPaywall('ideas');
                            return;
                          }
                          setEditingIdea({
                            id: 'temp_idea',
                            title: `یادداشت درباره: ${targetLoc.title}`,
                            content: `${targetLoc.description ? targetLoc.description + '\n' : ''}مختصات: ${targetLoc.latitude}, ${targetLoc.longitude}\nنقشه: ${targetLoc.googleMapsUrl}`,
                            createdAt: Date.now(),
                            category: 'work',
                          });
                          setIsIdeaModalOpen(true);
                        }}
                        onViewPhoto={(url) => setViewingImageUrl(url)}
                        language={settings.language}
                        userPosition={currentUserPosition}
                        onToggleCheckpoint={handleToggleLocationCheckpoint}
                        onUpdateGeofence={handleUpdateLocationGeofence}
                        hasProAccess={proEntitlement.hasProAccess}
                        onRequirePro={(feat) => openProPaywall(feat)}
                      />
                    ))}
                </div>
              ) : (
              <div className="py-12 px-4 text-center rounded-3xl border border-dashed border-stone-800/80 bg-stone-900/30 space-y-3.5 transition-all duration-200">
                <div className="w-14 h-14 rounded-2xl bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 flex items-center justify-center mx-auto shadow-inner">
                  <MapPin className="w-7 h-7" />
                </div>
                <div className="space-y-1">
                  <h4 className="font-bold text-base text-white">
                    {effectiveLocationQuery
                      ? (isEn ? 'No matching locations found' : 'مکانی با این مشخصات یافت نشد')
                      : (isEn ? 'No locations saved yet!' : 'هنوز مکانی ثبت نکرده‌اید!')}
                  </h4>
                  <p className="text-xs text-stone-400 max-w-sm mx-auto leading-relaxed">
                    {isEn 
                      ? 'Saving a location records exact GPS satellite coordinates, phone camera photos, notes, and directions on Google Maps.'
                      : 'مکان‌های مهم، محل پارک ماشین، منزل یا مقاصد کاری را با مختصات دقیق GPS و نقشه ثبت کنید.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!proEntitlement.hasProAccess) {
                      openProPaywall('locations');
                      return;
                    }
                    setEditingLocation(null);
                    setIsLocationModalOpen(true);
                  }}
                  className="btn-brand-submit min-h-[48px] inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-[#FF8C00] hover:bg-[#FF9E1F] text-white font-black text-xs sm:text-sm transition-all duration-200 shadow-lg shadow-[#FF8C00]/25 active:scale-95 cursor-pointer mx-auto"
                >
                  <Plus className="w-4 h-4 text-white stroke-[3]" />
                  <span>{isEn ? 'Save First Location' : 'ثبت اولین مکان'}</span>
                  <ProBadge locked={!proEntitlement.hasProAccess} />
                </button>
              </div>
            )}
          </section>
        );
        })()}

        {/* VIEW 4: OCCASIONS & MILESTONES (مناسبت‌ها: تولد، سالگردها و رویدادهای مهم) */}
        {activeMainTab === 'occasions' && (
          <OccasionsView
            occasions={activeOccasions}
            selectedTypeFilter={selectedOccasionTypeFilter}
            onSelectTypeFilter={(nextFilter) => {
              setSelectedOccasionTypeFilter(nextFilter);
              if (nextFilter !== 'all') {
                setDefaultOccasionType(nextFilter);
              }
            }}
            onAddNew={(typeFromTab) => {
              if (!proEntitlement.hasProAccess) {
                openProPaywall('occasions');
                return;
              }
              if (typeFromTab) {
                setDefaultOccasionType(typeFromTab);
              }
              setEditingOccasion(null);
              setIsOccasionModalOpen(true);
            }}
            onEdit={(occ) => {
              if (!proEntitlement.hasProAccess) {
                openProPaywall('occasions');
                return;
              }
              setDefaultOccasionType(occ.type);
              setEditingOccasion(occ);
              setIsOccasionModalOpen(true);
            }}
            onDelete={handleDeleteOccasion}
            onCreateReminder={handleCreateReminderFromOccasion}
            language={settings.language}
            globalSearchQuery={searchQuery}
            hasProAccess={proEntitlement.hasProAccess}
            onRequirePro={() => openProPaywall('occasions')}
          />
        )}

      </main>

      {/* FULL-SCREEN CLICKAWAY BACKDROP FOR (+) MENU (outside transformed FAB container so fixed inset-0 covers entire viewport) */}
      <AnimatePresence>
        {isCreateChoiceOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            style={{ willChange: 'opacity' }}
            className="fixed inset-0 z-40 bg-black/50"
            onClick={() => setIsCreateChoiceOpen(false)}
          />
        )}
      </AnimatePresence>

      {/* FLOATING ACTION BUTTON (+) - POSITIONED DIRECTLY ABOVE BOTTOM NAVIGATION BAR */}
      <div 
        className={`${fabContainerClassName} ${isCreateChoiceOpen ? '!z-50' : ''}`}
        style={fabContainerStyle}
        dir="ltr"
      >
        {/* Relative container for FAB and choice popup */}
        <div className="relative">
          {/* Choice Menu Popup */}
          <AnimatePresence>
            {isCreateChoiceOpen && (
              <motion.div
                ref={fabMenuRef}
                initial={{ y: 12, opacity: 0, scale: 0.95 }}
                animate={{ y: 0, opacity: 1, scale: 1 }}
                exit={{ y: 10, opacity: 0, scale: 0.96 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                style={{ willChange: 'transform, opacity' }}
                onClick={(e) => e.stopPropagation()}
                className="absolute bottom-16 sm:bottom-20 right-0 origin-bottom-right z-50 bg-stone-900 border border-stone-800 rounded-2xl p-2 sm:p-2.5 shadow-2xl w-60 sm:w-64 space-y-1"
              >
                {/* Option 1: Reminder */}
                <button
                  type="button"
                  onClick={() => {
                    setIsCreateChoiceOpen(false);
                    setEditingReminder(null);
                    setIsFormOpen(true);
                  }}
                  className="w-full min-h-[48px] flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-stone-800 text-stone-200 hover:text-indigo-400 transition-all duration-200 cursor-pointer group active:scale-95 border border-transparent hover:border-stone-700/60 animate-fab-item-1"
                >
                  <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-400 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform duration-200">
                    <Bell className="w-4.5 h-4.5" />
                  </div>
                  <span className="text-sm font-bold text-stone-200 group-hover:text-indigo-300">
                    {isEn ? 'New Reminder' : 'ثبت یادآور'}
                  </span>
                </button>

                {/* Option 2: Occasion */}
                <button
                  type="button"
                  onClick={() => {
                    setIsCreateChoiceOpen(false);
                    if (!proEntitlement.hasProAccess) {
                      openProPaywall('occasions');
                      return;
                    }
                    setEditingOccasion(null);
                    setIsOccasionModalOpen(true);
                  }}
                  className="w-full min-h-[48px] flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl hover:bg-stone-800 text-stone-200 hover:text-indigo-400 transition-all duration-200 cursor-pointer group active:scale-95 border border-transparent hover:border-stone-700/60 animate-fab-item-2"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-400 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform duration-200">
                      <Cake className="w-4.5 h-4.5" />
                    </div>
                    <span className="text-sm font-bold text-stone-200 group-hover:text-indigo-300">
                      {isEn ? 'Add Occasion' : 'ثبت مناسبت'}
                    </span>
                  </div>
                  <ProBadge locked={!proEntitlement.hasProAccess} />
                </button>

                {/* Option 3: Idea */}
                <button
                  type="button"
                  onClick={() => {
                    setIsCreateChoiceOpen(false);
                    if (!proEntitlement.hasProAccess) {
                      openProPaywall('ideas');
                      return;
                    }
                    setEditingIdea(null);
                    setOpenIdeaReminderMenuByDefault(false);
                    setIsIdeaModalOpen(true);
                  }}
                  className="w-full min-h-[48px] flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl hover:bg-stone-800 text-stone-200 hover:text-indigo-400 transition-all duration-200 cursor-pointer group active:scale-95 border border-transparent hover:border-stone-700/60 animate-fab-item-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-400 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform duration-200">
                      <Lightbulb className="w-4.5 h-4.5" />
                    </div>
                    <span className="text-sm font-bold text-stone-200 group-hover:text-indigo-300">
                      {isEn ? 'Capture Idea' : 'ثبت ایده'}
                    </span>
                  </div>
                  <ProBadge locked={!proEntitlement.hasProAccess} />
                </button>

                {/* Option 4: Location */}
                <button
                  type="button"
                  onClick={() => {
                    setIsCreateChoiceOpen(false);
                    if (!proEntitlement.hasProAccess) {
                      openProPaywall('locations');
                      return;
                    }
                    setEditingLocation(null);
                    setIsLocationModalOpen(true);
                  }}
                  className="w-full min-h-[48px] flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl hover:bg-stone-800 text-stone-200 hover:text-indigo-400 transition-all duration-200 cursor-pointer group active:scale-95 border border-transparent hover:border-stone-700/60 animate-fab-item-4"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-400 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform duration-200">
                      <MapPin className="w-4.5 h-4.5" />
                    </div>
                    <span className="text-sm font-bold text-stone-200 group-hover:text-indigo-300">
                      {isEn ? 'Save Place' : 'ثبت مکان'}
                    </span>
                  </div>
                  <ProBadge locked={!proEntitlement.hasProAccess} />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Circular FAB (+) — Always Brand Orange (#FF8C00), or Selective Brand Amber (#FFB020) in Monoline Carbon */}
          <button
            ref={fabBtnRef}
            id="fab-create-btn"
            data-keep-color="true"
            type="button"
            style={{ width: '56px', height: '56px', touchAction: 'manipulation' }}
            onClick={() => {
              resetFabPosition();
              setIsCreateChoiceOpen(!isCreateChoiceOpen);
            }}
            className={`relative fab-add-btn rounded-full flex items-center justify-center shadow-lg hover:scale-105 active:scale-95 transition-all duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] border flex-shrink-0 cursor-pointer select-none ${
              settings.theme === 'monoline_carbon'
                ? 'bg-[#FFB020] hover:bg-[#FFB838] text-[#080A0F] border-[#FFB020] shadow-none'
                : 'bg-[#FF8C00] hover:bg-[#FF9E1F] text-white border-[#FF8C00] shadow-[#FF8C00]/45'
            } ${
              isCreateChoiceOpen ? 'rotate-45' : 'rotate-0'
            }`}
            title={isEn ? 'Add New' : 'ثبت جدید'}
            aria-label={isEn ? 'Add New' : 'ثبت جدید'}
          >
            <Plus
              data-monoline-exempt={settings.theme === 'monoline_carbon' ? 'true' : undefined}
              style={{ width: '30px', height: '30px' }}
              className={`w-7 h-7 stroke-[3] transition-transform duration-300 ${
                settings.theme === 'monoline_carbon' ? 'text-[#080A0F]' : 'text-white'
              }`}
            />
          </button>
        </div>
      </div>

      {/* FIXED BOTTOM NAVIGATION BAR (هایلایت مینیمال فقط با تغییر رنگ متن و آیکون متناسب با تم بدون کادر و پس‌زمینه) */}
      <nav 
        className={`fixed bottom-0 left-0 right-0 z-40 border-t transition-colors duration-200 pb-safe ${
          settings.theme === 'monoline_carbon'
            ? 'bg-[#11161F]/95 border-[#1E293B] text-[#F1F5F9]'
            : settings.theme === 'jade_warm_light'
            ? 'bg-[#FFFFFF]/95 border-[#DDE1DA] text-[#202A29] shadow-sm'
            : settings.theme === 'sketch-contrast'
            ? 'bg-[#231629]/95 border-[#523360] text-[#FDF2F8] shadow-xl'
            : settings.theme === 'midnight_blue_silver'
            ? 'bg-[#101722]/95 border-[#39475A] text-[#F0F3F7] shadow-xl'
            : isDarkMode 
            ? 'bg-stone-950/95 border-stone-800/90 text-stone-200 shadow-xl' 
            : 'bg-white/95 border-stone-200 text-stone-800 shadow-md'
        }`}
      >
        <div className="max-w-md sm:max-w-xl mx-auto px-2 sm:px-4 h-16 sm:h-18 flex items-center justify-around gap-1">
          {/* Tab 1: Reminders (یادآورها) */}
          <button
            type="button"
            onClick={() => {
              setActiveMainTab('reminders');
              triggerScrollToNow();
            }}
            className={`main-nav-tab min-h-[48px] flex-1 py-1.5 px-1 flex flex-col items-center justify-center gap-1 transition-colors duration-200 active:scale-95 cursor-pointer ${
              activeMainTab === 'reminders'
                ? 'main-nav-tab-active font-black'
                : 'main-nav-tab-inactive'
            }`}
          >
            <div className="relative flex items-center justify-center">
              <Bell className={`w-5 h-5 ${activeMainTab === 'reminders' ? 'stroke-[2.5]' : 'stroke-[1.8]'}`} />
              {activeReminders.length > 0 && (
                <span className="ms-1 text-[10px] font-bold font-mono opacity-90">
                  ({formatNumber(activeReminders.length)})
                </span>
              )}
            </div>
            <span className="text-[11px] sm:text-xs font-bold">{t.tabReminders}</span>
          </button>

          {/* Tab 2: Occasions (مناسبت‌ها) */}
          <button
            type="button"
            onClick={() => setActiveMainTab('occasions')}
            className={`main-nav-tab min-h-[48px] flex-1 py-1.5 px-1 flex flex-col items-center justify-center gap-1 transition-colors duration-200 active:scale-95 cursor-pointer ${
              activeMainTab === 'occasions'
                ? 'main-nav-tab-active font-black'
                : 'main-nav-tab-inactive'
            }`}
          >
            <div className="relative flex items-center justify-center">
              <Cake className={`w-5 h-5 ${activeMainTab === 'occasions' ? 'stroke-[2.5]' : 'stroke-[1.8]'}`} />
              {activeOccasions.length > 0 && (
                <span className="ms-1 text-[10px] font-bold font-mono opacity-90">
                  ({formatNumber(activeOccasions.length)})
                </span>
              )}
            </div>
            <span className="text-[11px] sm:text-xs font-bold">{t.tabOccasions}</span>
          </button>

          {/* Tab 3: Locations (مکان‌ها) */}
          <button
            type="button"
            onClick={() => setActiveMainTab('locations')}
            className={`main-nav-tab min-h-[48px] flex-1 py-1.5 px-1 flex flex-col items-center justify-center gap-1 transition-colors duration-200 active:scale-95 cursor-pointer ${
              activeMainTab === 'locations'
                ? 'main-nav-tab-active font-black'
                : 'main-nav-tab-inactive'
            }`}
          >
            <div className="relative flex items-center justify-center">
              <MapPin className={`w-5 h-5 ${activeMainTab === 'locations' ? 'stroke-[2.5]' : 'stroke-[1.8]'}`} />
              {activeSavedLocations.length > 0 && (
                <span className="ms-1 text-[10px] font-bold font-mono opacity-90">
                  ({formatNumber(activeSavedLocations.length)})
                </span>
              )}
            </div>
            <span className="text-[11px] sm:text-xs font-bold">{t.tabLocations}</span>
          </button>

          {/* Tab 4: Ideas (ایده‌ها) */}
          <button
            type="button"
            onClick={() => setActiveMainTab('ideas')}
            className={`main-nav-tab min-h-[48px] flex-1 py-1.5 px-1 flex flex-col items-center justify-center gap-1 transition-colors duration-200 active:scale-95 cursor-pointer ${
              activeMainTab === 'ideas'
                ? 'main-nav-tab-active font-black'
                : 'main-nav-tab-inactive'
            }`}
          >
            <div className="relative flex items-center justify-center">
              <Lightbulb className={`w-5 h-5 ${activeMainTab === 'ideas' ? 'stroke-[2.5]' : 'stroke-[1.8]'}`} />
              {activeIdeas.length > 0 && (
                <span className="ms-1 text-[10px] font-bold font-mono opacity-90">
                  ({formatNumber(activeIdeas.length)})
                </span>
              )}
            </div>
            <span className="text-[11px] sm:text-xs font-bold">{t.tabIdeas}</span>
          </button>
        </div>
      </nav>

      {/* REMINDER CREATION & EDIT MODAL */}
      <ReminderForm
        isOpen={isFormOpen}
        onClose={() => {
          setIsFormOpen(false);
          setEditingReminder(null);
          setFocusGeofenceRadius(false);
        }}
        onSave={handleSaveReminder}
        initialData={editingReminder}
        googleToken={isNativeAndroidApp() ? null : googleToken}
        savedLocations={activeSavedLocations}
        language={settings.language}
        focusGeofenceRadius={focusGeofenceRadius}
        hasProAccess={proEntitlement.hasProAccess}
        onRequirePro={(feat) => openProPaywall(feat)}
      />

      {/* IDEA CAPTURE MODAL */}
      <IdeaCaptureModal
        isOpen={isIdeaModalOpen}
        onClose={() => {
          setIsIdeaModalOpen(false);
          setEditingIdea(null);
          setOpenIdeaReminderMenuByDefault(false);
        }}
        onSaveIdea={handleSaveIdea}
        googleToken={isNativeAndroidApp() ? null : googleToken}
        editingIdea={editingIdea}
        language={settings.language}
        defaultOpenReminderMenu={openIdeaReminderMenuByDefault}
        hasProAccess={proEntitlement.hasProAccess}
        onRequirePro={(feat) => openProPaywall(feat)}
      />

      {/* LOCATION CAPTURE MODAL */}
      <LocationCaptureModal
        isOpen={isLocationModalOpen}
        onClose={() => {
          setIsLocationModalOpen(false);
          setEditingLocation(null);
          setFocusGeofenceRadius(false);
        }}
        onSave={handleSaveLocation}
        editingLocation={editingLocation}
        language={settings.language}
        focusGeofenceRadius={focusGeofenceRadius}
        hasProAccess={proEntitlement.hasProAccess}
        onRequirePro={(feat) => openProPaywall(feat)}
      />

      {/* OCCASION CREATION & EDIT MODAL (مناسبت جدید) */}
      <OccasionFormModal
        isOpen={isOccasionModalOpen}
        onClose={() => {
          setIsOccasionModalOpen(false);
          setEditingOccasion(null);
        }}
        onSave={handleSaveOccasion}
        editingOccasion={editingOccasion}
        defaultType={selectedOccasionTypeFilter !== 'all' ? selectedOccasionTypeFilter : defaultOccasionType}
        language={settings.language}
      />

      {/* SETTINGS MODAL */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={(newS) => setSettings((prev) => ({ ...prev, ...newS }))}
        googleUser={isNativeAndroidApp() ? null : googleUser}
        googleToken={isNativeAndroidApp() ? null : googleToken}
        onGoogleSignIn={handleGoogleSignIn}
        onGoogleSignOut={handleGoogleSignOut}
        onOpenStats={() => setIsStatsOpen(true)}
        reminders={reminders}
        ideas={ideas}
        savedLocations={savedLocations}
        occasions={occasions}
        onRestoreData={handleRestoreData}
        isGeofenceActive={isGeofenceActive}
        onToggleGeofenceActive={handleToggleGeofenceService}
        onRestoreItem={handleRestoreItem}
        onPermanentDeleteItem={handlePermanentDeleteItem}
        onEmptyRecycleBin={handleEmptyRecycleBin}
        proEntitlement={proEntitlement}
        onOpenProPaywall={(feat) => openProPaywall(feat)}
        onEntitlementUpdated={(next) => setProEntitlement(next)}
      />

      {/* PRO PAYWALL & STORE PURCHASE MODAL */}
      <ProPaywallModal
        isOpen={isProPaywallOpen}
        onClose={() => {
          setIsProPaywallOpen(false);
          setPaywallBlockedFeature(null);
        }}
        language={settings.language === 'en' ? 'en' : 'fa'}
        entitlement={proEntitlement}
        blockedFeature={paywallBlockedFeature}
        initialGiftCode={pendingGiftCode}
        onConsumeInitialGiftCode={() => setPendingGiftCode(null)}
        onEntitlementUpdated={(next) => setProEntitlement(next)}
      />

      {/* INSTALL MODAL */}
      <InstallModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
        deferredPrompt={installPromptEvent}
        onInstalled={() => {
          setIsAppInstalled(true);
          setInstallPromptEvent(null);
        }}
        language={settings.language}
      />

      {/* AUTO-BACKUP FOLDER REMINDER & FIRST-LAUNCH RESTORE MODAL */}
      <BackupFolderPromptModal
        isOpen={backupFolderPromptState.isOpen}
        mode={backupFolderPromptState.mode}
        folderStatus={backupFolderPromptState.status}
        language={settings.language}
        onClose={() => setBackupFolderPromptState((prev) => ({ ...prev, isOpen: false }))}
        onSnoozeLater={() => {
          snoozeBackupFolderPrompt();
          setBackupFolderPromptState((prev) => ({ ...prev, isOpen: false }));
        }}
        onDismissForever={() => {
          dismissBackupFolderPromptForever();
          setBackupFolderPromptState((prev) => ({ ...prev, isOpen: false }));
        }}
        onRestoreSnapshot={(snap) => {
          handleRestoreData(
            {
              reminders: snap.reminders || [],
              ideas: snap.ideas || [],
              savedLocations: snap.savedLocations || [],
              occasions: snap.occasions || [],
              settings: snap.settings,
            },
            'merge'
          );
        }}
        onFolderConnected={(folderName) => {
          showSyncNotification(
            settings.language === 'en'
              ? `Auto-backup folder "${folderName}" connected.`
              : `پوشه پشتیبان خودکار «${folderName}» متصل شد.`
          );
        }}
        currentData={{
          reminders,
          ideas,
          savedLocations,
          occasions,
          settings,
        }}
      />

      {/* STATISTICS MODAL */}
      <StatisticsModal
        isOpen={isStatsOpen}
        onClose={() => setIsStatsOpen(false)}
        reminders={activeReminders}
        language={settings.language}
      />

      {/* FULL-SCREEN MINIMAL IN-APP NOTIFICATION POPUP (SINGLE & BUNDLED SIMULTANEOUS VIEW) */}
      <AlarmModal
        reminder={activeAlarmReminder}
        reminders={activeAlarmReminders}
        settings={settings}
        onUpdateSettings={(newS) => setSettings((prev) => ({ ...prev, ...newS }))}
        onNoReactionTimeout={(id) => {
          handleNoReactionTimeout(id);
        }}
        onDismiss={() => {
          activeAlarmReminders.forEach((rem) => {
            handleNoReactionTimeout(rem.id);
          });
          setIsCreateChoiceOpen(false);
          setActiveAlarmReminders([]);
          activeAlarmRemindersRef.current = [];
        }}
        onComplete={(id) => {
          handleCompleteReminder(id);
        }}
        onCompleteAll={(ids) => {
          handleCompleteAllReminders(ids);
        }}
        onPostpone={(id, mins) => {
          handlePostpone(id, mins);
        }}
        onPostponeAll={(ids, mins) => {
          handlePostponeAllReminders(ids, mins);
        }}
        onEdit={(rem) => {
          handleStopOrDismissReminder(rem.id);
          setEditingReminder(rem);
          setIsFormOpen(true);
        }}
        onMinimizedChange={setIsAlarmModalMinimized}
      />

      {/* DEDICATED IN-APP GEOFENCE ALERT MODAL (SINGLE & MULTI-CARD PRIORITY STACK) */}
      <GeofenceAlertModal
        alert={activeGeofenceAlert}
        alerts={activeGeofenceAlerts}
        userPosition={currentUserPosition}
        language={settings.language}
        theme={settings.theme}
        onMinimizedChange={setIsGeofenceModalMinimized}
        onGotIt={(targetId, locTitle) => {
          const idToStop = targetId || activeGeofenceAlert?.targetId;
          const titleToShow = locTitle || activeGeofenceAlert?.locationTitle || '';
          if (idToStop) {
            handleStopGeofenceOperation(idToStop);
            showSyncNotification(
              isEn
                ? `Geofence operation stopped for ${titleToShow}`
                : `عملیات حصار مکانی برای «${titleToShow}» متوقف شد`
            );
          } else {
            setActiveGeofenceAlerts([]);
          }
        }}
        onSnoozePassThrough={(alertData, snoozeMinutes) => {
          const mins = typeof snoozeMinutes === 'number' && snoozeMinutes >= 5 ? snoozeMinutes : 5;
          setActiveGeofenceAlerts((prevList) => {
            const remaining = prevList.filter((item) => item.targetId !== alertData.targetId);
            if (remaining.length === 0) {
              stopSubmarineSonarLoop();
              stopAlarmRinging();
            }
            return remaining;
          });
          showSyncNotification(
            isEn
              ? `Location reminder «${alertData.locationTitle}» paused for ${mins} minutes (Snooze)`
              : `یادآور مکانی «${alertData.locationTitle}» برای ${toPersianDigits(mins)} دقیقه متوقف شد (الان نه)`
          );
        }}
        onAutoTurnOffVisual={(alertData) => {
          setActiveGeofenceAlerts((prevList) => {
            const remaining = prevList.filter((item) => item.targetId !== alertData.targetId);
            if (remaining.length === 0) {
              stopSubmarineSonarLoop();
              stopAlarmRinging();
            }
            return remaining;
          });
        }}
        onEditRadius={(alertData) => {
          if (alertData.targetType === 'location') {
            const foundLoc = savedLocationsRef.current.find((l) => l.id === alertData.targetId);
            if (foundLoc) {
              pauseGeofenceAlertTemporarily(alertData.targetId, 'edit');
              setActiveGeofenceAlerts((prev) =>
                prev.filter((item) => item.targetId !== alertData.targetId)
              );
              setActiveMainTab('locations');
              setEditingLocation(foundLoc);
              setFocusGeofenceRadius(true);
              setIsLocationModalOpen(true);
            }
          } else {
            const foundRem = remindersRef.current.find((r) => r.id === alertData.targetId);
            if (foundRem) {
              pauseGeofenceAlertTemporarily(alertData.targetId, 'edit');
              setActiveGeofenceAlerts((prev) =>
                prev.filter((item) => item.targetId !== alertData.targetId)
              );
              setActiveMainTab('reminders');
              setEditingReminder(foundRem);
              setFocusGeofenceRadius(true);
              setIsFormOpen(true);
            }
          }
        }}
        onStartDirections={(alertData) => {
          pauseGeofenceAlertTemporarily(alertData.targetId, 'directions');
          setActiveGeofenceAlerts((prev) => {
            const remaining = prev.filter((item) => item.targetId !== alertData.targetId);
            if (remaining.length === 0) {
              stopSubmarineSonarLoop();
              stopAlarmRinging();
            }
            return remaining;
          });
        }}
      />

      {/* IMAGE VIEWER MODAL */}
      <AnimatePresence>
        {viewingImageUrl && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            style={{ willChange: 'opacity' }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90"
            onClick={() => setViewingImageUrl(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              style={{ willChange: 'transform, opacity' }}
              onClick={(e) => e.stopPropagation()}
              className="relative max-w-2xl max-h-[90vh] overflow-hidden rounded-2xl border border-stone-700 bg-black"
            >
              <button
                onClick={() => setViewingImageUrl(null)}
                className="absolute top-3 left-3 p-2 rounded-full bg-black/60 text-white hover:bg-black"
              >
                <X className="w-5 h-5" />
              </button>
              <img
                src={viewingImageUrl}
                alt="Attachment"
                className="w-full h-full object-contain max-h-[85vh]"
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ANDROID SYSTEM PERMISSION & SECTION DIRECTING MODAL */}
      <AndroidPermissionModal
        isOpen={androidPermissionModal.isOpen}
        onClose={() => setAndroidPermissionModal((prev) => ({ ...prev, isOpen: false }))}
        permissionType={androidPermissionModal.type}
        onRetry={androidPermissionModal.onRetry}
        language={settings.language}
      />

      {/* TWO-STAGE FEEDBACK MODAL */}
      <TwoStageFeedbackModal />

      </div>
      
      {/* APP STARTUP SPLASH SCREEN (SMOOTHER ANIMATION IN <= 2.5 SECONDS WITH FADE-OUT INTO APP) */}
      {showSplash && (
        <SplashScreen 
          onStartExit={handleStartExitSplash} 
          onFinish={handleFinishSplash} 
          totalDurationMs={2400}
          fadeOutMs={500}
          language={settings.language}
        />
      )}
    </>
  );
}
