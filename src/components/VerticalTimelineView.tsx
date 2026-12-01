import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, LayoutGroup } from 'motion/react';
import { Reminder, Category } from '../types';
import { 
  formatJalaliTime, 
  getDayHeaderLabel, 
  getDateKey, 
  formatJalaliFull,
  getJalaliComponents,
  toPersianDigits,
  matchesReminderSearch
} from '../utils/jalali';
import { 
  Filter, 
  Check, 
  CheckCircle2, 
  Clock, 
  Edit3, 
  Trash2, 
  X, 
  Plus, 
  Briefcase, 
  Heart, 
  Tag, 
  Sparkles,
  Search,
  AlertTriangle
} from 'lucide-react';

interface VerticalTimelineViewProps {
  reminders: Reminder[];
  categoryFilter: 'all' | 'work' | 'family' | 'other';
  onSetCategoryFilter: (filter: 'all' | 'work' | 'family' | 'other') => void;
  onToggleComplete: (id: string) => void;
  onPostpone: (id: string, minutes: number) => void;
  onEdit: (reminder: Reminder) => void;
  onDelete: (id: string) => void;
  onCreateNew: () => void;
  language?: 'fa' | 'en';
  searchQuery?: string;
  onClearSearch?: () => void;
  scrollToNowTrigger?: number;
}

