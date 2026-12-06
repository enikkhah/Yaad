import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  Copy,
  Crown,
  Gift,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Store,
  X,
} from 'lucide-react';
import {
  formatToman,
  getStoreDisplayName,
  LAUNCH_BATCH_1_MAX,
  LAUNCH_BATCH_2_MAX,
  PRO_PLANS,
  ProPlanConfig,
} from '../config/billingConfig';
import { SkuPriceDetail } from '../utils/billingProvider';
import {
  activateLaunchOfferGift,
  fetchStoreSkuPrices,
  getProFeatureLabel,
  ProEntitlementState,
  ProFeatureId,
  purchaseProSku,
  recoverLaunchOfferGiftByCode,
  redeemFriendGiftCode,
  refreshPioneerEntitlement,
  restoreProPurchases,
  syncPendingLaunchRecoveryCode,
} from '../utils/proEntitlement';
import { toPersianDigits } from '../utils/jalali';

interface ProPaywallModalProps {
  isOpen: boolean;
  onClose: () => void;
  language: 'fa' | 'en';
  entitlement: ProEntitlementState;
  blockedFeature?: ProFeatureId | null;
  initialGiftCode?: string | null;
  onConsumeInitialGiftCode?: () => void;
  onEntitlementUpdated: (next: ProEntitlementState) => void;
}

