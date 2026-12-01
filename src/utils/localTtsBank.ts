import { TtsVoiceGender } from '../types';

export type LocalTtsPhraseKey =
  | 'slogan'
  | 'q_unknown'
  | 'q_rem_title'
  | 'q_rem_time'
  | 'q_loc_title'
  | 'q_loc_gps'
  | 'q_occ_date'
  | 'q_occ_title'
  | 'q_idea_title';

function normalizeTtsPhrase(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[.!?؟؛،,:()«»"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const PHRASE_KEY_ENTRIES: Array<{ key: LocalTtsPhraseKey; lang: 'fa' | 'en'; variants: string[] }> = [
  {
    key: 'slogan',
    lang: 'fa',
    variants: ['یاد؛ یادآور آنچه مهم است.', 'یاد یادآور آنچه مهم است'],
  },
  {
    key: 'slogan',
    lang: 'en',
    variants: ['YAAD; remaining what matters.', 'YAAD; remembering what matters.'],
  },
  {
    key: 'q_unknown',
    lang: 'fa',
    variants: ['این مورد را در کدام بخش ثبت کنم؟'],
  },
  {
    key: 'q_unknown',
    lang: 'en',
    variants: ['Which type should I save this as?'],
  },
  {
    key: 'q_rem_title',
    lang: 'fa',
    variants: ['عنوان یادآور چه باشد؟'],
  },
  {
    key: 'q_rem_title',
    lang: 'en',
    variants: ['What should I remind you about?'],
  },
  {
    key: 'q_rem_time',
    lang: 'fa',
    variants: ['این یادآور برای چه زمانی یا کدام مکان تنظیم شود؟'],
  },
  {
    key: 'q_rem_time',
    lang: 'en',
    variants: ['When or at which saved place should I remind you?'],
  },
  {
    key: 'q_loc_title',
    lang: 'fa',
    variants: ['این مکان با چه نامی ذخیره شود؟'],
  },
  {
    key: 'q_loc_title',
    lang: 'en',
    variants: ['What name should I save this location under?'],
  },
  {
    key: 'q_loc_gps',
    lang: 'fa',
    variants: ['برای ثبت دقیق این مکان، موقعیت GPS فعلی دریافت شود:'],
  },
  {
    key: 'q_loc_gps',
    lang: 'en',
    variants: ['Fetching your current GPS coordinates for this place...'],
  },
  {
    key: 'q_occ_date',
    lang: 'fa',
    variants: [
      'تاریخ دقیق این مناسبت کدام روز و ماه است؟ (مثلاً ۲۵ اردیبهشت)',
      'تاریخ دقیق این مناسبت کدام روز و ماه است؟',
    ],
  },
  {
    key: 'q_occ_date',
    lang: 'en',
    variants: ['Which month and day is this occasion on?'],
  },
  {
    key: 'q_occ_title',
    lang: 'fa',
    variants: ['عنوان مناسبت چه باشد؟'],
  },
  {
    key: 'q_occ_title',
    lang: 'en',
    variants: ['What is the title of this occasion?'],
  },
  {
    key: 'q_idea_title',
    lang: 'fa',
    variants: ['متن یا عنوان ایده شما چیست؟'],
  },
  {
    key: 'q_idea_title',
    lang: 'en',
    variants: ['What is your idea?'],
  },
];

const NORMALIZED_PHRASE_MAP = new Map<string, LocalTtsPhraseKey>();
for (const entry of PHRASE_KEY_ENTRIES) {
  for (const variant of entry.variants) {
    NORMALIZED_PHRASE_MAP.set(`${entry.lang}:${normalizeTtsPhrase(variant)}`, entry.key);
  }
}

export function getLocalTtsAudioUrl(
  text: string,
  lang: 'fa' | 'en',
  gender: TtsVoiceGender
): string | null {
  const norm = normalizeTtsPhrase(text);
  if (!norm) return null;
  const key = NORMALIZED_PHRASE_MAP.get(`${lang}:${norm}`);
  if (!key) return null;
  const safeGender = gender === 'male' ? 'male' : 'female';
  return `/tts/${key}_${lang}_${safeGender}.mp3`;
}
