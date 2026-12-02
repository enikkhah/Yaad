import React, { useEffect, useRef, useState } from 'react';
import { 
  MapPin, 
  ExternalLink, 
  Navigation, 
  Trash2, 
  Copy, 
  Check, 
  Image as ImageIcon, 
  Calendar, 
  Loader2,
  Pencil,
  Lightbulb,
  Radio,
  Crosshair
} from 'lucide-react';
import { SavedLocation } from '../types';
import { formatJalaliFull, toPersianDigits } from '../utils/jalali';
import { AppLanguage, formatSavedLocationTitle } from '../utils/i18n';
import { calculateHaversineDistance } from '../utils/geofenceManager';
import { ProBadge } from './ProBadge';

interface SavedLocationCardProps {
  location: SavedLocation;
  onDelete: (id: string) => void;
  onEdit?: (location: SavedLocation) => void;
  onCreateIdeaFromLocation?: (location: SavedLocation) => void;
  onViewPhoto?: (url: string) => void;
  language?: AppLanguage;
  userPosition?: { latitude: number; longitude: number } | null;
  onToggleCheckpoint?: (locationId: string) => void;
  onUpdateGeofence?: (locationId: string, updates: { radius?: number; triggerOn?: 'enter' | 'exit' }) => void;
  hasProAccess?: boolean;
  onRequirePro?: (feature: 'locations' | 'geofence') => void;
}

