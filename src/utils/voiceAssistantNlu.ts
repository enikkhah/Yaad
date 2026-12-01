import {
  Category,
  GeofenceTriggerType,
  OccasionType,
  RecurrenceType,
  SavedLocation,
} from '../types';
import { getJalaliComponents, jalaliToGregorian } from './jalali';
import { isNativeAndroidApp } from './nativePermissions';

export type VoiceAssistantIntent = 'reminder' | 'location' | 'occasion' | 'idea' | 'unknown';

export interface VoiceQuickOption {
  id: string;
  label: string;
  replyText?: string;
  patch?: {
    intent?: VoiceAssistantIntent;
    relativeMinutesFromNow?: number;
    setTodayHour?: number;
    setTodayMinute?: number;
    setTomorrowHour?: number;
    setTomorrowMinute?: number;
    savedLocationId?: string;
    savedLocationTitle?: string;
    triggerOn?: GeofenceTriggerType;
    useCurrentGps?: boolean;
    notifyDaysBefore?: number;
  };
}

export interface VoiceReminderDraftData {
  title: string;
  description: string;
  category: Category;
  priorityLevel: number;
  hasExplicitDateTime: boolean;
  dueTimestamp: number;
  calendar: 'jalali' | 'gregorian';
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  matchedSavedLocationId?: string;
  matchedSavedLocationTitle?: string;
  triggerOn: GeofenceTriggerType;
  radius: number;
  recurrence: RecurrenceType;
}

export interface VoiceLocationDraftData {
  title: string;
  description: string;
  useCurrentGps: boolean;
  latitude?: number;
  longitude?: number;
  accuracy?: number;
  enableGeofence: boolean;
  triggerOn: GeofenceTriggerType;
  radius: number;
  alsoCreateReminder: boolean;
}

export interface VoiceOccasionDraftData {
  title: string;
  personName: string;
  type: OccasionType;
  calendar: 'jalali' | 'gregorian';
  solarMonth?: number;
  solarDay?: number;
  solarYear?: number;
  notifyDaysBefore: number;
  notifyHour: number;
  notifyMinute: number;
  customNote: string;
  alsoCreateReminder: boolean;
}

export interface VoiceIdeaDraftData {
  title: string;
  content: string;
  category: Category;
  attachReminder: boolean;
  dueTimestamp?: number;
}

export interface VoiceIntentDraft {
  intent: VoiceAssistantIntent;
  confidence: number;
  engineUsed: 'gemini' | 'local';
  rawTranscript: string;
  needsMoreInfo: boolean;
  missingFields: string[];
  followUpQuestion: string;
  quickOptions: VoiceQuickOption[];
  reminder: VoiceReminderDraftData;
  location: VoiceLocationDraftData;
  occasion: VoiceOccasionDraftData;
  idea: VoiceIdeaDraftData;
}

export interface VoiceConversationTurn {
  role: 'user' | 'assistant';
  text: string;
}

const JALALI_MONTH_NAMES: Array<{ month: number; patterns: string[] }> = [
  { month: 1, patterns: ['فروردین', 'فروردين'] },
  { month: 2, patterns: ['اردیبهشت', 'ارديبهشت'] },
  { month: 3, patterns: ['خرداد'] },
  { month: 4, patterns: ['تیر', 'تير'] },
  { month: 5, patterns: ['مرداد', 'امرداد'] },
  { month: 6, patterns: ['شهریور', 'شهريور'] },
  { month: 7, patterns: ['مهر'] },
  { month: 8, patterns: ['آبان', 'ابان'] },
  { month: 9, patterns: ['آذر', 'اذر'] },
  { month: 10, patterns: ['دی', 'دي'] },
  { month: 11, patterns: ['بهمن'] },
  { month: 12, patterns: ['اسفند'] },
];

const GREGORIAN_MONTH_NAMES: Array<{ month: number; patterns: string[] }> = [
  { month: 1, patterns: ['january', 'jan', 'ژانویه'] },
  { month: 2, patterns: ['february', 'feb', 'فوریه'] },
  { month: 3, patterns: ['march', 'mar', 'مارس'] },
  { month: 4, patterns: ['april', 'apr', 'آوریل'] },
  { month: 5, patterns: ['may', 'مه'] },
  { month: 6, patterns: ['june', 'jun', 'ژوئن'] },
  { month: 7, patterns: ['july', 'jul', 'ژوئیه'] },
  { month: 8, patterns: ['august', 'aug', 'اوت'] },
  { month: 9, patterns: ['september', 'sep', 'sept', 'سپتامبر'] },
  { month: 10, patterns: ['october', 'oct', 'اکتبر'] },
  { month: 11, patterns: ['november', 'nov', 'نوامبر'] },
  { month: 12, patterns: ['december', 'dec', 'دسامبر'] },
];

const PERSIAN_NUMBER_WORDS: Record<string, number> = {
  'صفر': 0,
  'یک': 1,
  'یه': 1,
  'یکم': 1,
  'اول': 1,
  'دو': 2,
  'دوم': 2,
  'سه': 3,
  'سوم': 3,
  'چهار': 4,
  'چهارم': 4,
  'پنج': 5,
  'پنجم': 5,
  'شش': 6,
  'شیش': 6,
  'ششم': 6,
  'شیشم': 6,
  'هفت': 7,
  'هفتم': 7,
  'هشت': 8,
  'هشتم': 8,
  'نه': 9,
  'نهم': 9,
  'ده': 10,
  'دهم': 10,
  'یازده': 11,
  'یازدهم': 11,
  'دوازده': 12,
  'دوازدهم': 12,
  'سیزده': 13,
  'سیزدهم': 13,
  'چهارده': 14,
  'چهاردهم': 14,
  'پانزده': 15,
  'پونزده': 15,
  'پانزدهم': 15,
  'پونزدهم': 15,
  'شانزده': 16,
  'شونزده': 16,
  'شانزدهم': 16,
  'هفده': 17,
  'هفدهم': 17,
  'هجده': 18,
  'هجدهم': 18,
  'نوزده': 19,
  'نوزدهم': 19,
  'بیست': 20,
  'بیستم': 20,
  'سی': 30,
  'سی‌ام': 30,
  'سی ام': 30,
  'چهل': 40,
  'پنجاه': 50,
  'شصت': 60,
  'هفتاد': 70,
  'هشتاد': 80,
  'نود': 90,
};

export function normalizeVoiceText(raw: string): string {
  const persianDigits = '۰۱۲۳۴۵۶۷۸۹';
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  let out = raw || '';
  for (let i = 0; i < 10; i++) {
    out = out.replace(new RegExp(persianDigits[i], 'g'), String(i));
    out = out.replace(new RegExp(arabicDigits[i], 'g'), String(i));
  }
  out = out
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/أ|إ/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}

/**
 * Replaces spoken Persian compound number phrases (e.g. "بیست و پنج", "پونزده", "ده") with ASCII digits
 * while leaving common verbs/context intact.
 */
function replaceSpokenPersianNumbers(text: string): string {
  let out = text;

  // Compound 21..59 e.g. "بیست و پنج", "سی و یک", "چهل و پنج"
  const tensWords = ['بیست', 'سی', 'چهل', 'پنجاه'];
  const onesWords = Object.keys(PERSIAN_NUMBER_WORDS).filter((k) => PERSIAN_NUMBER_WORDS[k] >= 1 && PERSIAN_NUMBER_WORDS[k] <= 9);
  for (const t of tensWords) {
    const tVal = PERSIAN_NUMBER_WORDS[t];
    for (const o of onesWords) {
      const oVal = PERSIAN_NUMBER_WORDS[o];
      const compoundRegex = new RegExp(`(^|\\s)${t}\\s*و\\s*${o}(?=$|\\s|[،,.!؟])`, 'g');
      out = out.replace(compoundRegex, `$1${tVal + oVal}`);
    }
  }

  // Single number words sorted longest-first
  const singleKeys = Object.keys(PERSIAN_NUMBER_WORDS).sort((a, b) => b.length - a.length);
  for (const word of singleKeys) {
    // Avoid turning "یه" before nouns like "یه ایده" or "یه یادآور" into "1" unless followed by time/unit words
    if (word === 'یه' || word === 'یک') {
      const unitRegex = new RegExp(
        `(^|\\s)${word}(?=\\s+(?:دقیقه|ساعت|ربع|روز|هفته|ماه|سال|شبه|فروردین|اردیبهشت|خرداد|تیر|مرداد|شهریور|مهر|آبان|آذر|دی|بهمن|اسفند|minute|hour|day))`,
        'g'
      );
      out = out.replace(unitRegex, `$1${PERSIAN_NUMBER_WORDS[word]}`);
      continue;
    }
    // Avoid converting standalone "نه" ("no") unless preceded by "ساعت" or followed by time/month cues
    if (word === 'نه') {
      out = out.replace(/(ساعت\s+)نه(?=$|\s|[،,.!؟])/g, '$19');
      out = out.replace(
        /(^|\s)نه(?=\s+(?:صبح|شب|بعدازظهر|عصر|و\s*نیم|و\s*ربع|دقیقه|فروردین|اردیبهشت|خرداد|تیر|مرداد|شهریور|مهر|آبان|آذر|دی|بهمن|اسفند))/g,
        '$19'
      );
      continue;
    }
    if (word === 'دی') {
      // Only convert month "دی" inside month lookup, NOT into number!
      continue;
    }
    const wordRegex = new RegExp(`(^|\\s)${word}(?=$|\\s|[،,.!؟:])`, 'g');
    out = out.replace(wordRegex, `$1${PERSIAN_NUMBER_WORDS[word]}`);
  }

  return out.replace(/\s+/g, ' ').trim();
}

