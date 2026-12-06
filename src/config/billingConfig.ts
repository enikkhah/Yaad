import { Capacitor } from '@capacitor/core';

export type StoreTarget = 'bazaar' | 'myket' | 'none';
export type ProPlanId = '1y' | 'lifetime';
export type LaunchOfferBatch = 0 | 1 | 2;

export const OFFICIAL_STORE_INSTALLER_PACKAGES = {
  BAZAAR: 'com.farsitel.bazaar',
  MYKET: 'ir.mservices.market',
} as const;

export const LAUNCH_BATCH_SIZE = 365;
export const LAUNCH_BATCH_1_MAX = 365; // Users 1..365 -> 100% off Lifetime
export const LAUNCH_BATCH_2_MAX = 730; // Users 366..730 -> 100% off 1-Year

export const PRO_SKU_IDS = {
  ONE_YEAR: 'yaad_pro_1y',
  LIFETIME: 'yaad_pro_lifetime',
  LIFETIME_BATCH_1: 'yaad_pro_lifetime_batch1',
  ONE_YEAR_BATCH_2: 'yaad_pro_1y_batch2',
} as const;

export const PRO_ONE_YEAR_DURATION_MS = 365 * 24 * 60 * 60 * 1000;

export interface ProPlanConfig {
  id: ProPlanId;
  sku: string;
  batchDiscountSku?: string;
  eligibleLaunchBatch?: 1 | 2;
  durationDays: number | null; // null = lifetime
  fallbackPriceToman: number;
  titleFa: string;
  titleEn: string;
  subtitleFa: string;
  subtitleEn: string;
  badgeFa?: string;
  badgeEn?: string;
}

export const PRO_PLANS: ProPlanConfig[] = [
  {
    id: 'lifetime',
    sku: PRO_SKU_IDS.LIFETIME,
    batchDiscountSku: PRO_SKU_IDS.LIFETIME_BATCH_1,
    eligibleLaunchBatch: 1,
    durationDays: null,
    fallbackPriceToman: 299000,
    titleFa: 'نسخه Pro دائمی',
    titleEn: 'Lifetime Pro',
    subtitleFa: 'یک‌بار پرداخت، فعال برای همیشه روی حساب فروشگاه شما',
    subtitleEn: 'One-time purchase, unlocked forever on your store account',
    badgeFa: 'پیشنهاد اقتصادی',
    badgeEn: 'Best Value',
  },
  {
    id: '1y',
    sku: PRO_SKU_IDS.ONE_YEAR,
    batchDiscountSku: PRO_SKU_IDS.ONE_YEAR_BATCH_2,
    eligibleLaunchBatch: 2,
    durationDays: 365,
    fallbackPriceToman: 99000,
    titleFa: 'نسخه Pro یک‌ساله',
    titleEn: '1-Year Pro',
    subtitleFa: '۳۶۵ روز دسترسی کامل به همه امکانات پیشرفته یاد',
    subtitleEn: '365 days of full access to all YAAD Pro features',
    badgeFa: 'قیمت لانچ',
    badgeEn: 'Launch Price',
  },
];

/**
 * Active store distribution target injected at Vite build time (`VITE_STORE=bazaar|myket|none`).
 */
export function getStoreTarget(): StoreTarget {
  const raw = String(import.meta.env.VITE_STORE || 'none').trim().toLowerCase();
  if (raw === 'bazaar') return 'bazaar';
  if (raw === 'myket') return 'myket';
  return 'none';
}

/**
 * Queries the real Android PackageManager installer package via YaadGeofenceBridge.
 * Returns e.g. 'com.farsitel.bazaar', 'ir.mservices.market', 'com.google.android.packageinstaller', or ''.
 */
export function getNativeInstallerPackage(): string {
  if (typeof window === 'undefined') return '';
  try {
    if (!Capacitor.isNativePlatform()) return '';
    const bridge = (window as any).YaadGeofenceBridge;
    if (bridge && typeof bridge.getInstallerPackageName === 'function') {
      return String(bridge.getInstallerPackageName() || '').trim();
    }
  } catch {
    // ignore
  }
  return '';
}