export const VerticalTimelineView: React.FC<VerticalTimelineViewProps> = ({
  reminders,
  categoryFilter,
  onSetCategoryFilter,
  onToggleComplete,
  onPostpone,
  onEdit,
  onDelete,
  onCreateNew,
  language = 'fa',
  searchQuery = '',
  onClearSearch,
  scrollToNowTrigger = 0,
}) => {
  const isEn = language === 'en';
  const [nowMs, setNowMs] = useState<number>(Date.now());
  const [selectedReminder, setSelectedReminder] = useState<Reminder | null>(null);
  const [deleteConfirmReminder, setDeleteConfirmReminder] = useState<Reminder | null>(null);
  const [isFilterSheetOpen, setIsFilterSheetOpen] = useState<boolean>(false);
  const [showPostponePicker, setShowPostponePicker] = useState<boolean>(false);
  const [completingIds, setCompletingIds] = useState<Record<string, boolean>>({});
  const [justSettledIds, setJustSettledIds] = useState<Record<string, boolean>>({});
  const [emeraldFadeIds, setEmeraldFadeIds] = useState<Record<string, boolean>>({});
  const [swipeState, setSwipeState] = useState<{ id: string; offsetX: number; isDragging: boolean } | null>(null);

  const nowMarkerRef = useRef<HTMLDivElement>(null);
  const completionTimersRef = useRef<Record<string, number>>({});
  const seenExternalActionRef = useRef<Record<string, number>>({});
  const activeSwipeRef = useRef<{
    id: string;
    reminder: Reminder;
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    lockedAxis: 'x' | 'y' | null;
    offsetX: number;
  } | null>(null);
  const suppressClickUntilRef = useRef<number>(0);
  const deletePopupOpenedAtRef = useRef<number>(0);

  const SWIPE_THRESHOLD = 56;
  const SWIPE_FAST_THRESHOLD = 42;
  const SWIPE_MAX = 132;

  const openDeleteConfirm = (reminder: Reminder) => {
    deletePopupOpenedAtRef.current = Date.now();
    setDeleteConfirmReminder(reminder);
  };

  const finishActiveSwipe = (fromCancel: boolean, targetPointerId?: number) => {
    const gesture = activeSwipeRef.current;
    if (!gesture) return;
    if (typeof targetPointerId === 'number' && gesture.pointerId !== targetPointerId) return;

    const finalX = gesture.offsetX;
    const wasHorizontal = gesture.lockedAxis === 'x';
    const elapsed = Math.max(1, Date.now() - gesture.startTime);
    const targetReminder = gesture.reminder;

    activeSwipeRef.current = null;
    setSwipeState(null);

    if (wasHorizontal) {
      suppressClickUntilRef.current = Date.now() + 320;
      const threshold = !fromCancel && elapsed < 280 ? SWIPE_FAST_THRESHOLD : SWIPE_THRESHOLD;
      // On cancel, still honor if user already dragged cleanly past full threshold
      if (!fromCancel || Math.abs(finalX) >= SWIPE_THRESHOLD) {
        if (finalX <= -threshold) {
          onEdit(targetReminder);
        } else if (finalX >= threshold) {
          openDeleteConfirm(targetReminder);
        }
      }
    }
  };

  useEffect(() => {
    if (!swipeState?.isDragging) return;
    const handleWindowPointerUp = (e: PointerEvent) => {
      finishActiveSwipe(false, e.pointerId);
    };
    const handleWindowPointerCancel = (e: PointerEvent) => {
      finishActiveSwipe(true, e.pointerId);
    };
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    return () => {
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerCancel);
    };
  });

  useEffect(() => {
    return () => {
      Object.values(completionTimersRef.current).forEach((timerId) => window.clearTimeout(timerId));
    };
  }, []);

  // Detect completions triggered externally (e.g., from AlarmModal or notification) and run fast settle highlight
  useEffect(() => {
    const now = Date.now();
    reminders.forEach((r) => {
      const actionTs = r.completedAt || r.lastActionAt || 0;
      if (
        actionTs > 0 &&
        now - actionTs < 1200 &&
        seenExternalActionRef.current[r.id] !== actionTs &&
        !completingIds[r.id] &&
        !justSettledIds[r.id]
      ) {
        seenExternalActionRef.current[r.id] = actionTs;
        setJustSettledIds((prev) => ({ ...prev, [r.id]: true }));
        setEmeraldFadeIds((prev) => ({ ...prev, [r.id]: true }));

        completionTimersRef.current[`${r.id}_ext_fade`] = window.setTimeout(() => {
          setEmeraldFadeIds((prev) => {
            const next = { ...prev };
            delete next[r.id];
            return next;
          });
        }, 220);

        completionTimersRef.current[`${r.id}_ext_settle`] = window.setTimeout(() => {
          setJustSettledIds((prev) => {
            const next = { ...prev };
            delete next[r.id];
            return next;
          });
        }, 550);
      }
    });
  }, [reminders, completingIds, justSettledIds]);

  const triggerAnimatedToggleComplete = (reminder: Reminder) => {
    const id = reminder.id;
    // If already completed, toggle back immediately so layout animates it back across NOW to its active position
    if (reminder.status === 'completed') {
      seenExternalActionRef.current[id] = Date.now();
      setJustSettledIds((prev) => ({ ...prev, [id]: true }));
      onToggleComplete(id);
      completionTimersRef.current[`${id}_uncomplete`] = window.setTimeout(() => {
        setJustSettledIds((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, 450);
      return;
    }
    if (completingIds[id]) return;

    // Stage 1 (0–150ms): Quick in-place color morph to emerald completion state
    setCompletingIds((prev) => ({ ...prev, [id]: true }));

    // Stage 2: Fast, smooth glide to destination across NOW line + color settle
    completionTimersRef.current[id] = window.setTimeout(() => {
      seenExternalActionRef.current[id] = Date.now();
      onToggleComplete(id);
      setCompletingIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setJustSettledIds((prev) => ({ ...prev, [id]: true }));
      setEmeraldFadeIds((prev) => ({ ...prev, [id]: true }));

      completionTimersRef.current[`${id}_fade`] = window.setTimeout(() => {
        setEmeraldFadeIds((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, 200);

      completionTimersRef.current[`${id}_settle`] = window.setTimeout(() => {
        setJustSettledIds((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, 550);
    }, 150);
  };

  // Live clock: update current time every second for live 'NOW' line and next reminder countdown
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Filter out any deleted reminders (سطل بازیافت)
  const nonDeleted = reminders.filter((r) => !r.deletedAt);

  // Enhanced bilingual search filter across all user-entered reminder fields
  const searchFiltered = searchQuery.trim()
    ? nonDeleted.filter((r) => matchesReminderSearch(r, searchQuery))
    : nonDeleted;

  // Apply category filter
  const filteredReminders = categoryFilter === 'all'
    ? searchFiltered
    : searchFiltered.filter((r) => r.category === categoryFilter);

  // Group into 3 logical timeline sections so completed items settle into the completed zone above NOW:
  // 0: Completed reminders (above NOW)
  // 1: Overdue uncompleted reminders (right above NOW)
  // 2: Upcoming uncompleted reminders (below NOW)
  const getTimelineZone = (r: Reminder): number => {
    if (r.status === 'completed') return 0;
    if (r.dueTimestamp < nowMs) return 1;
    return 2;
  };

  const sortedReminders = [...filteredReminders].sort((a, b) => {
    const zoneA = getTimelineZone(a);
    const zoneB = getTimelineZone(b);
    if (zoneA !== zoneB) return zoneA - zoneB;
    return a.dueTimestamp - b.dueTimestamp;
  });

  // Find next reminder: earliest uncompleted reminder occurring at or after nowMs
  const nextReminder = sortedReminders.find(
    (r) => r.dueTimestamp >= nowMs && r.status !== 'completed' && !completingIds[r.id]
  );

  // Countdown formatter for next reminder
  const formatNextCountdown = (dueMs: number, currentMs: number, isEnglish: boolean): string => {
    const diff = dueMs - currentMs;
    if (diff <= 0) {
      return isEnglish ? '00:00:00' : '۰۰:۰۰:۰۰';
    }
    const totalSecs = Math.floor(diff / 1000);
    const days = Math.floor(totalSecs / 86400);
    const hours = Math.floor((totalSecs % 86400) / 3600);
    const minutes = Math.floor((totalSecs % 3600) / 60);
    const seconds = totalSecs % 60;

    const hh = hours.toString().padStart(2, '0');
    const mm = minutes.toString().padStart(2, '0');
    const ss = seconds.toString().padStart(2, '0');

    if (days > 0) {
      if (isEnglish) {
        return `${days}d ${hh}:${mm}:${ss}`;
      }
      return `${toPersianDigits(days)} روز و ${toPersianDigits(hh)}:${toPersianDigits(mm)}:${toPersianDigits(ss)}`;
    }

    if (isEnglish) {
      return `${hh}:${mm}:${ss}`;
    }
    return `${toPersianDigits(hh)}:${toPersianDigits(mm)}:${toPersianDigits(ss)}`;
  };

  // Always scroll 'NOW' ("اکنون") marker into center of user's view every time Reminders page loads/opens
  useEffect(() => {
    const scrollToNow = () => {
      if (nowMarkerRef.current) {
        nowMarkerRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };
    const t0 = setTimeout(scrollToNow, 40);
    const t1 = setTimeout(scrollToNow, 180);
    const t2 = setTimeout(scrollToNow, 420);

    const handleCustomScrollToNow = () => {
      setTimeout(scrollToNow, 60);
      setTimeout(scrollToNow, 260);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleCustomScrollToNow();
      }
    };

    window.addEventListener('yaad:scroll-to-now', handleCustomScrollToNow);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearTimeout(t0);
      clearTimeout(t1);
      clearTimeout(t2);
      window.removeEventListener('yaad:scroll-to-now', handleCustomScrollToNow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [categoryFilter, scrollToNowTrigger, sortedReminders.length === 0]);

  // Handle Escape key to close action sheet, delete confirm dialog, or filter sheet
  useEffect(() => {
    if (!selectedReminder && !isFilterSheetOpen && !deleteConfirmReminder) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedReminder(null);
        setDeleteConfirmReminder(null);
        setIsFilterSheetOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedReminder, isFilterSheetOpen, deleteConfirmReminder]);

  // Live time string for 'NOW' badge
  const liveTimeString = formatJalaliTime(nowMs, isEn ? 'en' : 'fa');

  // Find index where past/completed ends and upcoming uncompleted begins
  const nowIndex = sortedReminders.findIndex(
    (r) => r.status !== 'completed' && r.dueTimestamp >= nowMs
  );

  const getCategoryLabel = (cat: Category) => {
    switch (cat) {
      case 'work':
        return isEn ? 'Work' : 'کاری';
      case 'family':
        return isEn ? 'Family' : 'خانوادگی';
      default:
        return isEn ? 'Other' : 'سایر';
    }
  };

  const getPriorityLabel = (p: Reminder['priority']) => {
    switch (p) {
      case 'high':
        return isEn ? 'Urgent' : 'فوری';
      case 'medium':
        return isEn ? 'Medium' : 'متوسط';
      default:
        return isEn ? 'Normal' : 'عادی';
    }
  };

  return (
    <div className="space-y-6 pb-28 select-none" dir={isEn ? 'ltr' : 'rtl'}>
      {/* 1. MINIMAL HEADER WITH CATEGORY FILTER BUTTON */}
      <div className="flex items-center justify-between pb-3 border-b border-stone-800/80">
        <div className="flex items-center gap-3">
          <h2 className="text-xl sm:text-2xl font-black text-white">
            {isEn ? 'Reminders' : 'یادآورها'}
          </h2>

          {/* Filter button next to title */}
          <button
            type="button"
            onClick={() => setIsFilterSheetOpen(true)}
            className={`min-h-[44px] px-3.5 py-2 rounded-xl border flex items-center gap-2 text-xs font-bold transition-all cursor-pointer ${
              categoryFilter !== 'all'
                ? 'bg-indigo-500/20 border-indigo-500 text-indigo-300 shadow-sm shadow-indigo-500/20'
                : 'bg-stone-900 border-stone-800 text-stone-300 hover:text-white hover:border-stone-700'
            }`}
            title={isEn ? 'Filter by category' : 'فیلتر دسته‌بندی'}
          >
            <Filter className={`w-3.5 h-3.5 ${categoryFilter !== 'all' ? 'text-indigo-400' : 'text-stone-400'}`} />
            <span>
              {categoryFilter === 'all'
                ? (isEn ? 'All Categories' : 'همه دسته‌ها')
                : categoryFilter === 'work'
                ? (isEn ? 'Work' : 'کاری')
                : categoryFilter === 'family'
                ? (isEn ? 'Family' : 'خانوادگی')
                : (isEn ? 'Other' : 'سایر')}
            </span>
          </button>
        </div>

        {/* Count Indicator */}
        <span className="text-xs font-semibold text-stone-400 bg-stone-900 px-3 py-1.5 rounded-xl border border-stone-800/80">
          {isEn ? sortedReminders.length : toPersianDigits(sortedReminders.length)} {isEn ? 'items' : 'یادآور'}
        </span>
      </div>

      {/* 2. SINGLE VERTICAL TIMELINE */}
      <div className="relative space-y-4 max-w-3xl mx-auto">
        {sortedReminders.length === 0 ? (
          <div className="space-y-6">
            {/* The 'NOW' Line even when empty */}
            <div ref={nowMarkerRef} className="relative py-4 flex items-center justify-center">
              <div
                className="yaad-now-line absolute inset-x-0 h-0.5"
                style={{
                  background:
                    'linear-gradient(90deg, rgba(255, 140, 0, 0) 0%, #FF8C00 35%, #FF8C00 65%, rgba(255, 140, 0, 0) 100%)',
                }}
              />
              <div className="yaad-now-badge relative z-10 px-4 py-1.5 rounded-full bg-indigo-500 text-white font-black text-xs shadow-lg shadow-indigo-500/20 flex items-center gap-2 border border-indigo-400">
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                <span>{isEn ? 'NOW' : 'اکنون'}</span>
                <span className="font-mono">{liveTimeString}</span>
              </div>
            </div>

            {/* Empty State Card */}
            <div className="py-14 px-5 text-center rounded-2xl border border-dashed border-stone-800 bg-stone-900/30 space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-stone-800/80 border border-stone-700/60 text-stone-400 flex items-center justify-center mx-auto">
                {searchQuery.trim() ? <Search className="w-6 h-6 text-indigo-400" /> : <Clock className="w-6 h-6" />}
              </div>
              <div className="space-y-1.5">
                <h4 className="font-black text-base sm:text-lg text-white">
                  {searchQuery.trim()
                    ? (isEn ? 'Reminder not found' : 'یادآور یافت نشد')
                    : categoryFilter === 'all'
                    ? (isEn ? 'No reminders in timeline' : 'هیچ یادآوری در خط زمانی ثبت نشده است')
                    : (isEn ? 'No reminders in this category' : 'هیچ یادآوری در این دسته‌بندی یافت نشد')}
                </h4>
                <p className="text-xs sm:text-sm text-stone-400 max-w-md mx-auto">
                  {searchQuery.trim()
                    ? (isEn
                        ? `No reminder, note, or location matched "${searchQuery}".`
                        : `هیچ یادآوری با عنوان، متن، توضیحات یا مکان منطبق با «${searchQuery}» یافت نشد.`)
                    : isEn
                    ? 'Tap the button below or the + button to create a new reminder.'
                    : 'برای شروع، دکمه ثبت یادآور جدید یا دکمه + پایین صفحه را لمس کنید.'}
                </p>
              </div>
              {searchQuery.trim() && onClearSearch ? (
                <button
                  type="button"
                  onClick={onClearSearch}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-stone-200 hover:text-white font-bold text-xs transition-all cursor-pointer inline-flex items-center gap-2"
                >
                  <X className="w-4 h-4" />
                  <span>{isEn ? 'Clear Search' : 'پاک کردن جستجو'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onCreateNew}
                  className="btn-brand-submit min-h-[48px] px-6 py-2.5 rounded-2xl bg-[#FF8C00] hover:bg-[#FF9E1F] text-white font-black text-xs sm:text-sm transition-all shadow-lg shadow-[#FF8C00]/25 active:scale-95 cursor-pointer inline-flex items-center gap-2"
                >
                  <Plus className="w-4 h-4 stroke-[3] text-white" />
                  <span className="text-white font-black">{isEn ? 'New Reminder' : 'ثبت یادآور جدید'}</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <LayoutGroup id="vertical-timeline-group">
            {(() => {
              // Group reminders with day headers and the 'NOW' line inserted at the exact transition point
              let lastGroupDateKey: string | null = null;
              const elements: React.ReactNode[] = [];
              let nowLineRendered = false;
              const fastLayoutSpring = {
                layout: { type: 'spring' as const, stiffness: 520, damping: 36, mass: 0.7 },
              };

              const renderNowLine = () => (
                <motion.div
                  layout="position"
                  transition={fastLayoutSpring}
                  key="now-indicator-line"
                  ref={nowMarkerRef}
                  className="relative py-4 my-2 flex items-center justify-center z-20"
                >
                  {/* Horizontal line across the container */}
                  <div
                    className="yaad-now-line absolute inset-x-0 h-0.5"
                    style={{
                      background:
                        'linear-gradient(90deg, rgba(255, 140, 0, 0) 0%, #FF8C00 35%, #FF8C00 65%, rgba(255, 140, 0, 0) 100%)',
                    }}
                  />
                  {/* Centered Small Badge with Live Clock */}
                  <div className="yaad-now-badge relative z-10 px-4 py-1.5 rounded-full bg-indigo-500 text-white font-black text-xs shadow-lg shadow-indigo-500/25 flex items-center gap-2 border border-indigo-300">
                    <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                    <span>{isEn ? 'NOW' : 'اکنون'}</span>
                    <span className="font-mono">{liveTimeString}</span>
                  </div>
                </motion.div>
              );

              // If all reminders are in the future, render NOW line first
              if (nowIndex === 0) {
                elements.push(renderNowLine());
                nowLineRendered = true;
              }

              sortedReminders.forEach((reminder, index) => {
                // Check if we reached the NOW transition boundary
                if (!nowLineRendered && index === nowIndex) {
                  elements.push(renderNowLine());
                  nowLineRendered = true;
                }

                // Day Header Check: show small day header when zone or day changes
                const zone = getTimelineZone(reminder);
                const dateKey = getDateKey(reminder.dueTimestamp);
                const groupDateKey = `${zone}-${dateKey}`;
                if (groupDateKey !== lastGroupDateKey) {
                  lastGroupDateKey = groupDateKey;
                  const dayLabel = getDayHeaderLabel(reminder.dueTimestamp, isEn ? 'en' : 'fa');
                  elements.push(
                    <motion.div
                      layout="position"
                      transition={fastLayoutSpring}
                      key={`day-header-${groupDateKey}`}
                      className="pt-3 pb-1 flex items-center gap-2"
                    >
                      <span className="inline-block text-[11px] sm:text-xs font-bold text-stone-400 px-3 py-1 rounded-lg bg-stone-900/80 border border-stone-800/80">
                        {dayLabel}
                      </span>
                      {zone === 0 && (
                        <span className="inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-bold text-emerald-400/90 px-2.5 py-0.5 rounded-lg bg-emerald-950/40 border border-emerald-500/25">
                          <Check className="w-3 h-3 stroke-[2.5]" />
                          <span>{isEn ? 'Completed' : 'انجام شده'}</span>
                        </span>
                      )}
                    </motion.div>
                  );
                }

                const isPast = reminder.dueTimestamp < nowMs;
                const isCompleted = reminder.status === 'completed';
                const isCompleting = Boolean(completingIds[reminder.id]);
                const isSettling = Boolean(justSettledIds[reminder.id]);
                const isEmeraldGlow = isCompleting || Boolean(emeraldFadeIds[reminder.id]);
                const isOverdueUncompleted = isPast && !isCompleted && !isCompleting;
                const isNext = reminder.id === nextReminder?.id && !isCompleting;

                // Card minimal styling with fast completion color transition & smooth timeline placement:
                let cardStyle = '';
                if (isEmeraldGlow) {
                  cardStyle =
                    'bg-emerald-950/70 border-emerald-400/90 text-emerald-50 shadow-lg shadow-emerald-500/20 ring-1 ring-emerald-400/40';
                } else if (isCompleted && isSettling) {
                  cardStyle =
                    'bg-stone-900/55 border-emerald-500/35 text-stone-400 opacity-75';
                } else if (isCompleted) {
                  cardStyle = 'bg-stone-900/40 border-stone-800/50 text-stone-500 opacity-60';
                } else if (isOverdueUncompleted) {
                  cardStyle = 'bg-rose-950/20 border-rose-500/30 text-rose-100 hover:border-rose-500/50 shadow-sm';
                } else if (isNext) {
                  cardStyle =
                    'relative bg-stone-900 border-emerald-500/80 text-stone-100 hover:border-emerald-400 shadow-xl shadow-emerald-500/15 ring-1 ring-emerald-500/35 pt-5 sm:pt-6 mt-3.5';
                } else if (isPast) {
                  cardStyle = 'bg-stone-900/60 border-stone-800/60 text-stone-300 opacity-75';
                } else if (isSettling) {
                  cardStyle =
                    'bg-stone-900 border-indigo-500/50 text-stone-100 shadow-md shadow-indigo-500/10';
                } else {
                  cardStyle = 'bg-stone-900 border-stone-800 text-stone-100 hover:border-stone-700 shadow-sm';
                }

                // Priority / Category hollow circle color coding
                const circleBorderColor =
                  reminder.priority === 'high'
                    ? 'border-red-500 text-red-400 hover:bg-red-500/15 ring-2 ring-red-500/20'
                    : reminder.category === 'work'
                    ? 'border-cyan-400 text-cyan-400 hover:bg-cyan-400/15'
                    : reminder.category === 'family'
                    ? 'border-rose-400 text-rose-400 hover:bg-rose-400/15'
                    : 'border-indigo-400 text-indigo-400 hover:bg-indigo-400/15';

                const completedCircleColor =
                  reminder.priority === 'high'
                    ? 'border-red-500 bg-red-500/20 text-red-400'
                    : reminder.category === 'work'
                    ? 'border-cyan-400 bg-cyan-400/20 text-cyan-300'
                    : reminder.category === 'family'
                    ? 'border-rose-400 bg-rose-400/20 text-rose-300'
                    : 'border-indigo-400 bg-indigo-400/20 text-indigo-300';

                const isSwipingThis = swipeState?.id === reminder.id;
                const currentOffsetX = isSwipingThis ? swipeState.offsetX : 0;
                const isDraggingThis = Boolean(isSwipingThis && swipeState?.isDragging);
                const isEditSwipeActive = currentOffsetX <= -SWIPE_THRESHOLD;
                const isDeleteSwipeActive = currentOffsetX >= SWIPE_THRESHOLD;

                // Strip mt-3.5 from cardStyle so outer wrapper handles next-badge spacing cleanly without clipping
                const swipeInnerCardStyle = isNext
                  ? cardStyle.replace(/\bmt-3\.5\b/, '').trim()
                  : cardStyle;

                elements.push(
                  <motion.div
                    layout="position"
                    transition={fastLayoutSpring}
                    key={reminder.id}
                    className={`relative ${isNext ? 'mt-3.5' : ''} ${
                      isSettling || isCompleting ? 'z-30' : 'z-10'
                    }`}
                  >
                    {/* کادر شمارش معکوس برای یادآوری بعدی (خارج از محدوده برش سویپ تا بریده نشود) */}
                    {isNext && (
                      <div className="absolute -top-3.5 inset-x-0 flex items-center justify-center z-30 pointer-events-none">
                        <div className="yaad-next-badge px-3 sm:px-4 py-1 rounded-full bg-emerald-500 text-stone-950 font-black text-xs shadow-lg shadow-emerald-500/35 flex items-center gap-2 border border-emerald-300 pointer-events-auto">
                          <span className="yaad-next-dot w-2 h-2 rounded-full bg-stone-950 animate-pulse shrink-0" />
                          <span className="tracking-wide uppercase text-[10px] sm:text-[11px]">
                            {isEn ? 'NEXT' : 'یادآوری بعدی'}
                          </span>
                          <span className="font-mono font-extrabold text-xs sm:text-sm">
                            {formatNextCountdown(reminder.dueTimestamp, nowMs, isEn)}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="relative rounded-2xl overflow-hidden">
                      {/* لایه پس‌زمینه سویپ: راست‌کشیدن = حذف (سمت چپ)، چپ‌کشیدن = ویرایش (سمت راست) */}
                      <div
                        dir="ltr"
                        aria-hidden="true"
                        className={`absolute inset-0 flex items-center justify-between px-5 rounded-2xl pointer-events-none transition-opacity duration-150 ${
                          currentOffsetX === 0 ? 'opacity-0' : 'opacity-100'
                        } ${
                          currentOffsetX > 0
                            ? isDeleteSwipeActive
                              ? 'bg-rose-600 text-white'
                              : 'bg-rose-950/90 text-rose-300'
                            : isEditSwipeActive
                            ? 'bg-sky-600 text-white'
                            : 'bg-sky-950/90 text-sky-300'
                        }`}
                      >
                        <div
                          className={`flex items-center gap-2 font-black text-xs sm:text-sm transition-opacity duration-150 ${
                            currentOffsetX > 10 ? 'opacity-100' : 'opacity-0'
                          }`}
                        >
                          <Trash2 className="w-5 h-5 shrink-0" />
                          <span>{isEn ? 'Delete' : 'حذف'}</span>
                        </div>

                        <div
                          className={`flex items-center gap-2 font-black text-xs sm:text-sm transition-opacity duration-150 ${
                            currentOffsetX < -10 ? 'opacity-100' : 'opacity-0'
                          }`}
                        >
                          <span>{isEn ? 'Edit' : 'ویرایش'}</span>
                          <Edit3 className="w-5 h-5 shrink-0" />
                        </div>
                      </div>

                      <div
                        style={{
                          touchAction: 'pan-y',
                          transform: currentOffsetX !== 0 ? `translate3d(${currentOffsetX}px, 0, 0)` : undefined,
                        }}
                        onPointerDown={(e) => {
                          if (e.pointerType === 'mouse' && e.button !== 0) return;
                          if ((e.target as HTMLElement | null)?.closest('button')) return;
                          activeSwipeRef.current = {
                            id: reminder.id,
                            reminder,
                            pointerId: e.pointerId,
                            startX: e.clientX,
                            startY: e.clientY,
                            startTime: Date.now(),
                            lockedAxis: null,
                            offsetX: 0,
                          };
                        }}
                        onPointerMove={(e) => {
                          const gesture = activeSwipeRef.current;
                          if (!gesture || gesture.id !== reminder.id || gesture.pointerId !== e.pointerId) return;

                          const dx = e.clientX - gesture.startX;
                          const dy = e.clientY - gesture.startY;

                          if (gesture.lockedAxis === null) {
                            if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
                            if (Math.abs(dy) > Math.abs(dx) * 1.35 && Math.abs(dy) > 10) {
                              gesture.lockedAxis = 'y';
                              activeSwipeRef.current = null;
                              return;
                            }
                            if (Math.abs(dx) >= 8 && Math.abs(dx) >= Math.abs(dy) * 0.85) {
                              gesture.lockedAxis = 'x';
                              suppressClickUntilRef.current = Date.now() + 340;
                              try {
                                e.currentTarget.setPointerCapture(e.pointerId);
                              } catch {
                                // ignore if capture is unsupported
                              }
                            } else {
                              return;
                            }
                          }

                          if (gesture.lockedAxis === 'x') {
                            const clamped = Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, dx));
                            gesture.offsetX = clamped;
                            setSwipeState({ id: reminder.id, offsetX: clamped, isDragging: true });
                          }
                        }}
                        onPointerUp={(e) => {
                          const gesture = activeSwipeRef.current;
                          if (!gesture || gesture.id !== reminder.id || gesture.pointerId !== e.pointerId) return;
                          try {
                            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                              e.currentTarget.releasePointerCapture(e.pointerId);
                            }
                          } catch {
                            // ignore
                          }
                          finishActiveSwipe(false, e.pointerId);
                        }}
                        onPointerCancel={(e) => {
                          finishActiveSwipe(true, e.pointerId);
                        }}
                        onClick={() => {
                          if (Date.now() < suppressClickUntilRef.current) return;
                          setShowPostponePicker(false);
                          setSelectedReminder(reminder);
                        }}
                        className={`w-full p-4 sm:p-5 rounded-2xl border cursor-pointer flex items-center justify-between gap-3 ${
                          isDraggingThis
                            ? 'transition-none'
                            : 'transition-[transform,colors,opacity,border-color] duration-200 ease-out'
                        } ${swipeInnerCardStyle}`}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setShowPostponePicker(false);
                            setSelectedReminder(reminder);
                          }
                        }}
                      >
                        {/* Title, Optional Description Snippet & Larger Hollow Colored Circle with Checkmark Completion */}
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              triggerAnimatedToggleComplete(reminder);
                            }}
                            className={`w-6 h-6 sm:w-6.5 sm:h-6.5 rounded-full border-[2.5px] flex items-center justify-center shrink-0 transition-colors duration-200 cursor-pointer active:scale-90 group ${
                              isEmeraldGlow
                                ? 'border-emerald-400 bg-emerald-500 text-stone-950 shadow-sm shadow-emerald-500/40'
                                : isCompleted && isSettling
                                ? 'border-emerald-400 bg-emerald-500/30 text-emerald-300'
                                : isCompleted
                                ? completedCircleColor
                                : `bg-transparent ${circleBorderColor}`
                            }`}
                            title={
                              isCompleted
                                ? (isEn ? 'Completed (Click to undo)' : 'انجام شده (برای بازگردانی ضربه بزنید)')
                                : `${isEn ? 'Mark as completed' : 'انجام شد'} • ${getCategoryLabel(reminder.category)} (${getPriorityLabel(reminder.priority)})`
                            }
                            aria-label={isCompleted ? (isEn ? 'Completed' : 'انجام شده') : (isEn ? 'Mark as completed' : 'انجام شد')}
                          >
                            <Check
                              className={`w-3.5 h-3.5 stroke-[3] transition-opacity duration-150 ${
                                isCompleted || isCompleting || isSettling
                                  ? 'opacity-100'
                                  : 'opacity-0 group-hover:opacity-60'
                              }`}
                            />
                          </button>

                          <div className="flex flex-col gap-1 min-w-0 flex-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`text-sm sm:text-base font-bold truncate transition-colors duration-300 ${
                                  isEmeraldGlow
                                    ? 'line-through text-emerald-200'
                                    : isCompleted
                                    ? 'line-through text-stone-500'
                                    : ''
                                }`}
                              >
                                {reminder.title}
                              </span>
                            </div>
                            {reminder.description && (
                              <p
                                className={`text-[11px] sm:text-xs truncate transition-colors duration-300 ${
                                  isEmeraldGlow ? 'text-emerald-300/80' : 'text-stone-400'
                                }`}
                              >
                                {reminder.description}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Time & Date (with Year) */}
                        <div className="shrink-0 text-end flex flex-col items-end gap-0.5">
                          <div className="text-xs sm:text-sm font-mono text-stone-300 font-bold flex items-center gap-1.5">
                            {(isCompleted || isCompleting) && (
                              <Check
                                className={`w-3.5 h-3.5 shrink-0 transition-colors duration-300 ${
                                  isEmeraldGlow ? 'text-emerald-300' : 'text-emerald-400'
                                }`}
                              />
                            )}
                            <span className={`transition-colors duration-300 ${isEmeraldGlow ? 'text-emerald-200' : ''}`}>
                              {formatJalaliTime(reminder.dueTimestamp, isEn ? 'en' : 'fa')}
                            </span>
                          </div>
                          <span className={`text-[10px] sm:text-[11px] transition-colors duration-300 ${isEmeraldGlow ? 'text-emerald-300/80' : 'text-stone-400'}`}>
                            {isEn
                              ? new Date(reminder.dueTimestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                              : getJalaliComponents(reminder.dueTimestamp).dateString}
                          </span>
                        </div>
                      </div>
                    </div>
                  </motion.div>
                );
              });

              // If NOW line was not inserted (all reminders are in the past/completed), render at the bottom
              if (!nowLineRendered) {
                elements.push(renderNowLine());
              }

              return elements;
            })()}
          </LayoutGroup>
        )}
      </div>

      {/* 3. CARD ACTION BOTTOM SHEET (با لمس کارت: انجام شد، تعویق، ویرایش، حذف — رندر مستقیم روی body خارج از کانتینر انیمیشن‌دار) */}
      {selectedReminder &&
        typeof document !== 'undefined' &&
        createPortal(
          <div 
            className="fixed inset-0 z-[9999] bg-black/70 flex items-end justify-center animate-in fade-in duration-150"
            onClick={() => {
              setSelectedReminder(null);
              setShowPostponePicker(false);
            }}
          >
            <div
              className="w-full max-w-lg max-h-[88dvh] overflow-y-auto bg-stone-900 border-t border-stone-800 rounded-t-3xl p-5 sm:p-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl animate-in slide-in-from-bottom duration-200"
              onClick={(e) => e.stopPropagation()}
              dir={isEn ? 'ltr' : 'rtl'}
            >
              {/* Grab Handle */}
              <div className="w-12 h-1.5 bg-stone-700/80 rounded-full mx-auto" />

              {/* Header: Title & Time */}
              <div className="flex items-start justify-between gap-3 pt-1">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`w-4 h-4 rounded-full border-2 bg-transparent ${
                      selectedReminder.priority === 'high'
                        ? 'border-red-500'
                        : selectedReminder.category === 'work'
                        ? 'border-cyan-400'
                        : selectedReminder.category === 'family'
                        ? 'border-rose-400'
                        : 'border-indigo-400'
                    }`} />
                    <span className="text-xs text-stone-400 font-medium">
                      {getCategoryLabel(selectedReminder.category)} • {getPriorityLabel(selectedReminder.priority)}
                    </span>
                  </div>
                  <h3 className={`text-base sm:text-lg font-bold text-white break-words ${
                    selectedReminder.status === 'completed' ? 'line-through text-stone-400' : ''
                  }`}>
                    {selectedReminder.title}
                  </h3>
                  <p className="text-xs text-stone-400">
                    {formatJalaliFull(selectedReminder.dueTimestamp, isEn ? 'en' : 'fa')}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedReminder(null)}
                  className="min-h-[40px] p-2 text-stone-400 hover:text-white rounded-xl hover:bg-stone-800 transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Quick Postpone options if toggled */}
              {showPostponePicker ? (
                <div className="space-y-2 p-3 bg-stone-950/60 rounded-2xl border border-stone-800 animate-in fade-in duration-150">
                  <span className="text-xs font-bold text-stone-300 block mb-2">
                    {isEn ? 'Choose postponement duration:' : 'مدت زمان تعویق را انتخاب کنید:'}
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { label: isEn ? '+15 Minutes' : '۱۵ دقیقه', mins: 15 },
                      { label: isEn ? '+30 Minutes' : '۳۰ دقیقه', mins: 30 },
                      { label: isEn ? '+1 Hour' : '۱ ساعت', mins: 60 },
                      { label: isEn ? '+24 Hours (Tomorrow)' : 'فردا (۲۴ ساعت)', mins: 1440 },
                    ].map((opt) => (
                      <button
                        key={opt.mins}
                        type="button"
                        onClick={() => {
                          onPostpone(selectedReminder.id, opt.mins);
                          setSelectedReminder(null);
                          setShowPostponePicker(false);
                        }}
                        className="min-h-[48px] py-2.5 px-3 rounded-xl bg-stone-900 hover:bg-stone-800 text-stone-200 hover:text-white text-xs font-bold border border-stone-800 transition-all cursor-pointer text-center"
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Action Buttons (حداقل ۴۸ پیکسل) */}
              <div className="space-y-2 pt-2">
                {/* 1. انجام شد / انجام نشده */}
                <button
                  type="button"
                  onClick={() => {
                    const targetReminder = selectedReminder;
                    setSelectedReminder(null);
                    triggerAnimatedToggleComplete(targetReminder);
                  }}
                  className={`min-h-[48px] w-full px-4 py-3 rounded-2xl font-black text-sm flex items-center justify-center gap-2.5 transition-all cursor-pointer ${
                    selectedReminder.status === 'completed'
                      ? 'bg-stone-800 hover:bg-stone-700 text-stone-200'
                      : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-600/20'
                  }`}
                >
                  <CheckCircle2 className="w-5 h-5" />
                  <span>
                    {selectedReminder.status === 'completed'
                      ? (isEn ? 'Mark as Incomplete' : 'تغییر به انجام‌نشده')
                      : (isEn ? 'Mark as Completed' : 'انجام شد')}
                  </span>
                </button>

                {/* 2. تعویق (Snooze) */}
                <button
                  type="button"
                  onClick={() => setShowPostponePicker(!showPostponePicker)}
                  className="min-h-[48px] w-full px-4 py-3 rounded-2xl bg-stone-800/90 hover:bg-stone-700/90 text-stone-200 font-bold text-sm flex items-center justify-center gap-2.5 transition-all cursor-pointer"
                >
                  <Clock className="w-5 h-5 text-indigo-400" />
                  <span>{isEn ? 'Snooze / Postpone' : 'تعویق زمان'}</span>
                </button>

                {/* 3. ویرایش */}
                <button
                  type="button"
                  onClick={() => {
                    const rem = selectedReminder;
                    setSelectedReminder(null);
                    onEdit(rem);
                  }}
                  className="min-h-[48px] w-full px-4 py-3 rounded-2xl bg-stone-800/90 hover:bg-stone-700/90 text-stone-200 font-bold text-sm flex items-center justify-center gap-2.5 transition-all cursor-pointer"
                >
                  <Edit3 className="w-5 h-5 text-sky-400" />
                  <span>{isEn ? 'Edit Reminder' : 'ویرایش یادآور'}</span>
                </button>

                {/* 4. حذف (انتقال به سطل بازیافت) */}
                <button
                  type="button"
                  onClick={() => {
                    const remId = selectedReminder.id;
                    setSelectedReminder(null);
                    onDelete(remId);
                  }}
                  className="min-h-[48px] w-full px-4 py-3 rounded-2xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 font-bold text-sm flex items-center justify-center gap-2.5 border border-rose-500/25 transition-all cursor-pointer"
                >
                  <Trash2 className="w-5 h-5 text-rose-400" />
                  <span>{isEn ? 'Move to Recycle Bin' : 'انتقال به سطل بازیافت'}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* 4. CATEGORY FILTER BOTTOM SHEET */}
      {isFilterSheetOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div 
            className="fixed inset-0 z-[9999] bg-black/70 flex items-end justify-center animate-in fade-in duration-150"
            onClick={() => setIsFilterSheetOpen(false)}
          >
            <div
              className="w-full max-w-md max-h-[88dvh] overflow-y-auto bg-stone-900 border-t border-stone-800 rounded-t-3xl p-5 sm:p-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl animate-in slide-in-from-bottom duration-200"
              onClick={(e) => e.stopPropagation()}
              dir={isEn ? 'ltr' : 'rtl'}
            >
              <div className="w-12 h-1.5 bg-stone-700/80 rounded-full mx-auto" />

              <div className="flex items-center justify-between pb-2 border-b border-stone-800">
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Filter className="w-4 h-4 text-indigo-400" />
                  <span>{isEn ? 'Filter by Category' : 'انتخاب دسته‌بندی'}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setIsFilterSheetOpen(false)}
                  className="p-1.5 text-stone-400 hover:text-white rounded-lg"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-2">
                {[
                  { id: 'all', label: isEn ? 'All Categories' : 'همه دسته‌ها', icon: Sparkles, count: nonDeleted.length },
                  { id: 'work', label: isEn ? 'Work' : 'کاری', icon: Briefcase, count: nonDeleted.filter((r) => r.category === 'work').length },
                  { id: 'family', label: isEn ? 'Family' : 'خانوادگی', icon: Heart, count: nonDeleted.filter((r) => r.category === 'family').length },
                  { id: 'other', label: isEn ? 'Other' : 'سایر', icon: Tag, count: nonDeleted.filter((r) => r.category === 'other').length },
                ].map((cat) => {
                  const Icon = cat.icon;
                  const isSelected = categoryFilter === cat.id;

                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        onSetCategoryFilter(cat.id as any);
                        setIsFilterSheetOpen(false);
                      }}
                      className={`min-h-[48px] w-full px-4 py-3 rounded-2xl flex items-center justify-between transition-all cursor-pointer border ${
                        isSelected
                          ? 'bg-indigo-500/15 border-indigo-500 text-white font-bold'
                          : 'bg-stone-900 border-stone-800 text-stone-300 hover:text-white hover:bg-stone-800/60'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <Icon className={`w-4 h-4 ${isSelected ? 'text-indigo-400' : 'text-stone-400'}`} />
                        <span className="text-sm">{cat.label}</span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-xs text-stone-400 font-mono">
                          ({isEn ? cat.count : toPersianDigits(cat.count)})
                        </span>
                        {isSelected && <Check className="w-4 h-4 text-indigo-400" />}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body
        )}
      {/* 5. DELETE CONFIRMATION WARNING DIALOG (با سویپ به راست — رندر مستقیم روی body خارج از کانتینر انیمیشن‌دار) */}
      {deleteConfirmReminder &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] bg-black/75 flex items-center justify-center p-4 animate-in fade-in duration-150"
            onClick={(e) => {
              if (e.target !== e.currentTarget) return;
              if (Date.now() - deletePopupOpenedAtRef.current < 350) return;
              setDeleteConfirmReminder(null);
            }}
          >
            <div
              className="w-full max-w-sm bg-stone-900 border border-rose-500/40 rounded-3xl p-5 sm:p-6 space-y-4 shadow-2xl animate-in zoom-in-95 duration-150"
              onClick={(e) => e.stopPropagation()}
              dir={isEn ? 'ltr' : 'rtl'}
              role="alertdialog"
              aria-modal="true"
            >
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-2xl bg-rose-500/15 border border-rose-500/35 text-rose-400 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="space-y-1 min-w-0 flex-1">
                  <h3 className="text-base font-black text-white">
                    {isEn ? 'Confirm Reminder Deletion' : 'اخطار حذف یادآور'}
                  </h3>
                  <p className="text-xs sm:text-sm text-stone-300 leading-relaxed break-words">
                    {isEn
                      ? `Are you sure you want to delete "${deleteConfirmReminder.title}"? It will be moved to the Recycle Bin and its scheduled alert will be canceled.`
                      : `آیا از حذف یادآور «${deleteConfirmReminder.title}» اطمینان دارید؟ این یادآور به سطل بازیافت منتقل شده و زنگ هشدار آن لغو می‌شود.`}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setDeleteConfirmReminder(null)}
                  className="min-h-[48px] flex-1 px-4 py-2.5 rounded-2xl bg-stone-800 hover:bg-stone-700 text-stone-200 font-bold text-sm transition-all cursor-pointer"
                >
                  {isEn ? 'Cancel' : 'انصراف'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targetId = deleteConfirmReminder.id;
                    setDeleteConfirmReminder(null);
                    onDelete(targetId);
                  }}
                  className="min-h-[48px] flex-1 px-4 py-2.5 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-rose-600/25 transition-all cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>{isEn ? 'Confirm Delete' : 'تأیید و حذف'}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
