import React, { useState } from 'react';
import { IdeaNote } from '../types';
import { AppLanguage } from '../utils/i18n';
import { 
  Trash2, 
  Video, 
  PenTool, 
  Cloud, 
  Calendar,
  Volume2,
  Tag,
  Briefcase,
  Heart,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Bell
} from 'lucide-react';
import { formatJalaliFull } from '../utils/jalali';
import { usePersistentMediaUrl } from '../utils/mediaStorage';
import { isNativeAndroidApp } from '../utils/nativePermissions';
import { ProBadge } from './ProBadge';

interface IdeaCardProps {
  idea: IdeaNote;
  onDelete: (id: string) => void;
  onEdit?: (idea: IdeaNote) => void;
  onSetReminder?: (idea: IdeaNote) => void;
  onViewImage?: (url: string) => void;
  language?: AppLanguage;
  hasProAccess?: boolean;
}

export const IdeaCard: React.FC<IdeaCardProps> = ({ idea, onDelete, onEdit, onSetReminder, onViewImage, language = 'fa', hasProAccess = true }) => {
  const [drawingLoaded, setDrawingLoaded] = useState(false);
  const resolvedAudioUrl = usePersistentMediaUrl(idea.audioRecordUrl);
  const resolvedVideoUrl = usePersistentMediaUrl(idea.videoRecordUrl);

  const getCategoryBadge = () => {
    switch (idea.category) {
      case 'work':
        return (
          <span className="flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-lg bg-stone-800/80 text-stone-300 border border-stone-700/60 font-medium">
            <Briefcase className="w-3.5 h-3.5 text-stone-400" /> {language === 'en' ? 'Work' : 'کاری'}
          </span>
        );
      case 'family':
        return (
          <span className="flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-lg bg-stone-800/80 text-stone-300 border border-stone-700/60 font-medium">
            <Heart className="w-3.5 h-3.5 text-stone-400" /> {language === 'en' ? 'Family' : 'خانواده'}
          </span>
        );
      default:
        return (
          <span className="flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-lg bg-stone-800/80 text-stone-300 border border-stone-700/60 font-medium">
            <Tag className="w-3.5 h-3.5 text-stone-400" /> {language === 'en' ? 'Personal/Other' : 'شخصی/سایر'}
          </span>
        );
    }
  };

  return (
    <div 
      className="p-4 sm:p-5 rounded-2xl bg-stone-900 border border-stone-800 hover:border-stone-700 transition-all shadow-sm flex flex-col justify-between space-y-3"
      dir={language === 'en' ? 'ltr' : 'rtl'}
    >
      {/* Header */}
      <div>
        <div className="flex items-start justify-between gap-2 mb-2">
          <div className="flex items-center gap-2 flex-wrap">
            {getCategoryBadge()}
            {idea.reminderDueTimestamp && (
              <button
                type="button"
                onClick={() => onSetReminder ? onSetReminder(idea) : onEdit?.(idea)}
                className="flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/40 font-bold transition-colors cursor-pointer"
                title={language === 'en' ? 'Reminder set' : 'یادآور تنظیم‌شده'}
              >
                <Bell className="w-3 h-3 text-amber-400" />
                <span>{formatJalaliFull(idea.reminderDueTimestamp, language)}</span>
              </button>
            )}
            {!isNativeAndroidApp() && idea.googleSynced && (
              <span className="flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-lg bg-stone-800/80 text-stone-300 border border-stone-700/60 font-medium">
                <Cloud className="w-3.5 h-3.5 text-stone-400" /> {language === 'en' ? 'Google Tasks' : 'گوگل Tasks'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {onSetReminder && (
              <button
                type="button"
                onClick={() => onSetReminder(idea)}
                className={`p-2 rounded-xl transition-colors cursor-pointer ${
                  idea.reminderDueTimestamp
                    ? 'text-amber-400 bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30'
                    : 'text-stone-400 hover:text-amber-400 hover:bg-stone-800'
                }`}
                title={language === 'en' ? 'Set / Edit Reminder' : 'تنظیم یادآور برای ایده'}
              >
                <Bell className="w-4 h-4" />
              </button>
            )}
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(idea)}
                className="p-2 rounded-xl text-stone-400 hover:text-indigo-400 hover:bg-stone-800 transition-colors cursor-pointer flex items-center gap-1"
                title={language === 'en' ? 'Edit idea' : 'ویرایش ایده'}
              >
                <Pencil className="w-4 h-4" />
                <ProBadge locked={!hasProAccess} />
              </button>
            )}
            <button
              type="button"
              onClick={() => onDelete(idea.id)}
              className="p-2 rounded-xl text-stone-400 hover:text-red-400 hover:bg-stone-800 transition-colors cursor-pointer"
              title={language === 'en' ? 'Delete idea' : 'حذف ایده'}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Title - Prominent subject */}
        <h4 className="font-black text-base sm:text-lg text-white leading-snug tracking-tight">{idea.title}</h4>
        {idea.content && (
          <p className="text-xs text-stone-400 mt-2 leading-relaxed whitespace-pre-wrap">
            {idea.content}
          </p>
        )}
      </div>

      {/* Media attachments */}
      <div className="space-y-2.5 pt-1">
        {/* Audio Memo */}
        {idea.audioRecordUrl && (
          <div className="p-2.5 rounded-xl bg-stone-950 border border-stone-800 flex flex-col gap-1.5">
            <span className="text-xs text-indigo-400 font-bold flex items-center gap-1.5">
              <Volume2 className="w-3.5 h-3.5" /> {language === 'en' ? 'Audio Memo' : 'یادداشت صوتی'}
            </span>
            <audio controls src={resolvedAudioUrl} preload="metadata" className="w-full h-9" />
          </div>
        )}

        {/* Video Memo */}
        {idea.videoRecordUrl && (
          <div className="rounded-xl overflow-hidden border border-stone-800 bg-stone-950">
            <span className="text-xs text-indigo-400 font-bold px-2.5 py-1.5 flex items-center gap-1.5">
              <Video className="w-3.5 h-3.5" /> {language === 'en' ? 'Video Memo' : 'یادداشت ویدیویی'}
            </span>
            <video controls playsInline preload="metadata" src={resolvedVideoUrl} className="w-full max-h-52 object-cover" />
          </div>
        )}

        {/* Captured Photo (Rear Camera) */}
        {idea.photoDataUrl && (
          <div 
            onClick={() => onViewImage && onViewImage(idea.photoDataUrl!)}
            className="rounded-xl overflow-hidden border border-stone-800 bg-stone-950 p-1.5 relative group cursor-pointer"
          >
            <div className="flex items-center justify-between pb-1 px-1">
              <span className="text-xs text-indigo-400 font-bold flex items-center gap-1.5">
                < ImageIcon className="w-3.5 h-3.5" /> {language === 'en' ? 'Captured Photo' : 'تصویر ثبت‌شده با دوربین'}
              </span>
              <span className="text-[10px] text-stone-400 opacity-0 group-hover:opacity-100 transition-opacity">
                {language === 'en' ? 'Enlarge' : 'بزرگنمایی'}
              </span>
            </div>
            <div className="relative flex items-center justify-center bg-stone-900/50 rounded-lg overflow-hidden">
              <img 
                src={idea.photoDataUrl} 
                alt={language === 'en' ? 'Idea Photo' : 'تصویر ایده'} 
                loading="lazy"
                decoding="async"
                className="w-full max-h-52 object-cover rounded-lg" 
              />
            </div>
          </div>
        )}

        {/* Drawing Sketch - Optimized Lazy Loaded */}
        {idea.drawingDataUrl && (
          <div 
            onClick={() => onViewImage && onViewImage(idea.drawingDataUrl!)}
            className="rounded-xl overflow-hidden border border-stone-800 bg-stone-950 p-1.5 relative group cursor-pointer"
          >
            <div className="flex items-center justify-between pb-1 px-1">
              <span className="text-xs text-indigo-400 font-bold flex items-center gap-1.5">
                <PenTool className="w-3.5 h-3.5" /> {language === 'en' ? 'Pen Sketch' : 'طرح رسم‌شده با قلم'}
              </span>
              <span className="text-[10px] text-stone-400 opacity-0 group-hover:opacity-100 transition-opacity">
                {language === 'en' ? 'Enlarge' : 'بزرگنمایی'}
              </span>
            </div>

            <div className="relative min-h-[100px] flex items-center justify-center bg-stone-900/50 rounded-lg overflow-hidden">
              {!drawingLoaded && (
                <div className="absolute inset-0 flex items-center justify-center text-stone-500 gap-1.5 text-xs">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                  <span>{language === 'en' ? 'Loading image...' : 'درحال بارگذاری تصویر...'}</span>
                </div>
              )}
              <img 
                src={idea.drawingDataUrl} 
                alt={language === 'en' ? 'Sketch' : 'طرح دست‌نویس'} 
                loading="lazy"
                decoding="async"
                onLoad={() => setDrawingLoaded(true)}
                className={`w-full max-h-48 object-contain rounded-lg transition-opacity duration-300 ${
                  drawingLoaded ? 'opacity-100' : 'opacity-0'
                }`} 
              />
            </div>
          </div>
        )}
      </div>

      {/* Footer Timestamp */}
      <div className="pt-2 border-t border-stone-800/60 flex items-center justify-between text-xs text-stone-400">
        <span className="flex items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-stone-400" />
          {formatJalaliFull(idea.createdAt, language)}
        </span>
      </div>
    </div>
  );
};