export function computeTimestampFromDateParts(
  calendar: 'jalali' | 'gregorian',
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): number {
  const safeHour = Math.max(0, Math.min(23, Math.floor(hour)));
  const safeMinute = Math.max(0, Math.min(59, Math.floor(minute)));
  if (calendar === 'gregorian') {
    return new Date(year, month - 1, day, safeHour, safeMinute, 0, 0).getTime();
  }
  const [gy, gm, gd] = jalaliToGregorian(year, month, day);
  return new Date(gy, gm - 1, gd, safeHour, safeMinute, 0, 0).getTime();
}

function normalizePlaceToken(s: string): string {
  return normalizeVoiceText(s)
    .toLowerCase()
    .replace(/خونه/g, 'خانه')
    .replace(/منزل/g, 'خانه')
    .replace(/دفتر کار/g, 'دفتر')
    .replace(/محل کار/g, 'شرکت')
    .trim();
}

export function matchSavedLocationFromText(
  normalizedText: string,
  savedLocations: SavedLocation[]
): SavedLocation | null {
  if (!savedLocations || savedLocations.length === 0) return null;
  const hay = normalizePlaceToken(normalizedText);
  let bestLoc: SavedLocation | null = null;
  let bestScore = 0;

  for (const loc of savedLocations) {
    if (!loc.title || loc.deletedAt) continue;
    const target = normalizePlaceToken(loc.title);
    if (!target || target.length < 2) continue;

    if (hay.includes(target)) {
      const score = target.length + 20;
      if (score > bestScore) {
        bestScore = score;
        bestLoc = loc;
      }
      continue;
    }

    // Token overlap check (for multi-word place names like "داروخانه شبانه روزی")
    const targetWords = target.split(' ').filter((w) => w.length >= 2);
    if (targetWords.length > 0) {
      let hits = 0;
      for (const w of targetWords) {
        if (hay.includes(w)) hits++;
      }
      const ratio = hits / targetWords.length;
      if (hits > 0 && ratio >= 0.5) {
        const score = hits * 8 + ratio * 10;
        if (score > bestScore) {
          bestScore = score;
          bestLoc = loc;
        }
      }
    }
  }

  return bestLoc;
}

interface ParsedDateTimeResult {
  hasExplicitDateTime: boolean;
  dueTimestamp: number;
  calendar: 'jalali' | 'gregorian';
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  matchedSnippets: string[];
}