export const SavedLocationCard: React.FC<SavedLocationCardProps> = ({
  location,
  onDelete,
  onEdit,
  onCreateIdeaFromLocation,
  onViewPhoto,
  language = 'fa',
  userPosition = null,
  onToggleCheckpoint,
  onUpdateGeofence,
  hasProAccess = true,
  onRequirePro,
}) => {
  const isEn = language === 'en';
  const [copied, setCopied] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [editingGeofenceField, setEditingGeofenceField] = useState<'radius' | 'triggerOn' | null>(null);
  const [draftRadius, setDraftRadius] = useState<string>(String(location.geofence?.radius || 100));
  const [isRadiusInputFocused, setIsRadiusInputFocused] = useState(false);
  const radiusEditorRef = useRef<HTMLDivElement>(null);
  const radiusInputRef = useRef<HTMLInputElement>(null);
  const formattedDate = formatJalaliFull(location.createdAt, language);
  const displayTitle = formatSavedLocationTitle(location.title, language);

  useEffect(() => {
    if (editingGeofenceField !== 'radius' || !isRadiusInputFocused) {
      return;
    }

    const prevBodyPaddingBottom = document.body.style.paddingBottom;

    const keepInputAboveKeyboard = () => {
      const targetEl = radiusEditorRef.current || radiusInputRef.current;
      if (!targetEl) return;

      const vv = window.visualViewport;
      const visibleTop = vv ? vv.offsetTop : 0;
      const visibleHeight = vv ? vv.height : window.innerHeight;
      const visibleBottom = visibleTop + visibleHeight;
      const estimatedKeyboardHeight = Math.max(
        340,
        window.innerHeight - visibleHeight + 120
      );

      document.body.style.paddingBottom = `${estimatedKeyboardHeight}px`;

      const rect = targetEl.getBoundingClientRect();
      if (rect.bottom > visibleBottom - 20 || rect.top < visibleTop + 12) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        window.setTimeout(() => {
          const vvLater = window.visualViewport;
          const visBotLater = vvLater ? vvLater.offsetTop + vvLater.height : window.innerHeight;
          const rectLater = targetEl.getBoundingClientRect();
          if (rectLater.bottom > visBotLater - 18) {
            window.scrollBy({
              top: rectLater.bottom - (visBotLater - 26),
              behavior: 'smooth',
            });
          } else if (rectLater.top < (vvLater ? vvLater.offsetTop : 0) + 12) {
            window.scrollBy({
              top: rectLater.top - ((vvLater ? vvLater.offsetTop : 0) + 20),
              behavior: 'smooth',
            });
          }
        }, 90);
      }
    };

    keepInputAboveKeyboard();
    const t1 = window.setTimeout(keepInputAboveKeyboard, 140);
    const t2 = window.setTimeout(keepInputAboveKeyboard, 320);
    const t3 = window.setTimeout(keepInputAboveKeyboard, 520);

    const vv = window.visualViewport;
    vv?.addEventListener('resize', keepInputAboveKeyboard);
    vv?.addEventListener('scroll', keepInputAboveKeyboard);
    window.addEventListener('resize', keepInputAboveKeyboard);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      vv?.removeEventListener('resize', keepInputAboveKeyboard);
      vv?.removeEventListener('scroll', keepInputAboveKeyboard);
      window.removeEventListener('resize', keepInputAboveKeyboard);
      document.body.style.paddingBottom = prevBodyPaddingBottom;
    };
  }, [editingGeofenceField, isRadiusInputFocused]);

  const copyToClipboard = () => {
    const textToCopy = `${displayTitle}\nCoordinates: ${location.latitude}, ${location.longitude}\nGoogle Maps: ${location.googleMapsUrl}`;
    navigator.clipboard.writeText(textToCopy);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const googleDirectionsUrl = `https://www.google.com/maps/dir/?api=1&destination=${location.latitude},${location.longitude}`;

  // Geofence Checkpoint calculations
  const hasGeofence = !!location.geofence;
  const isCheckpointActive = location.geofence?.enabled === true;
  const radius = location.geofence?.radius || 100;
  const triggerOn = location.geofence?.triggerOn === 'exit' ? 'exit' : 'enter';

  const distance = userPosition
    ? calculateHaversineDistance(
        userPosition.latitude,
        userPosition.longitude,
        location.latitude,
        location.longitude
      )
    : null;

  const isInside = distance !== null ? distance <= radius : null;

  const triggerOnText = triggerOn === 'exit'
    ? (isEn ? 'On Departure' : 'خروج از محدوده')
    : (isEn ? 'On Arrival' : 'ورود به محدوده');

  return (
    <div 
      className="bg-stone-900 border border-stone-800 hover:border-stone-700 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3 transition-all group flex flex-col justify-between" 
      dir={isEn ? 'ltr' : 'rtl'}
    >
      <div className="space-y-3">
        {/* Header: Title, Date, Actions */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <div className="w-8 h-8 rounded-xl border border-stone-700 bg-stone-800 text-stone-400 flex items-center justify-center flex-shrink-0 mt-0.5">
              <MapPin className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <h4 className="font-black text-base sm:text-lg text-white leading-snug tracking-tight line-clamp-2">
                  {displayTitle}
                </h4>
                {isCheckpointActive && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold border border-emerald-500/40 flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    <span>{isEn ? 'Geofence' : 'حصار مکانی'}</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-stone-400 mt-0.5">
                <Calendar className="w-3 h-3 text-stone-500" />
                <span>{formattedDate}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {onEdit && (
              <button
                type="button"
                onClick={() => {
                  if (!hasProAccess && onRequirePro) {
                    onRequirePro('locations');
                    return;
                  }
                  onEdit(location);
                }}
                className="p-2 rounded-xl text-stone-400 hover:text-indigo-400 hover:bg-stone-800 transition-colors cursor-pointer flex items-center gap-1"
                title={isEn ? 'Edit place' : 'ویرایش مکان'}
              >
                <Pencil className="w-4 h-4" />
                <ProBadge locked={!hasProAccess} />
              </button>
            )}
            <button
              type="button"
              onClick={() => onDelete(location.id)}
              className="p-2 rounded-xl text-stone-400 hover:text-red-400 hover:bg-stone-800 transition-colors cursor-pointer"
              title={isEn ? 'Delete place' : 'حذف مکان'}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Photo Thumbnail if present */}
        {location.photoUrl && (
          <div 
            onClick={() => onViewPhoto && onViewPhoto(location.photoUrl!)}
            className="relative rounded-xl overflow-hidden aspect-video bg-stone-950 border border-stone-800/80 cursor-pointer group/img"
          >
            {!imgLoaded && (
              <div className="absolute inset-0 flex items-center justify-center text-stone-500 gap-1 text-xs">
                <Loader2 className="w-4 h-4 animate-spin text-teal-400" />
                <span>{isEn ? 'Loading image...' : 'بارگذاری تصویر...'}</span>
              </div>
            )}
            <img
              src={location.photoUrl}
              alt={location.title}
              loading="lazy"
              decoding="async"
              onLoad={() => setImgLoaded(true)}
              className={`w-full h-full object-cover group-hover/img:scale-105 transition-transform duration-300 ${
                imgLoaded ? 'opacity-100' : 'opacity-0'
              }`}
            />
            <div className="absolute inset-0 bg-black/35 opacity-0 group-hover/img:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-bold gap-1 backdrop-blur-[1px]">
              <ImageIcon className="w-4 h-4" />
              <span>{isEn ? 'Enlarge' : 'مشاهده بزرگنمایی'}</span>
            </div>
          </div>
        )}

        {/* Description Note if present */}
        {location.description && (
          <p className="text-xs text-stone-200 whitespace-pre-wrap leading-relaxed bg-stone-950/70 p-2.5 rounded-xl border border-stone-800/60 font-sans">
            {location.description}
          </p>
        )}

        {/* Address & Coordinates */}
        <div className="space-y-1.5 text-[11px] bg-stone-950/40 p-2 rounded-xl border border-stone-800/40">
          <div className="flex items-center justify-between text-stone-400">
            <span className="font-mono text-teal-400 font-semibold">
              {isEn 
                ? `${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}`
                : `${toPersianDigits(location.latitude.toFixed(5))}, ${toPersianDigits(location.longitude.toFixed(5))}`}
            </span>
            {location.accuracy && (
              <span className="text-[10px] text-stone-500">
                {isEn 
                  ? `Accuracy: ±${Math.round(location.accuracy)}m`
                  : `دقت GPS: ±${toPersianDigits(Math.round(location.accuracy))} متر`}
              </span>
            )}
          </div>
          {location.address && (
            <p className="text-stone-300 text-[11px] leading-relaxed line-clamp-2">
              {location.address}
            </p>
          )}
        </div>

        {/* GEOFENCE SUB-FEATURE BOX (زیرمجموعه حصار مکانی و اعلام ورود/خروج) */}
        {hasGeofence ? (
          <div className={`p-3.5 sm:p-4 rounded-2xl border-2 text-xs space-y-2.5 transition-all shadow-md ${
            isCheckpointActive
              ? 'bg-emerald-950/45 border-emerald-500/60 ring-1 ring-emerald-500/20'
              : 'bg-stone-950/90 border-stone-700/80 text-stone-400'
          }`}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Radio className={`w-4 h-4 ${isCheckpointActive ? 'text-emerald-400 animate-pulse' : 'text-stone-500'}`} />
                <span className="font-black text-white text-xs sm:text-sm">
                  {isCheckpointActive 
                    ? (isEn ? 'Geofence' : 'حصار مکانی') 
                    : (isEn ? 'Geofence (Paused)' : 'حصار مکانی (غیرفعال)')}
                </span>
              </div>

              {/* Sliding Activation Toggle Switch */}
              {onToggleCheckpoint && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={isCheckpointActive}
                  onClick={() => {
                    if (!hasProAccess && onRequirePro) {
                      onRequirePro('geofence');
                      return;
                    }
                    onToggleCheckpoint(location.id);
                  }}
                  className={`flex items-center gap-2 px-2 py-1 rounded-xl border transition-all cursor-pointer group/sw shrink-0 focus:outline-none ${
                    isCheckpointActive
                      ? 'bg-emerald-500/15 border-emerald-400/60 hover:border-emerald-300'
                      : 'bg-stone-900/90 border-stone-700 hover:border-stone-500'
                  }`}
                  title={isCheckpointActive ? (isEn ? 'Pause Geofence' : 'غیرفعال کردن حصار مکانی') : (isEn ? 'Activate Geofence' : 'فعال‌سازی حصار مکانی')}
                >
                  {!hasProAccess && <ProBadge locked={!hasProAccess} />}
                  <span
                    className={`text-[10px] font-black transition-colors ${
                      isCheckpointActive ? 'text-emerald-300' : 'text-stone-400 group-hover/sw:text-stone-200'
                    }`}
                  >
                    {isCheckpointActive ? (isEn ? 'On' : 'روشن') : (isEn ? 'Off' : 'خاموش')}
                  </span>
                  <div
                    dir="ltr"
                    className={`w-11 h-6 rounded-full border-2 p-0.5 flex items-center transition-all duration-200 shadow-inner ${
                      isCheckpointActive
                        ? 'bg-emerald-500 border-emerald-200 justify-end shadow-[0_0_10px_rgba(16,185,129,0.5)]'
                        : 'bg-stone-700 border-stone-500 justify-start group-hover/sw:border-stone-300'
                    }`}
                  >
                    <span
                      style={{ backgroundColor: '#FFFFFF' }}
                      className="w-4 h-4 rounded-full !bg-white shadow-md transition-all duration-200"
                    />
                  </div>
                </button>
              )}
            </div>

            {/* Checkpoint Details: Radius and Trigger condition (clickable to edit inline) */}
            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  if (!onUpdateGeofence) return;
                  if (!hasProAccess && onRequirePro) {
                    onRequirePro('geofence');
                    return;
                  }
                  if (editingGeofenceField === 'radius') {
                    setEditingGeofenceField(null);
                  } else {
                    setDraftRadius(String(radius));
                    setEditingGeofenceField('radius');
                  }
                }}
                className={`p-1.5 rounded-lg border flex items-center justify-between gap-1 text-start transition-colors ${
                  onUpdateGeofence ? 'cursor-pointer hover:border-emerald-500/60' : ''
                } ${
                  editingGeofenceField === 'radius'
                    ? 'bg-emerald-500/15 border-emerald-400/70'
                    : 'bg-stone-900/80 border-stone-800/80'
                }`}
                title={isEn ? 'Click to edit radius' : 'برای ویرایش شعاع کلیک کنید'}
              >
                <span className="text-stone-400">{isEn ? 'Radius:' : 'شعاع محدوده:'}</span>
                <span className="font-mono font-bold text-emerald-300">
                  {radius >= 1000
                    ? isEn
                      ? `${Number((radius / 1000).toFixed(2))}km`
                      : `${toPersianDigits(Number((radius / 1000).toFixed(2)))} کیلومتر`
                    : isEn
                    ? `${radius}m`
                    : `${toPersianDigits(radius)} متر`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!onUpdateGeofence) return;
                  if (!hasProAccess && onRequirePro) {
                    onRequirePro('geofence');
                    return;
                  }
                  setEditingGeofenceField((prev) => (prev === 'triggerOn' ? null : 'triggerOn'));
                }}
                className={`p-1.5 rounded-lg border flex items-center justify-between gap-1 text-start transition-colors ${
                  onUpdateGeofence ? 'cursor-pointer hover:border-emerald-500/60' : ''
                } ${
                  editingGeofenceField === 'triggerOn'
                    ? 'bg-emerald-500/15 border-emerald-400/70'
                    : 'bg-stone-900/80 border-stone-800/80'
                }`}
                title={isEn ? 'Click to edit condition' : 'برای ویرایش شرط اعلام کلیک کنید'}
              >
                <span className="text-stone-400">{isEn ? 'Condition:' : 'شرط اعلام:'}</span>
                <span className="font-bold text-emerald-300 text-[10px] truncate">
                  {triggerOnText}
                </span>
              </button>
            </div>

            {/* Inline Radius Editor */}
            {onUpdateGeofence && editingGeofenceField === 'radius' && (
              <div
                ref={radiusEditorRef}
                className="p-2.5 rounded-xl bg-stone-900/95 border border-emerald-500/40 space-y-2 animate-in fade-in duration-150"
              >
                <div className="grid grid-cols-3 gap-1.5">
                  {[100, 500, 1000, 5000, 10000, 25000].map((rVal) => (
                    <button
                      key={rVal}
                      type="button"
                      onClick={() => {
                        setIsRadiusInputFocused(false);
                        onUpdateGeofence(location.id, { radius: rVal });
                        setEditingGeofenceField(null);
                      }}
                      className={`py-1.5 px-1 rounded-lg text-[11px] font-bold transition-all text-center border cursor-pointer ${
                        radius === rVal
                          ? 'bg-emerald-500 text-stone-950 border-emerald-400 font-black'
                          : 'bg-stone-950 hover:bg-stone-800 text-stone-300 border-stone-800'
                      }`}
                    >
                      {isEn
                        ? (rVal >= 1000 ? `${rVal / 1000}km` : `${rVal}m`)
                        : (rVal >= 1000 ? `${toPersianDigits(rVal / 1000)} کیلومتر` : `${toPersianDigits(rVal)} متر`)}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    ref={radiusInputRef}
                    type="number"
                    inputMode="numeric"
                    min={10}
                    max={25000}
                    dir="ltr"
                    value={draftRadius}
                    onFocus={() => setIsRadiusInputFocused(true)}
                    onBlur={() => {
                      window.setTimeout(() => {
                        if (document.activeElement !== radiusInputRef.current) {
                          setIsRadiusInputFocused(false);
                        }
                      }, 120);
                    }}
                    onChange={(e) => setDraftRadius(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const parsed = Number(draftRadius);
                        if (Number.isFinite(parsed) && parsed >= 10) {
                          setIsRadiusInputFocused(false);
                          onUpdateGeofence(location.id, {
                            radius: Math.max(10, Math.min(25000, Math.round(parsed))),
                          });
                          setEditingGeofenceField(null);
                        }
                      }
                    }}
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-stone-950 border border-stone-700 text-white font-mono text-xs focus:outline-none focus:border-emerald-500 scroll-mb-24"
                    placeholder={isEn ? 'Meters (10-25000)' : 'متر (۱۰ تا ۲۵۰۰۰)'}
                  />
                  <span className="text-[10px] text-stone-400 shrink-0">{isEn ? 'm' : 'متر'}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const parsed = Number(draftRadius);
                      if (Number.isFinite(parsed) && parsed >= 10) {
                        setIsRadiusInputFocused(false);
                        onUpdateGeofence(location.id, {
                          radius: Math.max(10, Math.min(25000, Math.round(parsed))),
                        });
                        setEditingGeofenceField(null);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-stone-950 font-black text-[11px] cursor-pointer transition-colors shrink-0"
                  >
                    {isEn ? 'Save' : 'ثبت'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsRadiusInputFocused(false);
                      setEditingGeofenceField(null);
                    }}
                    className="px-2 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-300 font-bold text-[11px] cursor-pointer transition-colors shrink-0"
                  >
                    {isEn ? 'Cancel' : 'بستن'}
                  </button>
                </div>
              </div>
            )}

            {/* Inline Trigger Condition Editor */}
            {onUpdateGeofence && editingGeofenceField === 'triggerOn' && (
              <div className="p-2 rounded-xl bg-stone-900/95 border border-emerald-500/40 grid grid-cols-2 gap-1.5 animate-in fade-in duration-150">
                <button
                  type="button"
                  onClick={() => {
                    onUpdateGeofence(location.id, { triggerOn: 'enter' });
                    setEditingGeofenceField(null);
                  }}
                  className={`py-2 px-2 rounded-lg border text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    triggerOn === 'enter'
                      ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300 font-black'
                      : 'bg-stone-950 border-stone-800 text-stone-300 hover:bg-stone-800'
                  }`}
                >
                  <span>🟢</span>
                  <span>{isEn ? 'On Arrival' : 'ورود به محدوده'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onUpdateGeofence(location.id, { triggerOn: 'exit' });
                    setEditingGeofenceField(null);
                  }}
                  className={`py-2 px-2 rounded-lg border text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    triggerOn === 'exit'
                      ? 'bg-indigo-500/20 border-indigo-500 text-indigo-300 font-black'
                      : 'bg-stone-950 border-stone-800 text-stone-300 hover:bg-stone-800'
                  }`}
                >
                  <span>🔴</span>
                  <span>{isEn ? 'On Departure' : 'خروج از محدوده'}</span>
                </button>
              </div>
            )}

            {/* Live Distance to Checkpoint */}
            {distance !== null && (
              <div className={`p-1.5 rounded-lg border flex items-center justify-between text-[11px] ${
                isInside 
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300' 
                  : 'bg-stone-900/80 border-stone-800 text-stone-300'
              }`}>
                <span className="flex items-center gap-1 text-stone-400">
                  <Crosshair className="w-3 h-3 text-teal-400" />
                  <span>{isEn ? 'Your distance:' : 'فاصله شما:'}</span>
                </span>
                <span className="font-bold font-mono">
                  {isEn ? `${distance} meters` : `${toPersianDigits(distance)} متر`}
                  {' '}
                  <span className={isInside ? 'text-emerald-400 font-extrabold' : 'text-stone-400'}>
                    ({isInside ? (isEn ? 'Inside' : '🟢 داخل محدوده') : (isEn ? 'Outside' : 'خارج از محدوده')})
                  </span>
                </span>
              </div>
            )}
          </div>
        ) : (
          /* Button to add checkpoint to this location */
          onEdit && (
            <button
              type="button"
              onClick={() => {
                if (!hasProAccess && onRequirePro) {
                  onRequirePro('geofence');
                  return;
                }
                onEdit(location);
              }}
              className="w-full min-h-[46px] py-2.5 px-3.5 rounded-2xl border-2 border-dashed border-emerald-500/40 bg-emerald-950/20 hover:bg-emerald-950/40 hover:border-emerald-400/70 text-emerald-200 text-xs sm:text-sm font-black flex items-center justify-center gap-2 transition-all cursor-pointer shadow-sm"
            >
              <Radio className="w-4 h-4 text-emerald-400" />
              <span>{isEn ? '+ Geofence' : '+ حصار مکانی'}</span>
              <ProBadge locked={!hasProAccess} />
            </button>
          )
        )}
      </div>

      {/* Footer Quick Action Buttons */}
      <div className="pt-2.5 border-t border-stone-800/80 flex flex-col gap-2 text-xs">
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5">
            {/* Directions Button */}
            <a
              href={googleDirectionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-xs font-bold transition-all active:scale-95"
              title={isEn ? 'Open directions in Google Maps' : 'مسیریابی در نقشه گوگل'}
            >
              <Navigation className="w-3.5 h-3.5" />
              <span>{isEn ? 'Directions' : 'مسیریابی'}</span>
            </a>

            {/* Copy Coordinates */}
            <button
              type="button"
              onClick={copyToClipboard}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-stone-800 hover:bg-stone-700 text-stone-300 hover:text-white border border-stone-700 text-xs font-medium transition-colors active:scale-95 cursor-pointer"
              title={isEn ? 'Copy coordinates and link' : 'کپی لینک و مشخصات'}
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400">{isEn ? 'Copied' : 'کپی شد'}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-stone-400" />
                  <span>{isEn ? 'Copy' : 'کپی'}</span>
                </>
              )}
            </button>

            {/* Note / Idea Link if available */}
            {onCreateIdeaFromLocation && (
              <button
                type="button"
                onClick={() => onCreateIdeaFromLocation(location)}
                className="px-2 py-1.5 rounded-xl bg-stone-800 hover:bg-stone-700 text-stone-300 hover:text-white border border-stone-700 text-xs font-medium transition-colors cursor-pointer"
                title={isEn ? 'Create Idea note' : 'ایجاد یادداشت'}
              >
                <Lightbulb className="w-3.5 h-3.5 text-stone-400" />
              </button>
            )}
          </div>

          {/* View on Google Maps Link */}
          <a
            href={location.googleMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 text-[11px] text-stone-400 hover:text-indigo-400 transition-colors"
            title={isEn ? 'View on Google Maps' : 'مشاهده در گوگل‌مپ'}
          >
            <span>{isEn ? 'View Map' : 'مشاهده'}</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>
    </div>
  );
};