export const ProPaywallModal: React.FC<ProPaywallModalProps> = ({
  isOpen,
  onClose,
  language,
  entitlement,
  blockedFeature = null,
  initialGiftCode = null,
  onConsumeInitialGiftCode,
  onEntitlementUpdated,
}) => {
  const isFa = language === 'fa';
  const [skuPrices, setSkuPrices] = useState<Record<string, SkuPriceDetail>>({});
  const [busySku, setBusySku] = useState<string | null>(null);
  const [isClaimingGift, setIsClaimingGift] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isRecoveringGift, setIsRecoveringGift] = useState(false);
  const [isRedeemingFriendGift, setIsRedeemingFriendGift] = useState(false);
  const [isSyncingRecoveryCode, setIsSyncingRecoveryCode] = useState(false);
  const [isRefreshingPioneer, setIsRefreshingPioneer] = useState(false);
  const [recoveryInput, setRecoveryInput] = useState('');
  const [friendGiftInput, setFriendGiftInput] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const launchBatch = entitlement.launchOffer?.batch ?? null;
  const launchUserNumber = entitlement.launchOffer?.userNumber ?? null;
  const isGiftRecipient = entitlement.isGiftRecipient;
  const isPioneer = entitlement.isPioneer;
  const hasEligibleLaunchGift =
    (launchBatch === 1 || launchBatch === 2) && Boolean(launchUserNumber);
  const activeRecoveryCode = entitlement.launchOffer?.recoveryCode || null;

  const hasAutoRefreshedOnOpenRef = useRef(false);
  const onEntitlementUpdatedRef = useRef(onEntitlementUpdated);
  onEntitlementUpdatedRef.current = onEntitlementUpdated;
  const onConsumeInitialGiftCodeRef = useRef(onConsumeInitialGiftCode);
  onConsumeInitialGiftCodeRef.current = onConsumeInitialGiftCode;

  useEffect(() => {
    if (!isOpen) {
      hasAutoRefreshedOnOpenRef.current = false;
      setFeedback(null);
      setBusySku(null);
      setIsClaimingGift(false);
      setIsRestoring(false);
      setIsRecoveringGift(false);
      setIsRedeemingFriendGift(false);
      setIsRefreshingPioneer(false);
      setCopiedCode(false);
      return;
    }

    if (initialGiftCode && initialGiftCode.trim()) {
      setFriendGiftInput(initialGiftCode.trim());
      onConsumeInitialGiftCodeRef.current?.();
    }

    let mounted = true;

    if (
      !hasAutoRefreshedOnOpenRef.current &&
      !hasEligibleLaunchGift &&
      !entitlement.hasPaidPro &&
      entitlement.launchOfferStatus !== 'closed' &&
      entitlement.launchOfferStatus !== 'store_only'
    ) {
      hasAutoRefreshedOnOpenRef.current = true;
      setIsRefreshingPioneer(true);
      refreshPioneerEntitlement(language)
        .then((nextState) => {
          if (mounted) {
            onEntitlementUpdatedRef.current(nextState);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (mounted) {
            setIsRefreshingPioneer(false);
          }
        });
    }

    if (entitlement.billingConfigured) {
      fetchStoreSkuPrices()
        .then((list) => {
          if (!mounted || !Array.isArray(list)) return;
          const map: Record<string, SkuPriceDetail> = {};
          for (const item of list) {
            if (item?.sku) map[item.sku] = item;
          }
          setSkuPrices(map);
        })
        .catch(() => {});
    }

    return () => {
      mounted = false;
    };
  }, [
    isOpen,
    entitlement.billingConfigured,
    entitlement.hasPaidPro,
    entitlement.launchOfferStatus,
    hasEligibleLaunchGift,
    initialGiftCode,
    language,
  ]);

  const storeName = getStoreDisplayName(entitlement.store, isFa);

  const handleCopyRecoveryCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      // ignore
    }
  };

  const handleRetrySyncRecoveryCode = async () => {
    if (isSyncingRecoveryCode) return;
    setIsSyncingRecoveryCode(true);
    setFeedback(null);
    try {
      const res = await syncPendingLaunchRecoveryCode(language);
      onEntitlementUpdated(res.state);
      setFeedback({
        type: res.synced ? 'success' : 'error',
        text: res.synced
          ? isFa
            ? 'کد بازیابی شما با موفقیت روی سرور ثبت شد و اکنون برای نصب مجدد آماده است.'
            : 'Recovery code synced to server and ready for future reinstalls.'
          : isFa
          ? 'ثبت کد بازیابی روی سرور هنوز انجام نشد. اتصال اینترنت را بررسی کرده و دوباره تلاش کنید.'
          : 'Could not sync recovery code yet. Check your internet connection and retry.',
      });
    } finally {
      setIsSyncingRecoveryCode(false);
    }
  };

  const handleRefreshPioneerStatus = async () => {
    if (
      isRefreshingPioneer ||
      isClaimingGift ||
      busySku ||
      isRestoring ||
      isRecoveringGift ||
      isRedeemingFriendGift
    ) {
      return;
    }
    setIsRefreshingPioneer(true);
    setFeedback(null);
    try {
      const next = await refreshPioneerEntitlement(language);
      onEntitlementUpdated(next);
      if ((next.launchOffer?.batch === 1 || next.launchOffer?.batch === 2) && next.launchOffer?.userNumber) {
        setFeedback({
          type: 'success',
          text: isFa
            ? `سهمیه پیشتاز دریافت شد: شما نفر ${toPersianDigits(next.launchOffer.userNumber)} لیست پیشتاز هستید.`
            : `Pioneer slot assigned: User #${next.launchOffer.userNumber}.`,
        });
      } else if (next.launchOfferStatus === 'closed') {
        setFeedback({
          type: 'info',
          text: isFa
            ? 'ظرفیت ۷۳۰ نفره جشنواره پیشتاز تکمیل شده است.'
            : 'The 730-user pioneer launch offer quota is full.',
        });
      }
    } finally {
      setIsRefreshingPioneer(false);
    }
  };

  const handleClaimLaunchGift = async () => {
    if (isClaimingGift || busySku || isRestoring || isRecoveringGift || isRedeemingFriendGift) return;
    setIsClaimingGift(true);
    setFeedback(null);
    try {
      const res = await activateLaunchOfferGift(language);
      onEntitlementUpdated(res.state);
      if (res.activated) {
        setFeedback({
          type: 'success',
          text:
            launchBatch === 1
              ? isFa
                ? `تبریک! شما نفر ${toPersianDigits(launchUserNumber || 1)} لیست پیشتاز هستید (دسته اول ۳۶۵ نفری): پرو مادام‌العمر رایگان + آپدیت‌های بعدی رایگان + امکان ۱ هدیه اکانت مشابه به یک دوست از بخش تنظیمات.`
                : `Congratulations! Pioneer Batch 1 (#${launchUserNumber || 1} of 365) is active: Free Lifetime Pro + free future updates + 1 similar gift invite for a friend in Settings.`
              : isFa
              ? `تبریک! شما نفر ${toPersianDigits(launchUserNumber || 366)} لیست پیشتاز هستید (دسته دوم ۳۶۵ نفری): پرو یک‌ساله رایگان + آپدیت‌های بعدی رایگان + امکان ۱ هدیه اکانت مشابه به یک دوست از بخش تنظیمات.`
              : `Congratulations! Pioneer Batch 2 (#${launchUserNumber || 366}) is active: Free 1-Year Pro + free future updates + 1 similar gift invite for a friend in Settings.`,
        });
      } else {
        setFeedback({
          type: 'error',
          text:
            res.errorMessage ||
            (isFa ? 'فعال‌سازی سهمیه پیشتاز انجام نشد.' : 'Could not activate pioneer gift.'),
        });
      }
    } finally {
      setIsClaimingGift(false);
    }
  };

  const handleRedeemFriendGift = async () => {
    if (
      !friendGiftInput.trim() ||
      isRedeemingFriendGift ||
      isRecoveringGift ||
      isClaimingGift ||
      busySku ||
      isRestoring
    ) {
      return;
    }
    setIsRedeemingFriendGift(true);
    setFeedback(null);
    try {
      const res = await redeemFriendGiftCode(friendGiftInput, language);
      onEntitlementUpdated(res.state);
      if (res.redeemed) {
        setFriendGiftInput('');
        const planTextFa =
          res.planId === 'lifetime' ? 'پرو مادام‌العمر رایگان' : 'پرو یک‌ساله رایگان';
        const planTextEn = res.planId === 'lifetime' ? 'Free Lifetime Pro' : 'Free 1-Year Pro';
        setFeedback({
          type: 'success',
          text: isFa
            ? `هدیه دوستتان با موفقیت فعال شد (${planTextFa} + آپدیت‌های بعدی رایگان)! توجه: این هدیه یک‌بارمصرف بوده و قابل انتقال مجدد به فرد دیگری نیست.`
            : `Friend gift activated (${planTextEn} + free future updates)! Note: This gift is one-time use and cannot be transferred again.`,
        });
      } else {
        setFeedback({
          type: 'error',
          text:
            res.errorMessage ||
            (isFa ? 'فعال‌سازی کد هدیه انجام نشد.' : 'Could not redeem gift code.'),
        });
      }
    } finally {
      setIsRedeemingFriendGift(false);
    }
  };

  const handleRecoverWithCode = async () => {
    if (
      !recoveryInput.trim() ||
      isRecoveringGift ||
      isClaimingGift ||
      busySku ||
      isRestoring ||
      isRedeemingFriendGift
    ) {
      return;
    }
    setIsRecoveringGift(true);
    setFeedback(null);
    try {
      const res = await recoverLaunchOfferGiftByCode(recoveryInput, language);
      onEntitlementUpdated(res.state);
      if (res.recovered) {
        setRecoveryInput('');
        setFeedback({
          type: 'success',
          text: isFa
            ? 'هدیه جشنواره لانچ با موفقیت بازیابی شد! یک کد بازیابی یک‌بارمصرف جدید برای شما صادر شد؛ لطفاً کد جدید را ذخیره کنید.'
            : 'Launch Offer gift recovered! A new one-time recovery code has been issued below; please save it.',
        });
      } else {
        setFeedback({
          type: 'error',
          text:
            res.errorMessage ||
            (isFa ? 'بازیابی هدیه با کد انجام نشد.' : 'Could not recover gift with this code.'),
        });
      }
    } finally {
      setIsRecoveringGift(false);
    }
  };

  const handleBuy = async (plan: ProPlanConfig) => {
    // If this plan matches the user's 100%-free Launch Offer batch (Batch 1 -> Lifetime, Batch 2 -> 1Y),
    // activate the verified 100%-free launch gift directly without requiring store payment!
    if (plan.eligibleLaunchBatch && plan.eligibleLaunchBatch === launchBatch) {
      await handleClaimLaunchGift();
      return;
    }

    if (
      !entitlement.billingConfigured ||
      busySku ||
      isRestoring ||
      isClaimingGift ||
      isRecoveringGift
    ) {
      return;
    }
    setBusySku(plan.sku);
    setFeedback(null);
    try {
      const { result, state } = await purchaseProSku(plan.sku, [], language);
      onEntitlementUpdated(state);
      if (result.success) {
        setFeedback({
          type: result.alreadyOwned ? 'info' : 'success',
          text:
            result.alreadyOwned && result.errorMessage
              ? result.errorMessage
              : result.alreadyOwned
              ? isFa
                ? 'این اشتراک قبلاً روی حساب شما فعال بوده و اکنون همگام‌سازی شد.'
                : 'Your previous purchase was already active and has been synced.'
              : isFa
              ? 'نسخه حرفه‌ای یاد با موفقیت فعال شد! سپاس از حمایت شما.'
              : 'YAAD Pro activated successfully! Thank you for your support.',
        });
      } else if (result.cancelled) {
        setFeedback({
          type: 'info',
          text: isFa ? 'پرداخت توسط شما لغو شد.' : 'Purchase cancelled.',
        });
      } else {
        setFeedback({
          type: 'error',
          text:
            result.errorMessage ||
            (isFa
              ? `اتصال به ${storeName} یا تکمیل خرید انجام نشد.`
              : `Could not complete purchase with ${storeName}.`),
        });
      }
    } finally {
      setBusySku(null);
    }
  };

  const handleRestore = async () => {
    if (
      !entitlement.billingConfigured ||
      busySku ||
      isRestoring ||
      isClaimingGift ||
      isRecoveringGift
    ) {
      return;
    }
    setIsRestoring(true);
    setFeedback(null);
    try {
      const res = await restoreProPurchases([], language);
      onEntitlementUpdated(res.state);
      if (res.restored) {
        setFeedback({
          type: 'success',
          text: isFa
            ? `خرید قبلی شما از ${storeName} با موفقیت بازیابی و فعال شد.`
            : `Your previous purchase from ${storeName} was restored.`,
        });
      } else if (res.offlineOrUnavailable) {
        setFeedback({
          type: 'error',
          text:
            res.errorMessage ||
            (isFa
              ? `ارتباط با ${storeName} برقرار نشد. مطمئن شوید اینترنت وصل است و برنامه ${storeName} نصب است.`
              : `Could not reach ${storeName}. Please check connection and store app.`),
        });
      } else {
        setFeedback({
          type: 'info',
          text: isFa
            ? `خریدی برای حساب فعلی شما در ${storeName} یافت نشد.`
            : `No active purchases found on this ${storeName} account.`,
        });
      }
    } finally {
      setIsRestoring(false);
    }
  };

  const renderPlanPrice = (plan: ProPlanConfig): string => {
    if (plan.eligibleLaunchBatch && plan.eligibleLaunchBatch === launchBatch) {
      return isFa ? 'رایگان (۱۰۰٪ تخفیف هدیه لانچ)' : 'FREE (100% Launch Gift)';
    }
    const storeDetail = skuPrices[plan.sku];
    if (storeDetail?.price && storeDetail.price.trim().length > 0) {
      return storeDetail.price;
    }
    return formatToman(plan.fallbackPriceToman, isFa);
  };

  const freeFeatures = isFa
    ? [
        'ثبت و مدیریت یادآورهای نامحدود (همیشه رایگان)',
        'زنگ و اعلان تمام‌صفحه (همیشه رایگان)',
        'خروجی و بازیابی فایل پشتیبان (JSON) — همیشه رایگان',
        'مشاهده و بازیابی همه اطلاعات قبلی و سطل بازیافت',
      ]
    : [
        'Unlimited reminders (always free)',
        'Full-screen alarm alerts (always free)',
        'JSON backup export & import (always free)',
        'View & restore all saved data and recycle bin',
      ];

  const proFeatures = isFa
    ? [
        'ثبت و ویرایش مناسبت‌ها (رایگان در ۴۰ روز اول)',
        'ثبت و ویرایش مکان‌های GPS، حصار مکانی و رادار هوشمند',
        'ثبت و ویرایش ایده، نقاشی/دست‌خط و پیوست عکس',
        'تم‌های اختصاصی و ظاهرهای پیشرفته + آپدیت‌های بعدی رایگان برای پیشتازان',
      ]
    : [
        'Create & edit occasions (free for 40 days)',
        'GPS places, Smart Geofence alerts & radar',
        'Create & edit ideas, sketches & photo attachments',
        'Premium themes + free future updates for pioneers & gift recipients',
      ];

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: 'easeOut' }}
          className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4 bg-black/75"
          style={{ willChange: 'opacity' }}
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.985 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            style={{ willChange: 'transform, opacity' }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-stone-900 border border-stone-800 rounded-3xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden"
          >
            {/* Header */}
            <div className="px-4 py-3.5 border-b border-stone-800 flex items-center justify-between bg-stone-900/95 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-400/40 text-amber-300 flex items-center justify-center shrink-0">
                  <Crown className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-black text-sm sm:text-base text-white leading-snug">
                    {isFa ? 'نسخه حرفه‌ای یاد (YAAD Pro)' : 'YAAD Pro'}
                  </h3>
                  <p className="text-[11px] text-stone-400 leading-snug mt-0.5">
                    {!entitlement.entitlementReady
                      ? isFa
                        ? 'در حال بررسی وضعیت اشتراک...'
                        : 'Checking subscription status...'
                      : entitlement.hasPaidPro
                      ? entitlement.reason === 'paid_lifetime'
                        ? isFa
                          ? 'اشتراک دائمی روی حساب شما فعال است'
                          : 'Lifetime Pro is active on your account'
                        : isFa
                        ? `اشتراک ۱ ساله فعال (${toPersianDigits(entitlement.paidRemainingDays ?? 0)} روز باقی‌مانده)`
                        : `1-Year Pro active (${entitlement.paidRemainingDays ?? 0} days left)`
                      : entitlement.trial.isTrialActive
                      ? isFa
                        ? `${toPersianDigits(entitlement.trial.remainingDays)} روز از دوره هدیه ۴۰ روزه باقی مانده`
                        : `${entitlement.trial.remainingDays} day(s) left in your 40-day free trial`
                      : isFa
                      ? 'دوره ۴۰ روزه هدیه به پایان رسیده است'
                      : 'Your 40-day free trial has ended'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-xl text-stone-400 hover:text-white hover:bg-stone-800 transition-colors cursor-pointer"
                aria-label={isFa ? 'بستن' : 'Close'}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {blockedFeature && !entitlement.hasProAccess && (
                <div className="p-3 rounded-2xl bg-amber-500/12 border border-amber-500/35 flex items-start gap-2.5">
                  <Lock className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <div className="text-xs text-amber-100 leading-relaxed space-y-1">
                    <p className="font-bold">
                      {isFa
                        ? `«${getProFeatureLabel(blockedFeature, true)}» پس از پایان دوره ۴۰ روزه نیاز به نسخه Pro دارد.`
                        : `"${getProFeatureLabel(blockedFeature, false)}" requires YAAD Pro after the 40-day free trial.`}
                    </p>
                    <p className="text-[11px] text-amber-200/85">
                      {isFa
                        ? 'بخش یادآور و اعلان تمام‌صفحه همیشه رایگان می‌مانند و همه مناسبت‌ها، مکان‌ها و ایده‌های قبلی شما قابل مشاهده و خروجی هستند. با نسخه یک‌ساله (۹۹ هزار تومان) یا مادام‌العمر (۲۹۹ هزار تومان) دوباره فعال کنید.'
                        : 'Reminders & full-screen alarms remain free forever, and all saved data stays viewable. Upgrade via 1-Year (99,000 Toman) or Lifetime (299,000 Toman).'}
                    </p>
                  </div>
                </div>
              )}

              {!blockedFeature && !entitlement.hasPaidPro && entitlement.trial.isExpired && (
                <div className="p-3 rounded-2xl bg-amber-500/12 border border-amber-500/35 flex items-start gap-2.5">
                  <Lock className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <div className="text-xs text-amber-100 leading-relaxed space-y-1">
                    <p className="font-bold">
                      {isFa
                        ? 'دوره ۴۰ روزه هدیه به پایان رسیده است'
                        : 'Your 40-day free trial has ended'}
                    </p>
                    <p className="text-[11px] text-amber-200/85">
                      {isFa
                        ? 'ثبت مناسبت، ثبت مکان و حصار مکانی و ثبت ایده محدود شده‌اند؛ اما یادآور و اعلان تمام‌صفحه برای همیشه رایگان هستند. می‌توانید با پلن یک‌ساله (۹۹ هزار تومان) یا مادام‌العمر (۲۹۹ هزار تومان) ادامه دهید.'
                        : 'Creating occasions, locations/geofences, and ideas is now Pro-only, while reminders & full-screen alarms stay free forever. Choose 1-Year (99k) or Lifetime (299k) below.'}
                    </p>
                  </div>
                </div>
              )}

              {/* Pioneer 365-User Batch OR Gift-Recipient Banner */}
              {hasEligibleLaunchGift && launchUserNumber && (
                <div className="p-3.5 rounded-2xl bg-gradient-to-br from-emerald-950/75 via-stone-900 to-amber-950/65 border border-emerald-400/50 shadow-md space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 flex items-center justify-center shrink-0">
                        <Gift className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="text-xs sm:text-sm font-black text-emerald-300">
                          {isGiftRecipient
                            ? isFa
                              ? `اکانت هدیه دوست (طرح ${launchBatch === 1 ? 'مادام‌العمر' : 'یک‌ساله'} رایگان)`
                              : `Friend Gift Pro (${launchBatch === 1 ? 'Lifetime' : '1-Year'} Free)`
                            : launchBatch === 1
                            ? isFa
                              ? `شما نفر ${toPersianDigits(launchUserNumber)} لیست پیشتاز هستید (دسته اول ۳۶۵ نفری)`
                              : `Pioneer Batch 1 (User #${launchUserNumber} of ${LAUNCH_BATCH_1_MAX})`
                            : isFa
                            ? `شما نفر ${toPersianDigits(launchUserNumber)} لیست پیشتاز هستید (دسته دوم ۳۶۵ نفری)`
                            : `Pioneer Batch 2 (User #${launchUserNumber} of ${LAUNCH_BATCH_2_MAX})`}
                        </p>
                        <p className="text-[11px] text-stone-200 leading-relaxed mt-0.5">
                          {isGiftRecipient
                            ? isFa
                              ? `نسخه پرو ${launchBatch === 1 ? 'مادام‌العمر' : 'یک‌ساله'} با کد هدیه پیشتاز برای شما فعال است + آپدیت‌های بعدی رایگان. (امکان انتقال مجدد هدیه وجود ندارد.)`
                              : `Free ${launchBatch === 1 ? 'Lifetime' : '1-Year'} Pro activated via a pioneer gift + free future updates. (Cannot be re-gifted.)`
                            : launchBatch === 1
                            ? isFa
                              ? 'شما جزو ۳۶۵ نفر اول پیشتاز هستید: پرو مادام‌العمر رایگان + آپدیت‌های بعدی رایگان + امکان ۱ هدیه اکانت مشابه برای یک دوست از بخش تنظیمات.'
                              : 'You are in the first 365 pioneers: Free Lifetime Pro + free future updates + 1 similar gift invite for a friend in Settings.'
                            : isFa
                            ? 'شما جزو ۳۶۵ نفر دوم پیشتاز (نفر ۳۶۶ تا ۷۳۰) هستید: پرو یک‌ساله رایگان + آپدیت‌های بعدی رایگان + امکان ۱ هدیه اکانت مشابه برای یک دوست از بخش تنظیمات.'
                            : 'You are in the second 365 pioneers (366–730): Free 1-Year Pro + free future updates + 1 similar gift invite for a friend in Settings.'}
                        </p>
                      </div>
                    </div>
                  </div>
                  {!entitlement.hasPaidPro && !isGiftRecipient && (
                    <button
                      type="button"
                      disabled={
                        isClaimingGift ||
                        Boolean(busySku) ||
                        isRestoring ||
                        isRecoveringGift ||
                        isRedeemingFriendGift
                      }
                      onClick={handleClaimLaunchGift}
                      className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-stone-950 font-black text-xs shadow-md active:scale-95 transition-all cursor-pointer disabled:opacity-60"
                    >
                      {isClaimingGift
                        ? isFa
                          ? 'در حال فعال‌سازی سهمیه پیشتاز...'
                          : 'Activating pioneer gift...'
                        : launchBatch === 1
                        ? isFa
                          ? 'فعالسازی رایگان پرو مادام‌العمر (دسته اول پیشتاز)'
                          : 'Claim Free Lifetime Pro (Pioneer Batch 1)'
                        : isFa
                        ? 'فعالسازی رایگان پرو یک‌ساله (دسته دوم پیشتاز)'
                        : 'Claim Free 1-Year Pro (Pioneer Batch 2)'}
                    </button>
                  )}

                  {/* Recovery Code Display Card */}
                  {activeRecoveryCode && (
                    <div className="p-3 rounded-xl bg-stone-950/90 border border-amber-400/45 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-black text-amber-300 flex items-center gap-1.5">
                          <KeyRound className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {isFa ? 'کد بازیابی شخصی (مخصوص تعویض گوشی خودتان):' : 'Personal Recovery Code (For Reinstall/New Phone):'}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyRecoveryCode(activeRecoveryCode)}
                          className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                          <span>
                            {copiedCode
                              ? isFa
                                ? 'کپی شد!'
                                : 'Copied!'
                              : isFa
                              ? 'کپی'
                              : 'Copy'}
                          </span>
                        </button>
                      </div>
                      <div
                        dir="ltr"
                        className="px-3 py-2 rounded-lg bg-stone-900 border border-stone-800 text-center font-mono text-xs sm:text-sm font-black tracking-wider text-emerald-300 select-all whitespace-nowrap overflow-x-auto"
                      >
                        {activeRecoveryCode}
                      </div>
                      <p className="text-[11px] text-amber-200/95 leading-relaxed font-bold">
                        {isFa
                          ? isPioneer
                            ? 'این کد برای بازیابی اشتراک خودتان هنگام تعویض گوشی است (در فایل بک‌آپ JSON نیز ذخیره می‌شود). برای هدیه دادن به دوست، از بخش «هدیه اکانت» در تنظیمات کد جداگانه بسازید.'
                            : 'این کد فقط برای بازیابی اشتراک خودتان هنگام حذف برنامه یا تعویض گوشی است (در بک‌آپ JSON نیز ذخیره می‌شود).'
                          : 'Keep this code to restore your own Pro account if you reinstall or change phones (also stored in JSON backups).'}
                      </p>
                      {entitlement.launchOffer?.recoverySyncedToServer === false && (
                        <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-400/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <span className="text-[11px] text-rose-200 font-bold leading-snug">
                            {isFa
                              ? 'هشدار: این کد هنوز روی سرور ثبت نشده است (احتمالاً به‌خاطر قطعی اینترنت). پیش از حذف اپ حتماً ثبت روی سرور را بزنید.'
                              : 'Warning: This code is not synced to the server yet. Sync before uninstalling.'}
                          </span>
                          <button
                            type="button"
                            disabled={isSyncingRecoveryCode}
                            onClick={handleRetrySyncRecoveryCode}
                            className="shrink-0 px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-stone-950 font-black text-[11px] transition-colors cursor-pointer disabled:opacity-60"
                          >
                            {isSyncingRecoveryCode
                              ? isFa
                                ? 'در حال ثبت...'
                                : 'Syncing...'
                              : isFa
                              ? 'ثبت روی سرور'
                              : 'Sync Now'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {!hasEligibleLaunchGift &&
                !entitlement.hasPaidPro &&
                entitlement.launchOfferStatus === 'store_only' && (
                  <div className="p-3 rounded-2xl bg-stone-950/80 border border-stone-800 flex items-start gap-2.5">
                    <Store className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                    <p className="text-[11px] text-stone-300 leading-relaxed">
                      {isFa
                        ? 'سهمیه خودکار پیشتاز فقط در نصب مستقیم از کافه‌بازار یا مایکت فعال می‌شود. اگر کد هدیه دوستی یا کد بازیابی شخصی دارید، از کادرهای پایین همین صفحه وارد کنید.'
                        : 'Automatic pioneer quota is only allocated for installs from Cafe Bazaar or Myket. If you have a gift or recovery code, enter it below.'}
                    </p>
                  </div>
                )}

              {!hasEligibleLaunchGift &&
                !entitlement.hasPaidPro &&
                isRefreshingPioneer && (
                  <div className="p-3 rounded-2xl bg-indigo-950/35 border border-indigo-500/35 flex items-center gap-2.5">
                    <RefreshCw className="w-4 h-4 text-indigo-300 shrink-0 animate-spin" />
                    <p className="text-[11px] text-indigo-100 leading-relaxed font-bold">
                      {isFa
                        ? 'در حال استعلام وضعیت سهمیه پیشتاز از سرور...'
                        : 'Checking pioneer quota status with server...'}
                    </p>
                  </div>
                )}

              {!hasEligibleLaunchGift &&
                !entitlement.hasPaidPro &&
                !isRefreshingPioneer &&
                entitlement.launchOfferStatus === 'pending_network' && (
                  <div className="p-3 rounded-2xl bg-amber-950/30 border border-amber-500/35 space-y-2.5">
                    <div className="flex items-start gap-2.5">
                      <Gift className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                      <p className="text-[11px] text-amber-100 leading-relaxed">
                        {entitlement.launchOfferErrorCode === 'PERMISSION_DENIED'
                          ? isFa
                            ? `سرور اجازه ثبت سهمیه پیشتاز را نداد (${entitlement.launchOfferErrorDetail || 'permission-denied'}). قوانین Firestore یا پروژه فایربیس را بررسی کنید.`
                            : `Server denied pioneer registration (${entitlement.launchOfferErrorDetail || 'permission-denied'}).`
                          : entitlement.launchOfferErrorCode === 'TIMEOUT'
                          ? isFa
                            ? 'بررسی سهمیه پیشتاز زمان‌بر شد (Timeout). لطفاً اینترنت یا در صورت نیاز VPN را بررسی کرده و دوباره تلاش کنید.'
                            : 'Checking pioneer quota timed out. Please check your internet or VPN and retry.'
                          : isFa
                          ? `ارتباط با سرور سهمیه پیشتاز برقرار نشد${
                              entitlement.launchOfferErrorDetail
                                ? ` (${entitlement.launchOfferErrorDetail})`
                                : ''
                            }. اینترنت یا در صورت نیاز VPN را بررسی کرده و دوباره تلاش کنید.`
                          : `Could not reach pioneer quota server${
                              entitlement.launchOfferErrorDetail
                                ? ` (${entitlement.launchOfferErrorDetail})`
                                : ''
                            }. Check your internet or VPN and retry.`}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleRefreshPioneerStatus}
                      disabled={isRefreshingPioneer}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/45 text-amber-200 font-black text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingPioneer ? 'animate-spin' : ''}`} />
                      <span>
                        {isFa ? 'بررسی مجدد سهمیه پیشتاز' : 'Retry Pioneer Quota Check'}
                      </span>
                    </button>
                  </div>
                )}

              {!hasEligibleLaunchGift &&
                !entitlement.hasPaidPro &&
                entitlement.launchOfferStatus === 'unconfigured' && (
                  <div className="p-3 rounded-2xl bg-rose-950/35 border border-rose-500/35 flex items-start gap-2.5">
                    <Store className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
                    <p className="text-[11px] text-rose-200 leading-relaxed">
                      {isFa
                        ? 'تنظیمات فایربیس (VITE_FIREBASE_API_KEY / PROJECT_ID) در این بیلد تعریف نشده است و سهمیه پیشتاز قابل استعلام نیست.'
                        : 'Firebase configuration is missing in this build, so pioneer quota cannot be queried.'}
                    </p>
                  </div>
                )}

              {!hasEligibleLaunchGift &&
                !entitlement.hasPaidPro &&
                entitlement.launchOfferStatus === 'closed' && (
                  <div className="p-3 rounded-2xl bg-stone-950/80 border border-stone-800 flex items-start gap-2.5">
                    <Gift className="w-4 h-4 text-stone-400 shrink-0 mt-0.5" />
                    <p className="text-[11px] text-stone-300 leading-relaxed">
                      {isFa
                        ? 'ظرفیت ۷۳۰ نفره جشنواره پیشتاز در سرور تکمیل شده است. اگر کد هدیه دوستی یا کد بازیابی شخصی دارید از بخش پایین وارد کنید.'
                        : 'The 730-user pioneer launch quota is full. If you have a gift or recovery code, enter it below.'}
                    </p>
                  </div>
                )}

              {entitlement.trial.clockTampered && !entitlement.hasPaidPro && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-200 leading-relaxed">
                  {isFa
                    ? 'تغییر ساعت دستگاه به عقب شناسایی شد؛ زمان دوره آزمایشی بر اساس آخرین زمان معتبر محاسبه می‌شود.'
                    : 'Device clock rollback detected; trial progress uses the latest monotonic timestamp.'}
                </div>
              )}

              {/* Comparison */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="p-3 rounded-2xl bg-stone-950/75 border border-stone-800 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-black text-emerald-300">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>{isFa ? 'همیشه رایگان' : 'Always Free'}</span>
                  </div>
                  <ul className="space-y-1.5 text-[11px] text-stone-300">
                    {freeFeatures.map((item) => (
                      <li key={item} className="flex items-start gap-1.5 leading-snug">
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="p-3 rounded-2xl bg-indigo-950/35 border border-indigo-500/35 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-black text-amber-300">
                    <Sparkles className="w-4 h-4 shrink-0" />
                    <span>{isFa ? 'امکانات YAAD Pro' : 'YAAD Pro Features'}</span>
                  </div>
                  <ul className="space-y-1.5 text-[11px] text-stone-200">
                    {proFeatures.map((item) => (
                      <li key={item} className="flex items-start gap-1.5 leading-snug">
                        <Check className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Plans */}
              {entitlement.billingConfigured || hasEligibleLaunchGift ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs text-stone-400 px-1">
                    <span className="font-bold text-stone-300">
                      {isFa ? 'انتخاب پلن ارتقا:' : 'Select Plan:'}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-indigo-300 font-bold">
                      <Store className="w-3.5 h-3.5" />
                      <span>{storeName}</span>
                    </span>
                  </div>

                  {PRO_PLANS.map((plan) => {
                    const isPlanGiftBatch =
                      Boolean(plan.eligibleLaunchBatch) && plan.eligibleLaunchBatch === launchBatch;
                    const isAlreadyOwned =
                      entitlement.activePurchase?.productId === plan.sku ||
                      entitlement.activePurchase?.productId === plan.batchDiscountSku ||
                      entitlement.reason === 'paid_lifetime';
                    const isBusy = busySku === plan.sku || (isPlanGiftBatch && isClaimingGift);
                    const canPurchaseThisPlan =
                      entitlement.billingConfigured || isPlanGiftBatch;

                    return (
                      <div
                        key={plan.sku}
                        className={`p-3.5 rounded-2xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          isPlanGiftBatch
                            ? 'bg-gradient-to-br from-emerald-500/15 to-amber-500/12 border-emerald-400/55'
                            : plan.id === 'lifetime'
                            ? 'bg-gradient-to-br from-amber-500/12 to-indigo-500/12 border-amber-400/45'
                            : 'bg-stone-950/80 border-stone-800'
                        }`}
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-black text-white">
                              {isFa ? plan.titleFa : plan.titleEn}
                            </span>
                            {isPlanGiftBatch ? (
                              <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[10px] font-black">
                                {isFa ? '۱۰۰٪ تخفیف دسته ۳۶۵ نفری' : '100% Off Batch Gift'}
                              </span>
                            ) : (
                              plan.badgeFa && (
                                <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/35 text-amber-300 text-[10px] font-black">
                                  {isFa ? plan.badgeFa : plan.badgeEn}
                                </span>
                              )
                            )}
                          </div>
                          <p className="text-[11px] text-stone-400 leading-relaxed">
                            {isFa ? plan.subtitleFa : plan.subtitleEn}
                          </p>
                          <p className="text-sm font-black text-emerald-300 pt-0.5">
                            {renderPlanPrice(plan)}
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={
                            Boolean(busySku) ||
                            isClaimingGift ||
                            isRestoring ||
                            isRecoveringGift ||
                            isAlreadyOwned ||
                            !canPurchaseThisPlan
                          }
                          onClick={() => handleBuy(plan)}
                          className={`min-h-[44px] px-4 py-2 rounded-xl font-black text-xs transition-all shrink-0 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                            isAlreadyOwned
                              ? 'bg-emerald-600/25 border border-emerald-500/45 text-emerald-300'
                              : isPlanGiftBatch
                              ? 'bg-emerald-500 hover:bg-emerald-400 text-stone-950 shadow-md active:scale-95'
                              : plan.id === 'lifetime'
                              ? 'bg-amber-500 hover:bg-amber-400 text-stone-950 shadow-md active:scale-95'
                              : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-md active:scale-95'
                          }`}
                        >
                          {isBusy ? (
                            <span>{isFa ? 'در حال اتصال...' : 'Connecting...'}</span>
                          ) : isAlreadyOwned ? (
                            <>
                              <Check className="w-4 h-4" />
                              <span>{isFa ? 'فعال است' : 'Active'}</span>
                            </>
                          ) : isPlanGiftBatch ? (
                            <span>{isFa ? 'فعال‌سازی رایگان هدیه' : 'Claim Free Gift'}</span>
                          ) : (
                            <span>
                              {isFa ? `خرید از ${storeName}` : `Buy via ${storeName}`}
                            </span>
                          )}
                        </button>
                      </div>
                    );
                  })}

                  {entitlement.billingConfigured && (
                    <button
                      type="button"
                      disabled={
                        Boolean(busySku) || isRestoring || isClaimingGift || isRecoveringGift
                      }
                      onClick={handleRestore}
                      className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-stone-950 hover:bg-stone-800 border border-stone-800 text-stone-300 font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isRestoring ? 'animate-spin' : ''}`} />
                      <span>
                        {isRestoring
                          ? isFa
                            ? `در حال بررسی سوابق ${storeName}...`
                            : `Checking ${storeName}...`
                          : isFa
                          ? 'بازیابی خریدهای قبلی'
                          : 'Restore Purchases'}
                      </span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="p-3.5 rounded-2xl bg-stone-950/80 border border-stone-800 text-xs text-stone-300 leading-relaxed space-y-1">
                  <p className="font-bold text-white flex items-center gap-1.5">
                    <Store className="w-4 h-4 text-indigo-400 shrink-0" />
                    <span>
                      {entitlement.store === 'none'
                        ? isFa
                          ? 'پرداخت درون‌برنامه‌ای در نسخه وب غیرفعال است'
                          : 'In-app billing is unavailable in the Web build'
                        : isFa
                        ? `درگاه پرداخت ${storeName} در این بیلد پیکربندی نشده است`
                        : `${storeName} billing key is not configured in this build`}
                    </span>
                  </p>
                  <p className="text-[11px] text-stone-400">
                    {isFa
                      ? 'برای خرید و فعال‌سازی نسخه Pro، از نسخه رسمی منتشرشده در کافه‌بازار یا مایکت استفاده کنید.'
                      : 'Install the official signed release from Cafe Bazaar or Myket to unlock Pro.'}
                  </p>
                </div>
              )}

              {/* Redeem One-Time Friend Gift Code / Link */}
              {!isPioneer && !isGiftRecipient && entitlement.reason !== 'paid_lifetime' && (
                <div className="p-3.5 rounded-2xl bg-gradient-to-br from-emerald-950/45 to-stone-950/90 border border-emerald-500/35 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-black text-emerald-300">
                    <Gift className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>
                      {isFa ? 'فعال‌سازی هدیه اکانت از طرف دوست' : 'Redeem a Friend Gift Code or Link'}
                    </span>
                  </div>
                  <p className="text-[11px] text-stone-300 leading-relaxed">
                    {isFa
                      ? 'اگر یکی از دوستان پیشتاز شما کد یا لینک هدیه یک‌بارمصرف (YAAD-GIFT-XXXX-XXXX-XXXX یا yaad://gift?...) برایتان فرستاده، اینجا وارد کنید تا نسخه Pro رایگان و آپدیت‌های بعدی برایتان فعال شود:'
                      : 'If a pioneer friend sent you a one-time gift code or link (YAAD-GIFT-XXXX-XXXX-XXXX), paste it below to unlock free Pro + future updates:'}
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      dir="ltr"
                      value={friendGiftInput}
                      onChange={(e) => setFriendGiftInput(e.target.value)}
                      placeholder="YAAD-GIFT-XXXX-XXXX-XXXX"
                      className="flex-1 min-h-[40px] px-3 py-1.5 rounded-xl bg-stone-900 border border-stone-700 text-xs font-mono text-white placeholder:text-stone-500 focus:outline-none focus:border-emerald-400"
                    />
                    <button
                      type="button"
                      disabled={
                        !friendGiftInput.trim() ||
                        isRedeemingFriendGift ||
                        isRecoveringGift ||
                        isClaimingGift ||
                        isRestoring ||
                        Boolean(busySku)
                      }
                      onClick={handleRedeemFriendGift}
                      className="min-h-[40px] px-4 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-stone-950 font-black text-xs transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isRedeemingFriendGift
                        ? isFa
                          ? 'در حال فعال‌سازی...'
                          : 'Activating...'
                        : isFa
                        ? 'فعال‌سازی کد هدیه'
                        : 'Activate Gift'}
                    </button>
                  </div>
                </div>
              )}

              {/* Recover Personal Launch Gift with One-Time Recovery Code */}
              {!entitlement.launchOffer?.claimedGift && (
                <div className="p-3.5 rounded-2xl bg-stone-950/80 border border-stone-800 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-black text-stone-200">
                    <KeyRound className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>
                      {isFa ? 'بازیابی سهمیه قبلی خودتان در گوشی جدید' : 'Recover Your Own Previous Gift'}
                    </span>
                  </div>
                  <p className="text-[11px] text-stone-400 leading-relaxed">
                    {isFa
                      ? 'اگر قبلاً خودتان سهمیه پیشتاز یا هدیه دریافت کرده بودید و برنامه را دوباره نصب کرده‌اید، کد بازیابی شخصی (YAAD-XXXX-XXXX-XXXX) خود را وارد کنید:'
                      : 'If you previously claimed a pioneer or gifted account and reinstalled the app, enter your personal recovery code (YAAD-XXXX-XXXX-XXXX):'}
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      dir="ltr"
                      value={recoveryInput}
                      onChange={(e) => setRecoveryInput(e.target.value)}
                      placeholder="YAAD-XXXX-XXXX-XXXX"
                      className="flex-1 min-h-[40px] px-3 py-1.5 rounded-xl bg-stone-900 border border-stone-700 text-xs font-mono text-white placeholder:text-stone-500 focus:outline-none focus:border-amber-400"
                    />
                    <button
                      type="button"
                      disabled={
                        !recoveryInput.trim() ||
                        isRecoveringGift ||
                        isRedeemingFriendGift ||
                        isClaimingGift ||
                        isRestoring ||
                        Boolean(busySku)
                      }
                      onClick={handleRecoverWithCode}
                      className="min-h-[40px] px-4 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-black text-xs transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isRecoveringGift
                        ? isFa
                          ? 'در حال بازیابی...'
                          : 'Recovering...'
                        : isFa
                        ? 'بازیابی حساب'
                        : 'Recover Account'}
                    </button>
                  </div>
                </div>
              )}

              {/* Explicit Access & Pioneer Launch Offer Terms Disclosure */}
              <div className="p-3 rounded-2xl bg-stone-950/60 border border-stone-800/80 text-[11px] text-stone-400 leading-relaxed space-y-1">
                <p className="font-bold text-stone-300">
                  {isFa ? 'قوانین شفاف دسترسی و سهمیه پیشتاز:' : 'Transparent Access & Pioneer Terms:'}
                </p>
                <p>
                  {isFa
                    ? '• بخش یادآور، اعلان تمام‌صفحه و پشتیبان‌گیری JSON برای همیشه رایگان هستند. ثبت مناسبت، مکان/حصار مکانی و ایده تا ۴۰ روز رایگان بوده و پس از آن با نسخه یک‌ساله (۹۹ هزار تومان) یا مادام‌العمر (۲۹۹ هزار تومان) باز می‌شوند.'
                    : '• Reminders, full-screen alarms & JSON backup are free forever. Occasions, locations/geofences & ideas are free for 40 days, then unlock via 1-Year (99k) or Lifetime (299k) Pro.'}
                </p>
                <p>
                  {isFa
                    ? '• ۳۶۵ نفر اول پیشتاز: پرو مادام‌العمر رایگان + ۱ هدیه اکانت مشابه یک‌بارمصرف. ۳۶۵ نفر دوم (نفر ۳۶۶ تا ۷۳۰): پرو یک‌ساله رایگان + ۱ هدیه اکانت مشابه یک‌بارمصرف.'
                    : '• First 365 pioneers: Free Lifetime Pro + 1 similar gift invite. Second 365 (366–730): Free 1-Year Pro + 1 similar gift invite.'}
                </p>
                <p>
                  {isFa
                    ? '• همه آپدیت‌های بعدی برنامه برای دارندگان پیشتاز و هدیه‌گیرنده رایگان است. کد/لینک هدیه یک‌بارمصرف بوده و دریافت‌کننده هدیه امکان انتقال مجدد آن را ندارد.'
                    : '• Future app updates are free for pioneers & gift recipients. Friend gift codes/links are one-time use and cannot be re-gifted.'}
                </p>
              </div>

              {feedback && (
                <div
                  className={`p-3 rounded-xl text-xs font-bold leading-relaxed ${
                    feedback.type === 'success'
                      ? 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-300'
                      : feedback.type === 'error'
                      ? 'bg-rose-500/15 border border-rose-500/40 text-rose-300'
                      : 'bg-indigo-500/15 border border-indigo-500/40 text-indigo-200'
                  }`}
                >
                  {feedback.text}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-4 py-3 border-t border-stone-800 bg-stone-900/95 flex justify-end shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] px-5 py-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-stone-200 font-bold text-xs transition-colors cursor-pointer"
              >
                {isFa ? 'بستن' : 'Close'}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