// Temporary testing flag: allow sideloaded Bazaar/Myket APK builds (e.g. GitHub Actions APK)
// to test the Pioneer Launch Offer flow without requiring installation through the store app.
export const TEMPORARY_ALLOW_SIDELOADED_STORE_BUILD = true;

/**
 * Returns true when running natively on an Android store build (`bazaar` or `myket`).
 * When TEMPORARY_ALLOW_SIDELOADED_STORE_BUILD is false, requires direct install from
 * Cafe Bazaar (`com.farsitel.bazaar`) or Myket (`ir.mservices.market`).
 */
export function isOfficialStoreInstall(store: StoreTarget = getStoreTarget()): boolean {
  try {
    if (!Capacitor.isNativePlatform()) return false;
  } catch {
    return false;
  }
  if (store !== 'bazaar' && store !== 'myket') return false;
  if (TEMPORARY_ALLOW_SIDELOADED_STORE_BUILD) return true;
  const installer = getNativeInstallerPackage();
  return (
    installer === OFFICIAL_STORE_INSTALLER_PACKAGES.BAZAAR ||
    installer === OFFICIAL_STORE_INSTALLER_PACKAGES.MYKET
  );
}

export function getStoreDisplayName(store: StoreTarget, isFa: boolean): string {
  if (store === 'bazaar') return isFa ? 'کافه‌بازار' : 'Cafe Bazaar';
  if (store === 'myket') return isFa ? 'مایکت' : 'Myket';
  return isFa ? 'نسخه وب / آفلاین' : 'Web / Offline';
}

/**
 * Returns the RSA public key for the active store from Vite build environment variables.
 * Never ship a hardcoded fallback RSA key or bypass verification when blank.
 */
export function getActiveStoreRsaPublicKey(store: StoreTarget = getStoreTarget()): string {
  if (store === 'bazaar') {
    return String(import.meta.env.VITE_BAZAAR_RSA_PUBLIC_KEY || '').trim();
  }
  if (store === 'myket') {
    return String(import.meta.env.VITE_MYKET_RSA_PUBLIC_KEY || '').trim();
  }
  return '';
}

/**
 * Security gate: In-app purchasing requires both an Android store build (`bazaar` or `myket`)
 * and a non-empty RSA public key from environment secrets.
 */
export function isBillingConfigured(store: StoreTarget = getStoreTarget()): boolean {
  if (store === 'none') return false;
  return getActiveStoreRsaPublicKey(store).length > 0;
}

export function getAllKnownProSkus(extraSkus: string[] = []): string[] {
  const set = new Set<string>([
    PRO_SKU_IDS.LIFETIME,
    PRO_SKU_IDS.ONE_YEAR,
    PRO_SKU_IDS.LIFETIME_BATCH_1,
    PRO_SKU_IDS.ONE_YEAR_BATCH_2,
    ...extraSkus.filter((s) => typeof s === 'string' && s.trim().length > 0),
  ]);
  return Array.from(set);
}

export function resolvePlanFromSku(sku: string): ProPlanConfig | null {
  const clean = sku.trim();
  if (
    clean === PRO_SKU_IDS.LIFETIME ||
    clean === PRO_SKU_IDS.LIFETIME_BATCH_1 ||
    clean.includes('lifetime')
  ) {
    return PRO_PLANS.find((p) => p.id === 'lifetime') || PRO_PLANS[0];
  }
  if (
    clean === PRO_SKU_IDS.ONE_YEAR ||
    clean === PRO_SKU_IDS.ONE_YEAR_BATCH_2 ||
    clean.includes('1y')
  ) {
    return PRO_PLANS.find((p) => p.id === '1y') || PRO_PLANS[1];
  }
  return null;
}

export function formatToman(amount: number, isFa: boolean): string {
  const formatted = amount.toLocaleString(isFa ? 'fa-IR' : 'en-US');
  return isFa ? `${formatted} تومان` : `${formatted} Toman`;
}