function parseDateTimeExpression(
  rawNormalized: string,
  language: 'fa' | 'en',
  nowMs: number
): ParsedDateTimeResult {
  const numText = replaceSpokenPersianNumbers(rawNormalized);
  const lower = numText.toLowerCase();
  const matchedSnippets: string[] = [];

  const defaultTime = nowMs + 15 * 60 * 1000;
  const cal: 'jalali' | 'gregorian' = language === 'en' ? 'gregorian' : 'jalali';

  const getCalParts = (ts: number) => {
    if (cal === 'gregorian') {
      const d = new Date(ts);
      return {
        year: d.getFullYear(),
        month: d.getMonth() + 1,
        day: d.getDate(),
        hour: d.getHours(),
        minute: d.getMinutes(),
      };
    }
    const j = getJalaliComponents(ts);
    return { year: j.year, month: j.month, day: j.day, hour: j.hour, minute: j.minute };
  };

  // 1. Check relative offsets ("15 دقیقه دیگه", "نیم ساعت دیگه", "یک ربع دیگه", "2 ساعت بعد", "in 20 minutes")
  let relativeMinutes: number | null = null;
  if (/یک\s+ربع\s*(?:دیگه|دیگر|بعد)|ربع\s+ساعت\s*(?:دیگه|دیگر|بعد)|quarter\s+hour/i.test(lower)) {
    relativeMinutes = 15;
    matchedSnippets.push('ربع ساعت دیگه');
  } else if (/نیم\s*ساعت\s*(?:دیگه|دیگر|بعد)|half\s*(?:an\s*)?hour/i.test(lower)) {
    relativeMinutes = 30;
    matchedSnippets.push('نیم ساعت دیگه');
  } else {
    const relHourMin = lower.match(/(\d+)\s*(?:ساعت|hours?|hrs?)\s*و\s*(?:نیم|(\d+)\s*(?:دقیقه|mins?|minutes?))\s*(?:دیگه|دیگر|بعد)?/);
    if (relHourMin) {
      const h = parseInt(relHourMin[1], 10);
      const m = relHourMin[2] ? parseInt(relHourMin[2], 10) : 30;
      relativeMinutes = h * 60 + m;
      matchedSnippets.push(relHourMin[0]);
    } else {
      const relMatch = lower.match(/(?:in\s+)?(\d+)\s*(دقیقه|مین|ساعت|روز|minutes?|mins?|hours?|hrs?|days?)\s*(?:دیگه|دیگر|بعد)?/i);
      if (relMatch) {
        const qty = parseInt(relMatch[1], 10);
        const unit = relMatch[2].toLowerCase();
        // Ensure "ساعت 10" isn't confused with "10 ساعت دیگه" (unit must precede دیگه/بعد or follow "in")
        const hasRelativeCue = /(?:دیگه|دیگر|بعد|in\s+\d+)/i.test(relMatch[0]);
        if (hasRelativeCue && qty > 0 && qty <= 1000) {
          if (unit.startsWith('دقیقه') || unit.startsWith('مین') || unit.startsWith('min')) {
            relativeMinutes = qty;
          } else if (unit.startsWith('ساعت') || unit.startsWith('hour') || unit.startsWith('hr')) {
            relativeMinutes = qty * 60;
          } else if (unit.startsWith('روز') || unit.startsWith('day')) {
            relativeMinutes = qty * 24 * 60;
          }
          if (relativeMinutes !== null) matchedSnippets.push(relMatch[0]);
        }
      }
    }
  }

  if (relativeMinutes !== null) {
    const targetTs = nowMs + relativeMinutes * 60 * 1000;
    const p = getCalParts(targetTs);
    return {
      hasExplicitDateTime: true,
      dueTimestamp: targetTs,
      calendar: cal,
      year: p.year,
      month: p.month,
      day: p.day,
      hour: p.hour,
      minute: p.minute,
      matchedSnippets,
    };
  }

  // 2. Determine date offset or explicit month/day
  let hasExplicitDate = false;
  let dayOffset = 0;
  if (/پس\s*فردا|day after tomorrow/i.test(lower)) {
    dayOffset = 2;
    hasExplicitDate = true;
    matchedSnippets.push('پس فردا');
  } else if (/فردا|tomorrow/i.test(lower)) {
    dayOffset = 1;
    hasExplicitDate = true;
    matchedSnippets.push('فردا');
  } else if (/امروز|امشب|today|tonight/i.test(lower)) {
    dayOffset = 0;
    hasExplicitDate = true;
    matchedSnippets.push('امروز');
  } else {
    // Persian weekdays
    const persianWeekdays: Array<{ dayIdx: number; label: string }> = [
      { dayIdx: 6, label: 'شنبه' },
      { dayIdx: 0, label: 'یکشنبه' },
      { dayIdx: 1, label: 'دوشنبه' },
      { dayIdx: 2, label: 'سه شنبه' },
      { dayIdx: 3, label: 'چهارشنبه' },
      { dayIdx: 4, label: 'پنجشنبه' },
      { dayIdx: 5, label: 'جمعه' },
    ];
    // Sort longer weekday names first so یکشنبه matches before شنبه!
    for (const wd of [...persianWeekdays].sort((a, b) => b.label.length - a.label.length)) {
      if (lower.includes(wd.label)) {
        const curDay = new Date(nowMs).getDay();
        let diff = wd.dayIdx - curDay;
        if (diff <= 0) diff += 7;
        dayOffset = diff;
        hasExplicitDate = true;
        matchedSnippets.push(wd.label);
        break;
      }
    }
  }

  const baseTs = nowMs + dayOffset * 24 * 60 * 60 * 1000;
  const baseParts = getCalParts(baseTs);
  let targetYear = baseParts.year;
  let targetMonth = baseParts.month;
  let targetDay = baseParts.day;

  // Check explicit Jalali or Gregorian month + day (e.g. "25 اردیبهشت" or "15 مهر")
  if (cal === 'jalali') {
    for (const jm of JALALI_MONTH_NAMES) {
      for (const pat of jm.patterns) {
        const re = new RegExp(`(\\d{1,2})\\s*(?:م\\s*)?${pat}(?:\\s*ماه)?(?:\\s*(\\d{4}))?`, 'i');
        const m = lower.match(re);
        if (m) {
          targetMonth = jm.month;
          targetDay = Math.max(1, Math.min(31, parseInt(m[1], 10)));
          if (m[2]) targetYear = parseInt(m[2], 10);
          else if (
            targetMonth < baseParts.month ||
            (targetMonth === baseParts.month && targetDay < baseParts.day)
          ) {
            targetYear = baseParts.year + 1;
          }
          hasExplicitDate = true;
          matchedSnippets.push(m[0]);
          break;
        }
      }
      if (matchedSnippets.length > 0 && targetMonth === jm.month) break;
    }
  } else {
    for (const gm of GREGORIAN_MONTH_NAMES) {
      for (const pat of gm.patterns) {
        const re1 = new RegExp(`\\b${pat}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?\\b`, 'i');
        const re2 = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${pat}(?:,?\\s*(\\d{4}))?\\b`, 'i');
        const m = lower.match(re1) || lower.match(re2);
        if (m) {
          targetMonth = gm.month;
          targetDay = Math.max(1, Math.min(31, parseInt(m[1], 10)));
          if (m[2]) targetYear = parseInt(m[2], 10);
          hasExplicitDate = true;
          matchedSnippets.push(m[0]);
          break;
        }
      }
      if (hasExplicitDate && targetMonth === gm.month) break;
    }
  }

  // 3. Extract explicit clock time ("18:30", "ساعت 10 صبح", "ساعت 3 و نیم بعدازظهر", "at 5 pm")
  let hasExplicitTime = false;
  let parsedHour = 9;
  let parsedMinute = 0;

  const colonTime = lower.match(/(?:ساعت|at)?\s*(\d{1,2})\s*:\s*(\d{2})\s*(صبح|عصر|شب|بعدازظهر|بعد از ظهر|am|pm)?/i);
  if (colonTime) {
    let h = parseInt(colonTime[1], 10);
    const m = parseInt(colonTime[2], 10);
    const period = (colonTime[3] || '').toLowerCase();
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      if ((period === 'عصر' || period === 'شب' || period.includes('بعدازظهر') || period.includes('بعد از ظهر') || period === 'pm') && h >= 1 && h <= 11) {
        h += 12;
      } else if ((period === 'صبح' || period === 'am') && h === 12) {
        h = 0;
      }
      parsedHour = h;
      parsedMinute = m;
      hasExplicitTime = true;
      matchedSnippets.push(colonTime[0]);
    }
  } else {
    const persianClock = lower.match(
      /(?:ساعت|حدود|راس|at)\s*(\d{1,2})(?:\s*و\s*(نیم|ربع|(\d{1,2})(?:\s*دقیقه)?))?\s*(صبح|ظهر|عصر|شب|بامداد|بعدازظهر|بعد از ظهر|am|pm)?/i
    );
    if (persianClock) {
      let h = parseInt(persianClock[1], 10);
      let m = 0;
      if (persianClock[2]) {
        if (persianClock[2].startsWith('نیم')) m = 30;
        else if (persianClock[2].startsWith('ربع')) m = 15;
        else if (persianClock[3]) m = Math.min(59, parseInt(persianClock[3], 10));
      }
      const period = (persianClock[4] || '').toLowerCase();
      if (h >= 0 && h <= 23) {
        if (
          (period === 'عصر' ||
            period === 'شب' ||
            period.includes('بعدازظهر') ||
            period.includes('بعد از ظهر') ||
            period === 'pm') &&
          h >= 1 &&
          h <= 11
        ) {
          h += 12;
        } else if ((period === 'صبح' || period === 'بامداد' || period === 'am') && h === 12) {
          h = 0;
        } else if (/امشب|tonight/.test(lower) && h >= 1 && h <= 11 && !period) {
          h += 12;
        }
        parsedHour = h;
        parsedMinute = m;
        hasExplicitTime = true;
        matchedSnippets.push(persianClock[0]);
      }
    } else if (/صبح|morning/i.test(lower) && hasExplicitDate) {
      parsedHour = 9;
      parsedMinute = 0;
      hasExplicitTime = true;
      matchedSnippets.push('صبح');
    } else if (/ظهر|noon/i.test(lower) && hasExplicitDate) {
      parsedHour = 13;
      parsedMinute = 0;
      hasExplicitTime = true;
      matchedSnippets.push('ظهر');
    } else if (/عصر|evening|afternoon/i.test(lower) && hasExplicitDate) {
      parsedHour = 18;
      parsedMinute = 0;
      hasExplicitTime = true;
      matchedSnippets.push('عصر');
    } else if (/شب|امشب|night|tonight/i.test(lower)) {
      parsedHour = 21;
      parsedMinute = 0;
      hasExplicitTime = true;
      hasExplicitDate = true;
      matchedSnippets.push('شب');
    }
  }

  if (!hasExplicitDate && !hasExplicitTime) {
    const def = getCalParts(defaultTime);
    return {
      hasExplicitDateTime: false,
      dueTimestamp: defaultTime,
      calendar: cal,
      year: def.year,
      month: def.month,
      day: def.day,
      hour: def.hour,
      minute: def.minute,
      matchedSnippets,
    };
  }

  // If user gave a time today that already passed (without explicit date), roll to tomorrow
  let candidateTs = computeTimestampFromDateParts(cal, targetYear, targetMonth, targetDay, parsedHour, parsedMinute);
  if (!hasExplicitDate && hasExplicitTime && candidateTs <= nowMs + 30000) {
    const tomorrowParts = getCalParts(nowMs + 24 * 60 * 60 * 1000);
    targetYear = tomorrowParts.year;
    targetMonth = tomorrowParts.month;
    targetDay = tomorrowParts.day;
    candidateTs = computeTimestampFromDateParts(cal, targetYear, targetMonth, targetDay, parsedHour, parsedMinute);
  }

  return {
    hasExplicitDateTime: true,
    dueTimestamp: candidateTs,
    calendar: cal,
    year: targetYear,
    month: targetMonth,
    day: targetDay,
    hour: parsedHour,
    minute: parsedMinute,
    matchedSnippets,
  };
}

function detectCategory(text: string): Category {
  const t = text.toLowerCase();
  if (/کار|شرکت|جلسه|پروژه|اداره|بانک|فاکتور|مشتری|همکار|دفتر|ایمیل|گزارش|work|meeting|office|project|client/.test(t)) {
    return 'work';
  }
  if (/خانواده|مامان|مادر|بابا|پدر|همسر|بچه|فرزند|خانه|خونه|خواهر|برادر|مهمانی|عروسی|خرید خانه|family|mom|dad|home/.test(t)) {
    return 'family';
  }
  return 'other';
}

function detectRecurrence(text: string): RecurrenceType {
  const t = text.toLowerCase();
  if (/هر\s*روز|روزانه|daily|every\s*day/.test(t)) return 'daily';
  if (/هر\s*هفته|هفتگی|weekly|every\s*week/.test(t)) return 'weekly';
  if (/هر\s*ماه|ماهانه|monthly|every\s*month/.test(t)) return 'monthly';
  if (/هر\s*ساعت|ساعتی|hourly|every\s*hour/.test(t)) return 'hourly';
  return 'none';
}

function extractRadiusMeters(text: string): number {
  const numText = replaceSpokenPersianNumbers(text);
  const kmMatch = numText.match(/(\d+(?:\.\d+)?)\s*(?:کیلومتر|km)/i);
  if (kmMatch) {
    return Math.max(50, Math.min(5000, Math.round(parseFloat(kmMatch[1]) * 1000)));
  }
  const mMatch = numText.match(/(\d+)\s*(?:متر|meters?|m\b)/i);
  if (mMatch) {
    return Math.max(30, Math.min(5000, parseInt(mMatch[1], 10)));
  }
  return 150;
}

function cleanReminderTitle(rawNormalized: string, snippets: string[], matchedLocTitle?: string): string {
  let out = replaceSpokenPersianNumbers(rawNormalized);
  for (const s of snippets) {
    if (s) out = out.replace(s, ' ');
  }
  if (matchedLocTitle) {
    const cleanLoc = normalizeVoiceText(matchedLocTitle);
    out = out.replace(new RegExp(cleanLoc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
  }
  out = out
    .replace(
      /\b(لطفاً|لطفا|بی زحمت|میشه|میخواستم|می خواستم|یادم بنداز|یادآوری کن|یادآور ثبت کن|یادآور بذار|بهم بگو|بهم یادآوری کن|بهم خبر بده|خبرم کن|آلارم بذار|ثبت کن|ذخیره کن|تنظیم کن|برام|که|وقتی رسیدم|وقتی نزدیک شدم|نزدیک|رسیدم به|رسیدم|موقع ورود به|موقع خروج از|خارج شدم|وارد شدم|remind me to|remind me|set an alarm to|alarm for)\b/gi,
      ' '
    )
    .replace(/(^|\s)(که|رو|را|به|از|تو|توی|در)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return out || rawNormalized.trim();
}

function parseOccasionFromText(rawNormalized: string, language: 'fa' | 'en', nowMs: number): {
  matched: boolean;
  data: VoiceOccasionDraftData;
  hasDate: boolean;
} {
  const numText = replaceSpokenPersianNumbers(rawNormalized);
  const lower = numText.toLowerCase();
  const cal: 'jalali' | 'gregorian' = language === 'en' ? 'gregorian' : 'jalali';

  let type: OccasionType = 'custom';
  let typeScore = 0;
  if (/تولد|birthday/i.test(lower)) {
    type = 'birthday';
    typeScore = 3;
  } else if (/سالگرد\s*ازدواج|عروسی|wedding\s*anniversary/i.test(lower)) {
    type = 'wedding';
    typeScore = 3;
  } else if (/سالگرد\s*آشنایی|آشنایی|دوستی|dating|relationship/i.test(lower)) {
    type = 'dating';
    typeScore = 3;
  } else if (/فوت|درگذشت|رحلت|وفات|سالگرد\s*(?:مادر|پدر|مادربزرگ|پدربزرگ)|memorial/i.test(lower)) {
    type = 'memorial';
    typeScore = 3;
  } else if (/سالگرد|مناسبت|روز\s*(?:مادر|پدر|معلم|زن|مرد)|anniversary|occasion/i.test(lower)) {
    type = /کار|همکار|تاسیس|شرکت|work/.test(lower) ? 'work' : 'family';
    typeScore = 2;
  }

  let solarMonth: number | undefined;
  let solarDay: number | undefined;
  let solarYear: number | undefined;

  if (cal === 'jalali') {
    for (const jm of JALALI_MONTH_NAMES) {
      for (const pat of jm.patterns) {
        const re = new RegExp(`(\\d{1,2})\\s*(?:م\\s*)?${pat}(?:\\s*ماه)?(?:\\s*(?:سال\\s*)?(\\d{4}))?`, 'i');
        const m = lower.match(re);
        if (m) {
          solarMonth = jm.month;
          solarDay = Math.max(1, Math.min(31, parseInt(m[1], 10)));
          if (m[2]) solarYear = parseInt(m[2], 10);
          break;
        }
      }
      if (solarMonth) break;
    }
  } else {
    for (const gm of GREGORIAN_MONTH_NAMES) {
      for (const pat of gm.patterns) {
        const re1 = new RegExp(`\\b${pat}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?\\b`, 'i');
        const re2 = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${pat}(?:,?\\s*(\\d{4}))?\\b`, 'i');
        const m = lower.match(re1) || lower.match(re2);
        if (m) {
          solarMonth = gm.month;
          solarDay = Math.max(1, Math.min(31, parseInt(m[1], 10)));
          if (m[2]) solarYear = parseInt(m[2], 10);
          break;
        }
      }
      if (solarMonth) break;
    }
  }

  // Birth/start year e.g. "متولد 1375" or "سال 1398"
  if (!solarYear) {
    const yrMatch = lower.match(/(?:متولد|سال|born(?:\s+in)?|year)\s*(\d{4})/i);
    if (yrMatch) {
      solarYear = parseInt(yrMatch[1], 10);
    }
  }

  // Extract person name cleanly
  let personName = '';
  const nameMatchFa = rawNormalized.match(
    /(?:تولد|سالگرد\s*(?:ازدواج|آشنایی|فوت|درگذشت)?|درگذشت|فوت)\s+([^\d]+?)(?=\s+(?:در|تو|توی|به|روز|تاریخ|ماه|سال|متولد|بیست|سی|ده|یک|دو|سه|چهار|پنج|شش|هفت|هشت|نه|یازده|دوازده|سیزده|چهارده|پانزده|پونزده|شانزده|هفده|هجده|نوزده|فروردین|اردیبهشت|خرداد|تیر|مرداد|شهریور|مهر|آبان|آذر|دی|بهمن|اسفند|رو|را|ثبت|ذخیره|هست|است|$))/i
  );
  if (nameMatchFa && nameMatchFa[1]) {
    personName = nameMatchFa[1]
      .replace(/(?:رو|را|عزیز|جان)$/g, '')
      .trim();
  } else {
    const nameMatchEn = rawNormalized.match(/([A-Za-z]+)(?:'s)?\s+(?:birthday|anniversary|memorial)/i);
    if (nameMatchEn && nameMatchEn[1]) {
      personName = nameMatchEn[1].trim();
    }
  }

  // Notify days before
  let notifyDaysBefore = 1;
  if (/همان\s*روز|همون\s*روز|on\s*the\s*day/i.test(lower)) notifyDaysBefore = 0;
  else if (/هفته\s*قبل|7\s*روز\s*قبل|week\s*before/i.test(lower)) notifyDaysBefore = 7;
  else {
    const daysMatch = lower.match(/(\d+)\s*روز\s*قبل/);
    if (daysMatch) {
      notifyDaysBefore = Math.max(0, Math.min(30, parseInt(daysMatch[1], 10)));
    }
  }

  const dt = parseDateTimeExpression(rawNormalized, language, nowMs);
  const notifyHour = /ساعت|:/.test(lower) ? dt.hour : 9;
  const notifyMinute = /ساعت|:/.test(lower) ? dt.minute : 0;

  let title = '';
  if (type === 'birthday') {
    title = personName ? (language === 'en' ? `${personName}'s Birthday` : `تولد ${personName}`) : (language === 'en' ? 'Birthday' : 'تولد');
  } else if (type === 'wedding') {
    title = personName
      ? language === 'en'
        ? `Wedding Anniversary (${personName})`
        : `سالگرد ازدواج ${personName}`
      : language === 'en'
      ? 'Wedding Anniversary'
      : 'سالگرد ازدواج';
  } else if (type === 'dating') {
    title = personName
      ? language === 'en'
        ? `Anniversary (${personName})`
        : `سالگرد آشنایی ${personName}`
      : language === 'en'
      ? 'Relationship Anniversary'
      : 'سالگرد آشنایی';
  } else if (type === 'memorial') {
    title = personName ? (language === 'en' ? `Memorial (${personName})` : `سالگرد درگذشت ${personName}`) : (language === 'en' ? 'Memorial' : 'سالگرد درگذشت');
  } else {
    title = rawNormalized
      .replace(/(?:مناسبت|ثبت کن|ذخیره کن|رو|را)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || (language === 'en' ? 'Occasion' : 'مناسبت');
  }

  return {
    matched: typeScore >= 2,
    hasDate: Boolean(solarMonth && solarDay),
    data: {
      title,
      personName,
      type,
      calendar: cal,
      solarMonth,
      solarDay,
      solarYear,
      notifyDaysBefore,
      notifyHour,
      notifyMinute,
      customNote: '',
      alsoCreateReminder: /آلارم|یادآور|هشدار/.test(lower),
    },
  };
}

function parseLocationSaveFromText(rawNormalized: string, language: 'fa' | 'en'): {
  matched: boolean;
  data: VoiceLocationDraftData;
  hasTitle: boolean;
} {
  const lower = normalizeVoiceText(rawNormalized).toLowerCase();
  const isSavePlaceCue =
    /(?:اینجا|این\s*مکان|این\s*نقطه|موقعیت\s*فعلی|مکان\s*فعلی|لوکیشن\s*اینجا|مکان\s*جدید|this\s*place|current\s*location|save\s*(?:this\s*)?(?:place|location))/i.test(
      lower
    ) ||
    (/(?:مکان|لوکیشن|آدرس|جای)/i.test(lower) &&
      /(?:ثبت|ذخیره|سیو|save|store)/i.test(lower) &&
      !/(?:یادم بنداز|یادآوری|خبر بده|بگو)/i.test(lower));

  // Extract explicit place name ("به اسم X", "به نام X", "با عنوان X", "named X", "as X")
  let title = '';
  const nameMatchFa = rawNormalized.match(/(?:به\s*اسم|به\s*نام|با\s*اسم|با\s*نام|با\s*عنوان|اسمش\s*رو\s*بذار|اسمش)\s+(.+?)(?=\s+(?:ثبت|ذخیره|سیو|کن|باشع|باشه|با\s*شعاع|شعاع|هشدار|$))/i);
  if (nameMatchFa && nameMatchFa[1]) {
    title = nameMatchFa[1].replace(/(?:رو|را|بذار|کن)$/g, '').trim();
  } else {
    const nameMatchEn = rawNormalized.match(/(?:as|named|called)\s+(.+?)(?=\s+(?:with|radius|$))/i);
    if (nameMatchEn && nameMatchEn[1]) {
      title = nameMatchEn[1].trim();
    }
  }

  // Fallback cleaning if user says e.g. "ثبت مکان داروخانه رازی"
  if (!title && isSavePlaceCue) {
    const stripped = rawNormalized
      .replace(
        /(?:لطفاً|لطفا|اینجا|این\s*مکان|این\s*نقطه|موقعیت\s*فعلی|مکان\s*فعلی|لوکیشن|مکان|رو|را|به\s*اسم|به\s*نام|با\s*عنوان|ثبت\s*کن|ذخیره\s*کن|ثبت|ذخیره|سیو|save\s*this\s*place|save\s*location|current\s*location|here)/gi,
        ' '
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped.length >= 2 && stripped.length <= 60) {
      title = stripped;
    }
  }

  const enableGeofence = /(?:هشدار|اعلام|ورود|خروج|نزدیک|شعاع|متر|حصار|geofence|alert|notify|radius)/i.test(lower);
  const triggerOn: GeofenceTriggerType = /(?:خروج|خارج|رفتم بیرون|exit|leave)/i.test(lower) ? 'exit' : 'enter';
  const radius = extractRadiusMeters(rawNormalized);

  return {
    matched: isSavePlaceCue,
    hasTitle: title.length >= 2,
    data: {
      title: title || (language === 'en' ? '' : ''),
      description: '',
      useCurrentGps: true,
      enableGeofence,
      triggerOn,
      radius,
      alsoCreateReminder: /یادآور/.test(lower),
    },
  };
}

export function buildMissingFieldsAndQuestions(
  draft: VoiceIntentDraft,
  language: 'fa' | 'en',
  savedLocations: SavedLocation[]
): VoiceIntentDraft {
  const isEn = language === 'en';
  const missing: string[] = [];
  let question = '';
  const quickOptions: VoiceQuickOption[] = [];

  if (draft.intent === 'unknown') {
    missing.push('intent');
    question = isEn
      ? 'Which type should I save this as?'
      : 'این مورد را در کدام بخش ثبت کنم؟';
    quickOptions.push(
      { id: 'set_rem', label: isEn ? 'Reminder' : 'یادآور', patch: { intent: 'reminder' } },
      { id: 'set_idea', label: isEn ? 'Idea' : 'ایده', patch: { intent: 'idea' } },
      { id: 'set_occ', label: isEn ? 'Occasion' : 'مناسبت', patch: { intent: 'occasion' } },
      { id: 'set_loc', label: isEn ? 'Place' : 'مکان', patch: { intent: 'location' } }
    );
  } else if (draft.intent === 'reminder') {
    if (!draft.reminder.title.trim()) {
      missing.push('title');
      question = isEn ? 'What should I remind you about?' : 'عنوان یادآور چه باشد؟';
    } else if (!draft.reminder.hasExplicitDateTime && !draft.reminder.matchedSavedLocationId) {
      missing.push('time_or_location');
      question = isEn
        ? 'When or at which saved place should I remind you?'
        : 'این یادآور برای چه زمانی یا کدام مکان تنظیم شود؟';
      quickOptions.push(
        { id: 'q_15m', label: isEn ? 'In 15 min' : '۱۵ دقیقه دیگر', patch: { relativeMinutesFromNow: 15 } },
        { id: 'q_1h', label: isEn ? 'In 1 hour' : '۱ ساعت دیگر', patch: { relativeMinutesFromNow: 60 } },
        { id: 'q_18', label: isEn ? 'Today 18:00' : 'امروز ۱۸:۰۰', patch: { setTodayHour: 18, setTodayMinute: 0 } },
        { id: 'q_tmrw', label: isEn ? 'Tomorrow 09:00' : 'فردا ۰۹:۰۰', patch: { setTomorrowHour: 9, setTomorrowMinute: 0 } }
      );
      savedLocations
        .filter((l) => !l.deletedAt)
        .slice(0, 3)
        .forEach((loc) => {
          quickOptions.push({
            id: `loc_${loc.id}`,
            label: isEn ? `Near ${loc.title}` : `نزدیک ${loc.title}`,
            patch: { savedLocationId: loc.id, savedLocationTitle: loc.title, triggerOn: 'enter' },
          });
        });
    }
  } else if (draft.intent === 'location') {
    if (!draft.location.title.trim()) {
      missing.push('location_title');
      question = isEn
        ? 'What name should I save this location under?'
        : 'این مکان با چه نامی ذخیره شود؟';
      quickOptions.push(
        { id: 'loc_home', label: isEn ? 'Home' : 'خانه', replyText: isEn ? 'Home' : 'خانه' },
        { id: 'loc_work', label: isEn ? 'Office' : 'محل کار', replyText: isEn ? 'Office' : 'محل کار' },
        { id: 'loc_park', label: isEn ? 'Parking' : 'پارکینگ', replyText: isEn ? 'Parking' : 'پارکینگ' }
      );
    } else if (draft.location.latitude == null || draft.location.longitude == null) {
      missing.push('gps_coordinates');
      question = isEn
        ? 'Fetching your current GPS coordinates for this place...'
        : 'برای ثبت دقیق این مکان، موقعیت GPS فعلی دریافت شود:';
      quickOptions.push({
        id: 'fetch_gps',
        label: isEn ? 'Get Current GPS' : 'دریافت موقعیت GPS فعلی',
        patch: { useCurrentGps: true },
      });
    }
  } else if (draft.intent === 'occasion') {
    if (!draft.occasion.solarMonth || !draft.occasion.solarDay) {
      missing.push('occasion_date');
      question = isEn
        ? 'Which month and day is this occasion on?'
        : 'تاریخ دقیق این مناسبت کدام روز و ماه است؟ (مثلاً ۲۵ اردیبهشت)';
    } else if (!draft.occasion.title.trim()) {
      missing.push('title');
      question = isEn ? 'What is the title of this occasion?' : 'عنوان مناسبت چه باشد؟';
    }
  } else if (draft.intent === 'idea') {
    if (!draft.idea.title.trim() && !draft.idea.content.trim()) {
      missing.push('title');
      question = isEn ? 'What is your idea?' : 'متن یا عنوان ایده شما چیست؟';
    }
  }

  return {
    ...draft,
    missingFields: missing,
    needsMoreInfo: missing.length > 0,
    followUpQuestion: question,
    quickOptions,
  };
}

export function analyzeVoiceTranscriptLocal(
  transcript: string,
  options: {
    language: 'fa' | 'en';
    savedLocations: SavedLocation[];
    nowMs?: number;
  }
): VoiceIntentDraft {
  const nowMs = options.nowMs || Date.now();
  const language = options.language;
  const rawNormalized = normalizeVoiceText(transcript);
  const lower = rawNormalized.toLowerCase();
  const cal: 'jalali' | 'gregorian' = language === 'en' ? 'gregorian' : 'jalali';
  const defaultDt = parseDateTimeExpression(rawNormalized, language, nowMs);

  const occ = parseOccasionFromText(rawNormalized, language, nowMs);
  const locSave = parseLocationSaveFromText(rawNormalized, language);
  const matchedLoc = matchSavedLocationFromText(rawNormalized, options.savedLocations);

  const isIdeaCue = /(?:ایده|فکر|یادداشت|نوت|پیشنهاد|brainstorm|idea|note\b)/i.test(lower);
  const isReminderCue =
    /(?:یادم بنداز|یادآوری|یادآور|آلارم|بهم بگو|خبرم کن|خبر بده|remind|alarm|don't forget)/i.test(lower) ||
    defaultDt.hasExplicitDateTime ||
    Boolean(matchedLoc);

  // Determine winning intent
  let intent: VoiceAssistantIntent = 'unknown';
  let confidence = 0.55;

  if (occ.matched && !locSave.matched) {
    intent = 'occasion';
    confidence = 0.9;
  } else if (locSave.matched) {
    intent = 'location';
    confidence = 0.9;
  } else if (isIdeaCue && !matchedLoc) {
    intent = 'idea';
    confidence = 0.88;
  } else if (isReminderCue) {
    intent = 'reminder';
    confidence = matchedLoc || defaultDt.hasExplicitDateTime ? 0.92 : 0.78;
  } else if (rawNormalized.split(' ').length >= 2) {
    // Ambiguous short statement without cue -> ask user cleanly
    intent = 'unknown';
    confidence = 0.45;
  }

  const triggerOn: GeofenceTriggerType = /(?:خروج|خارج|رفتم بیرون|بیرون اومدم|exit|leave)/i.test(lower)
    ? 'exit'
    : 'enter';

  const cleanRemTitle = cleanReminderTitle(rawNormalized, defaultDt.matchedSnippets, matchedLoc?.title);
  const ideaText = rawNormalized
    .replace(/(?:یه\s*ایده\s*دارم|ایده\s*دارم|ایده\s*جدید|تو\s*ایده\s*ها\s*بنویس|یادداشت\s*کن|ثبت\s*ایده|ایده|capture\s*idea|new\s*idea|i\s*have\s*an\s*idea)\s*(?:برای|در\s*مورد|راجب|راجع\s*به|که|:|about|for)?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const ideaShortTitle = ideaText.length > 48 ? ideaText.slice(0, 48).trim() + '…' : ideaText || rawNormalized;

  const baseDraft: VoiceIntentDraft = {
    intent,
    confidence,
    engineUsed: 'local',
    rawTranscript: transcript.trim(),
    needsMoreInfo: false,
    missingFields: [],
    followUpQuestion: '',
    quickOptions: [],
    reminder: {
      title: cleanRemTitle,
      description: '',
      category: detectCategory(rawNormalized),
      priorityLevel: /(?:فوری|مهم|ضروری|حتما|حتماً|urgent|important|asap)/i.test(lower) ? 5 : 3,
      hasExplicitDateTime: defaultDt.hasExplicitDateTime,
      dueTimestamp: defaultDt.dueTimestamp,
      calendar: cal,
      year: defaultDt.year,
      month: defaultDt.month,
      day: defaultDt.day,
      hour: defaultDt.hour,
      minute: defaultDt.minute,
      matchedSavedLocationId: matchedLoc?.id,
      matchedSavedLocationTitle: matchedLoc?.title,
      triggerOn,
      radius: extractRadiusMeters(rawNormalized),
      recurrence: detectRecurrence(rawNormalized),
    },
    location: locSave.data,
    occasion: occ.data,
    idea: {
      title: ideaShortTitle,
      content: ideaText || rawNormalized,
      category: detectCategory(rawNormalized),
      attachReminder: defaultDt.hasExplicitDateTime,
      dueTimestamp: defaultDt.hasExplicitDateTime ? defaultDt.dueTimestamp : undefined,
    },
  };

  return buildMissingFieldsAndQuestions(baseDraft, language, options.savedLocations);
}

/**
 * Merges a user follow-up reply (voice or quick-chip text) into the existing draft without discarding prior slots.
 */
export function applyVoiceFollowUpLocal(
  currentDraft: VoiceIntentDraft,
  followUpText: string,
  options: {
    language: 'fa' | 'en';
    savedLocations: SavedLocation[];
    nowMs?: number;
  }
): VoiceIntentDraft {
  const nowMs = options.nowMs || Date.now();
  const language = options.language;
  const rawNorm = normalizeVoiceText(followUpText);
  const lower = rawNorm.toLowerCase();

  const next: VoiceIntentDraft = {
    ...currentDraft,
    engineUsed: 'local',
    reminder: { ...currentDraft.reminder },
    location: { ...currentDraft.location },
    occasion: { ...currentDraft.occasion },
    idea: { ...currentDraft.idea },
  };

  if (next.intent === 'unknown') {
    if (/مناسبت|تولد|سالگرد|occasion|birthday/.test(lower)) next.intent = 'occasion';
    else if (/مکان|لوکیشن|جای|place|location/.test(lower)) next.intent = 'location';
    else if (/ایده|نوت|یادداشت|idea|note/.test(lower)) next.intent = 'idea';
    else if (/یادآور|آلارم|reminder/.test(lower)) next.intent = 'reminder';
    else {
      // Treat as a fresh combined sentence
      return analyzeVoiceTranscriptLocal(`${currentDraft.rawTranscript} ${followUpText}`, options);
    }
    return buildMissingFieldsAndQuestions(next, language, options.savedLocations);
  }

  if (next.intent === 'reminder') {
    const dt = parseDateTimeExpression(rawNorm, language, nowMs);
    const matchedLoc = matchSavedLocationFromText(rawNorm, options.savedLocations);
    if (dt.hasExplicitDateTime) {
      next.reminder.hasExplicitDateTime = true;
      next.reminder.dueTimestamp = dt.dueTimestamp;
      next.reminder.calendar = dt.calendar;
      next.reminder.year = dt.year;
      next.reminder.month = dt.month;
      next.reminder.day = dt.day;
      next.reminder.hour = dt.hour;
      next.reminder.minute = dt.minute;
    }
    if (matchedLoc) {
      next.reminder.matchedSavedLocationId = matchedLoc.id;
      next.reminder.matchedSavedLocationTitle = matchedLoc.title;
      next.reminder.triggerOn = /(?:خروج|خارج|exit|leave)/i.test(lower) ? 'exit' : next.reminder.triggerOn;
    }
    if (!next.reminder.title.trim() && !dt.hasExplicitDateTime && !matchedLoc) {
      next.reminder.title = rawNorm;
    }
  } else if (next.intent === 'location') {
    if (!next.location.title.trim()) {
      next.location.title = rawNorm
        .replace(/(?:به\s*اسم|به\s*نام|اسمش|نام|عنوان)\s*/g, '')
        .trim();
    } else {
      next.location.description = next.location.description
        ? `${next.location.description} ${rawNorm}`
        : rawNorm;
    }
  } else if (next.intent === 'occasion') {
    const occReply = parseOccasionFromText(rawNorm, language, nowMs);
    if (occReply.data.solarMonth && occReply.data.solarDay) {
      next.occasion.solarMonth = occReply.data.solarMonth;
      next.occasion.solarDay = occReply.data.solarDay;
    }
    if (occReply.data.solarYear) {
      next.occasion.solarYear = occReply.data.solarYear;
    }
    if (/همان\s*روز|روز\s*قبل|هفته\s*قبل/.test(lower)) {
      next.occasion.notifyDaysBefore = occReply.data.notifyDaysBefore;
    }
    if (/ساعت|:/.test(lower)) {
      next.occasion.notifyHour = occReply.data.notifyHour;
      next.occasion.notifyMinute = occReply.data.notifyMinute;
    }
    if (!next.occasion.title.trim() && !occReply.hasDate) {
      next.occasion.title = rawNorm;
    }
  } else if (next.intent === 'idea') {
    if (!next.idea.title.trim()) {
      next.idea.title = rawNorm.slice(0, 48);
      next.idea.content = rawNorm;
    } else {
      next.idea.content = `${next.idea.content}\n${rawNorm}`.trim();
    }
  }

  return buildMissingFieldsAndQuestions(next, language, options.savedLocations);
}

/**
 * Applies a quick-tap chip patch cleanly without needing a network round-trip.
 */
export function applyQuickOptionToDraft(
  currentDraft: VoiceIntentDraft,
  opt: VoiceQuickOption,
  language: 'fa' | 'en',
  savedLocations: SavedLocation[]
): VoiceIntentDraft {
  const nowMs = Date.now();
  const cal: 'jalali' | 'gregorian' = language === 'en' ? 'gregorian' : 'jalali';

  if (opt.replyText && !opt.patch) {
    return applyVoiceFollowUpLocal(currentDraft, opt.replyText, { language, savedLocations, nowMs });
  }

  const p = opt.patch || {};
  const next: VoiceIntentDraft = {
    ...currentDraft,
    reminder: { ...currentDraft.reminder },
    location: { ...currentDraft.location },
    occasion: { ...currentDraft.occasion },
    idea: { ...currentDraft.idea },
  };

  if (p.intent) {
    next.intent = p.intent;
  }

  const setReminderTs = (ts: number) => {
    next.reminder.hasExplicitDateTime = true;
    next.reminder.dueTimestamp = ts;
    next.reminder.calendar = cal;
    if (cal === 'gregorian') {
      const d = new Date(ts);
      next.reminder.year = d.getFullYear();
      next.reminder.month = d.getMonth() + 1;
      next.reminder.day = d.getDate();
      next.reminder.hour = d.getHours();
      next.reminder.minute = d.getMinutes();
    } else {
      const j = getJalaliComponents(ts);
      next.reminder.year = j.year;
      next.reminder.month = j.month;
      next.reminder.day = j.day;
      next.reminder.hour = j.hour;
      next.reminder.minute = j.minute;
    }
  };

  if (typeof p.relativeMinutesFromNow === 'number') {
    setReminderTs(nowMs + p.relativeMinutesFromNow * 60 * 1000);
  } else if (typeof p.setTodayHour === 'number') {
    const base = cal === 'gregorian' ? new Date(nowMs) : null;
    const j = cal === 'jalali' ? getJalaliComponents(nowMs) : null;
    const y = cal === 'gregorian' ? base!.getFullYear() : j!.year;
    const m = cal === 'gregorian' ? base!.getMonth() + 1 : j!.month;
    const d = cal === 'gregorian' ? base!.getDate() : j!.day;
    let ts = computeTimestampFromDateParts(cal, y, m, d, p.setTodayHour, p.setTodayMinute ?? 0);
    if (ts <= nowMs) {
      ts += 24 * 60 * 60 * 1000;
    }
    setReminderTs(ts);
  } else if (typeof p.setTomorrowHour === 'number') {
    const tomorrowMs = nowMs + 24 * 60 * 60 * 1000;
    if (cal === 'gregorian') {
      const base = new Date(tomorrowMs);
      setReminderTs(
        computeTimestampFromDateParts('gregorian', base.getFullYear(), base.getMonth() + 1, base.getDate(), p.setTomorrowHour, p.setTomorrowMinute ?? 0)
      );
    } else {
      const j = getJalaliComponents(tomorrowMs);
      setReminderTs(
        computeTimestampFromDateParts('jalali', j.year, j.month, j.day, p.setTomorrowHour, p.setTomorrowMinute ?? 0)
      );
    }
  }

  if (p.savedLocationId) {
    next.reminder.matchedSavedLocationId = p.savedLocationId;
    next.reminder.matchedSavedLocationTitle = p.savedLocationTitle;
    if (p.triggerOn) next.reminder.triggerOn = p.triggerOn;
  }

  if (typeof p.notifyDaysBefore === 'number') {
    next.occasion.notifyDaysBefore = p.notifyDaysBefore;
  }

  return buildMissingFieldsAndQuestions(next, language, savedLocations);
}

/**
 * Hybrid Analyzer:
 * - On Web/PWA with online Express server: attempts POST /api/voice-assistant (Gemini 4 Hydrogen structured NLU).
 * - On Native Android APK, offline mode, static hosting, or server error: seamlessly falls back to local deterministic NLU.
 */
export async function analyzeVoiceTranscriptHybrid(params: {
  transcript: string;
  language: 'fa' | 'en';
  savedLocations: SavedLocation[];
  currentDraft?: VoiceIntentDraft | null;
  conversationHistory?: VoiceConversationTurn[];
}): Promise<VoiceIntentDraft> {
  const { transcript, language, savedLocations, currentDraft, conversationHistory } = params;
  const nowMs = Date.now();

  const runLocal = (): VoiceIntentDraft =>
    currentDraft
      ? applyVoiceFollowUpLocal(currentDraft, transcript, { language, savedLocations, nowMs })
      : analyzeVoiceTranscriptLocal(transcript, { language, savedLocations, nowMs });

  // Native Android APK & offline mode stay 100% local & fast
  if (isNativeAndroidApp() || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return runLocal();
  }

  // Static GitHub Pages host has no Express backend
  if (typeof window !== 'undefined' && window.location.hostname.includes('github.io')) {
    return runLocal();
  }

  try {
    const jNow = getJalaliComponents(nowMs);
    const dNow = new Date(nowMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);

    const response = await fetch('/api/voice-assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        transcript,
        language,
        jalaliNow: {
          year: jNow.year,
          month: jNow.month,
          day: jNow.day,
          hour: jNow.hour,
          minute: jNow.minute,
          weekday: jNow.weekday,
        },
        gregorianNow: {
          year: dNow.getFullYear(),
          month: dNow.getMonth() + 1,
          day: dNow.getDate(),
          hour: dNow.getHours(),
          minute: dNow.getMinutes(),
        },
        savedLocations: savedLocations
          .filter((l) => !l.deletedAt)
          .slice(0, 60)
          .map((l) => ({ id: l.id, title: l.title })),
        conversationHistory: conversationHistory || [],
        currentDraft: currentDraft
          ? {
              intent: currentDraft.intent,
              reminder: currentDraft.reminder,
              location: currentDraft.location,
              occasion: currentDraft.occasion,
              idea: currentDraft.idea,
            }
          : null,
      }),
    });
    clearTimeout(timer);

    if (!response.ok) {
      return runLocal();
    }

    const payload = await response.json();
    if (!payload?.ok || !payload?.result) {
      return runLocal();
    }

    const aiRes = payload.result;
    const localBaseline = runLocal();
    const validIntent: VoiceAssistantIntent =
      aiRes.intent === 'reminder' ||
      aiRes.intent === 'location' ||
      aiRes.intent === 'occasion' ||
      aiRes.intent === 'idea' ||
      aiRes.intent === 'unknown'
        ? aiRes.intent
        : localBaseline.intent;

    const cal: 'jalali' | 'gregorian' = language === 'en' ? 'gregorian' : 'jalali';

    // Compute exact reminder timestamp from Gemini fields
    let remTs = localBaseline.reminder.dueTimestamp;
    let remYear = localBaseline.reminder.year;
    let remMonth = localBaseline.reminder.month;
    let remDay = localBaseline.reminder.day;
    let remHour = localBaseline.reminder.hour;
    let remMinute = localBaseline.reminder.minute;
    let remHasDt = localBaseline.reminder.hasExplicitDateTime;

    const aiRem = aiRes.reminder || {};
    if (typeof aiRem.relativeMinutesFromNow === 'number' && aiRem.relativeMinutesFromNow > 0) {
      remTs = nowMs + aiRem.relativeMinutesFromNow * 60 * 1000;
      remHasDt = true;
      if (cal === 'gregorian') {
        const d = new Date(remTs);
        remYear = d.getFullYear();
        remMonth = d.getMonth() + 1;
        remDay = d.getDate();
        remHour = d.getHours();
        remMinute = d.getMinutes();
      } else {
        const j = getJalaliComponents(remTs);
        remYear = j.year;
        remMonth = j.month;
        remDay = j.day;
        remHour = j.hour;
        remMinute = j.minute;
      }
    } else if (aiRem.hasExplicitDateTime && typeof aiRem.hour === 'number') {
      const targetCal = aiRem.calendar === 'gregorian' ? 'gregorian' : 'jalali';
      remYear = typeof aiRem.year === 'number' && aiRem.year > 1300 ? aiRem.year : remYear;
      remMonth = typeof aiRem.month === 'number' && aiRem.month >= 1 && aiRem.month <= 12 ? aiRem.month : remMonth;
      remDay = typeof aiRem.day === 'number' && aiRem.day >= 1 && aiRem.day <= 31 ? aiRem.day : remDay;
      remHour = Math.max(0, Math.min(23, aiRem.hour));
      remMinute = typeof aiRem.minute === 'number' ? Math.max(0, Math.min(59, aiRem.minute)) : 0;
      remTs = computeTimestampFromDateParts(targetCal, remYear, remMonth, remDay, remHour, remMinute);
      remHasDt = true;
    }

    // Validate matched saved location ID against user's actual savedLocations
    const aiMatchedLoc =
      (typeof aiRem.matchedSavedLocationId === 'string' &&
        savedLocations.find((l) => !l.deletedAt && l.id === aiRem.matchedSavedLocationId)) ||
      (typeof aiRem.matchedSavedLocationTitle === 'string' &&
        matchSavedLocationFromText(aiRem.matchedSavedLocationTitle, savedLocations)) ||
      (localBaseline.reminder.matchedSavedLocationId
        ? savedLocations.find((l) => l.id === localBaseline.reminder.matchedSavedLocationId)
        : undefined);

    const validCategory = (val: any, fallback: Category): Category =>
      val === 'work' || val === 'family' || val === 'other' ? val : fallback;

    const validOccType = (val: any, fallback: OccasionType): OccasionType =>
      ['birthday', 'wedding', 'dating', 'memorial', 'family', 'work', 'custom'].includes(val)
        ? val
        : fallback;

    const validRecurrence = (val: any, fallback: RecurrenceType): RecurrenceType =>
      ['none', 'hourly', 'daily', 'weekly', 'monthly', 'custom_dates'].includes(val)
        ? val
        : fallback;

    const aiLoc = aiRes.location || {};
    const aiOcc = aiRes.occasion || {};
    const aiIdea = aiRes.idea || {};

    let ideaDueTs = localBaseline.idea.dueTimestamp;
    let ideaAttachRem = Boolean(aiIdea.attachReminder ?? localBaseline.idea.attachReminder);
    if (ideaAttachRem && typeof aiIdea.relativeMinutesFromNow === 'number' && aiIdea.relativeMinutesFromNow > 0) {
      ideaDueTs = nowMs + aiIdea.relativeMinutesFromNow * 60 * 1000;
    } else if (ideaAttachRem && typeof aiIdea.hour === 'number') {
      const iCal = aiIdea.calendar === 'gregorian' ? 'gregorian' : cal;
      const iY = typeof aiIdea.year === 'number' && aiIdea.year > 1300 ? aiIdea.year : remYear;
      const iM = typeof aiIdea.month === 'number' && aiIdea.month >= 1 && aiIdea.month <= 12 ? aiIdea.month : remMonth;
      const iD = typeof aiIdea.day === 'number' && aiIdea.day >= 1 && aiIdea.day <= 31 ? aiIdea.day : remDay;
      ideaDueTs = computeTimestampFromDateParts(iCal, iY, iM, iD, aiIdea.hour, aiIdea.minute ?? 0);
    }

    const merged: VoiceIntentDraft = {
      intent: validIntent,
      confidence: typeof aiRes.confidence === 'number' ? aiRes.confidence : 0.9,
      engineUsed: 'gemini',
      rawTranscript: transcript.trim(),
      needsMoreInfo: false,
      missingFields: [],
      followUpQuestion: '',
      quickOptions: [],
      reminder: {
        title: (typeof aiRem.title === 'string' && aiRem.title.trim()) || localBaseline.reminder.title,
        description:
          (typeof aiRem.description === 'string' ? aiRem.description.trim() : '') ||
          localBaseline.reminder.description,
        category: validCategory(aiRem.category, localBaseline.reminder.category),
        priorityLevel:
          typeof aiRem.priorityLevel === 'number'
            ? Math.max(1, Math.min(10, Math.round(aiRem.priorityLevel)))
            : localBaseline.reminder.priorityLevel,
        hasExplicitDateTime: remHasDt,
        dueTimestamp: remTs,
        calendar: cal,
        year: remYear,
        month: remMonth,
        day: remDay,
        hour: remHour,
        minute: remMinute,
        matchedSavedLocationId: aiMatchedLoc?.id,
        matchedSavedLocationTitle: aiMatchedLoc?.title,
        triggerOn: aiRem.triggerOn === 'exit' ? 'exit' : localBaseline.reminder.triggerOn,
        radius:
          typeof aiRem.radius === 'number' && aiRem.radius >= 30
            ? Math.min(5000, Math.round(aiRem.radius))
            : localBaseline.reminder.radius,
        recurrence: validRecurrence(aiRem.recurrence, localBaseline.reminder.recurrence),
      },
      location: {
        title: (typeof aiLoc.title === 'string' && aiLoc.title.trim()) || localBaseline.location.title,
        description:
          (typeof aiLoc.description === 'string' ? aiLoc.description.trim() : '') ||
          localBaseline.location.description,
        useCurrentGps:
          typeof aiLoc.useCurrentGps === 'boolean' ? aiLoc.useCurrentGps : localBaseline.location.useCurrentGps,
        latitude: currentDraft?.location.latitude,
        longitude: currentDraft?.location.longitude,
        accuracy: currentDraft?.location.accuracy,
        enableGeofence:
          typeof aiLoc.enableGeofence === 'boolean' ? aiLoc.enableGeofence : localBaseline.location.enableGeofence,
        triggerOn: aiLoc.triggerOn === 'exit' ? 'exit' : localBaseline.location.triggerOn,
        radius:
          typeof aiLoc.radius === 'number' && aiLoc.radius >= 30
            ? Math.min(5000, Math.round(aiLoc.radius))
            : localBaseline.location.radius,
        alsoCreateReminder:
          typeof aiLoc.alsoCreateReminder === 'boolean'
            ? aiLoc.alsoCreateReminder
            : localBaseline.location.alsoCreateReminder,
      },
      occasion: {
        title: (typeof aiOcc.title === 'string' && aiOcc.title.trim()) || localBaseline.occasion.title,
        personName:
          (typeof aiOcc.personName === 'string' && aiOcc.personName.trim()) || localBaseline.occasion.personName,
        type: validOccType(aiOcc.type, localBaseline.occasion.type),
        calendar: aiOcc.calendar === 'gregorian' ? 'gregorian' : cal,
        solarMonth:
          typeof aiOcc.solarMonth === 'number' && aiOcc.solarMonth >= 1 && aiOcc.solarMonth <= 12
            ? aiOcc.solarMonth
            : localBaseline.occasion.solarMonth,
        solarDay:
          typeof aiOcc.solarDay === 'number' && aiOcc.solarDay >= 1 && aiOcc.solarDay <= 31
            ? aiOcc.solarDay
            : localBaseline.occasion.solarDay,
        solarYear:
          typeof aiOcc.solarYear === 'number' && aiOcc.solarYear >= 1200
            ? aiOcc.solarYear
            : localBaseline.occasion.solarYear,
        notifyDaysBefore:
          typeof aiOcc.notifyDaysBefore === 'number'
            ? Math.max(0, Math.min(30, aiOcc.notifyDaysBefore))
            : localBaseline.occasion.notifyDaysBefore,
        notifyHour:
          typeof aiOcc.notifyHour === 'number'
            ? Math.max(0, Math.min(23, aiOcc.notifyHour))
            : localBaseline.occasion.notifyHour,
        notifyMinute:
          typeof aiOcc.notifyMinute === 'number'
            ? Math.max(0, Math.min(59, aiOcc.notifyMinute))
            : localBaseline.occasion.notifyMinute,
        customNote:
          (typeof aiOcc.customNote === 'string' ? aiOcc.customNote.trim() : '') ||
          localBaseline.occasion.customNote,
        alsoCreateReminder:
          typeof aiOcc.alsoCreateReminder === 'boolean'
            ? aiOcc.alsoCreateReminder
            : localBaseline.occasion.alsoCreateReminder,
      },
      idea: {
        title: (typeof aiIdea.title === 'string' && aiIdea.title.trim()) || localBaseline.idea.title,
        content: (typeof aiIdea.content === 'string' && aiIdea.content.trim()) || localBaseline.idea.content,
        category: validCategory(aiIdea.category, localBaseline.idea.category),
        attachReminder: ideaAttachRem,
        dueTimestamp: ideaDueTs,
      },
    };

    const finalized = buildMissingFieldsAndQuestions(merged, language, savedLocations);
    if (
      finalized.needsMoreInfo &&
      typeof aiRes.followUpQuestion === 'string' &&
      aiRes.followUpQuestion.trim()
    ) {
      finalized.followUpQuestion = aiRes.followUpQuestion.trim();
    }
    if (finalized.needsMoreInfo && Array.isArray(aiRes.quickOptions) && aiRes.quickOptions.length > 0 && finalized.quickOptions.length === 0) {
      finalized.quickOptions = aiRes.quickOptions
        .filter((q: any) => q && typeof q.label === 'string' && typeof q.replyText === 'string')
        .slice(0, 4)
        .map((q: any, idx: number) => ({
          id: `ai_opt_${idx}`,
          label: q.label.trim(),
          replyText: q.replyText.trim(),
        }));
    }
    return finalized;
  } catch {
    return runLocal();
  }
}
