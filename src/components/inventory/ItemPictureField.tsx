import React, { useId, useRef, useState } from 'react';
import { Image as ImageIcon, Package, Trash2, Upload } from 'lucide-react';
import { readAndProcessItemImageFile } from '../../utils/itemPicture';

export interface ItemThumbnailProps {
  src?: string | null;
  alt: string;
  showPlaceholder?: boolean;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'banner';
  className?: string;
}

const SIZE_CLASSES: Record<Exclude<ItemThumbnailProps['size'], undefined>, string> = {
  xs: 'h-7 w-7 rounded-md',
  sm: 'h-9 w-9 rounded-lg',
  md: 'h-11 w-11 rounded-lg',
  lg: 'h-14 w-14 rounded-xl',
  banner: 'h-24 w-full rounded-lg',
};

export const ItemThumbnail: React.FC<ItemThumbnailProps> = ({
  src,
  alt,
  showPlaceholder = false,
  size = 'sm',
  className = '',
}) => {
  const cleanSrc = src && String(src).trim() ? String(src).trim() : null;
  if (!cleanSrc && !showPlaceholder) return null;

  const boxClass = SIZE_CLASSES[size] ?? SIZE_CLASSES.sm;
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden border border-slate-200 bg-slate-100 text-slate-400 dark:border-white/10 dark:bg-slate-800/80 dark:text-slate-500 ${boxClass} ${className}`}
    >
      {cleanSrc ? (
        <img
          src={cleanSrc}
          alt={alt}
          className="h-full w-full object-cover"
        />
      ) : (
        <Package className={size === 'banner' ? 'h-6 w-6' : 'h-4 w-4'} aria-hidden="true" />
      )}
    </span>
  );
};

export interface ItemPictureFieldProps {
  value: string | null;
  onChange: (nextValue: string | null) => void;
  autoOptimize?: boolean;
  disabled?: boolean;
  compact?: boolean;
}

export const ItemPictureField: React.FC<ItemPictureFieldProps> = ({
  value,
  onChange,
  autoOptimize = true,
  disabled = false,
  compact = false,
}) => {
  const inputId = useId();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const processed = await readAndProcessItemImageFile(file, { autoOptimize });
      onChange(processed);
    } catch (err: any) {
      setError(err?.message || 'Unable to load the selected picture.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="app-label mb-0">
          Item picture (optional)
        </label>
        {autoOptimize && (
          <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
            Auto-resized for fast POS display
          </span>
        )}
      </div>

      <div
        className={`flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 dark:border-white/10 dark:bg-white/[0.03] ${
          compact ? 'p-2.5' : 'p-3'
        }`}
      >
        <div
          className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900 ${
            compact ? 'h-14 w-14' : 'h-16 w-16'
          }`}
        >
          {value ? (
            <img
              src={value}
              alt="Item picture preview"
              className="h-full w-full object-cover"
            />
          ) : (
            <ImageIcon className="h-6 w-6 text-slate-400" aria-hidden="true" />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          <input
            ref={fileRef}
            id={inputId}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            disabled={disabled || busy}
            onChange={handleFileChange}
            className="sr-only"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => fileRef.current?.click()}
              className="btn btn-secondary !h-7 !px-2.5 !text-2xs"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{busy ? 'Processing…' : value ? 'Change picture' : 'Upload picture'}</span>
            </button>
            {value && (
              <button
                type="button"
                disabled={disabled || busy}
                onClick={() => {
                  setError(null);
                  onChange(null);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 text-2xs font-semibold text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:bg-slate-900 dark:text-rose-400 dark:hover:bg-rose-500/10"
              >
                <Trash2 className="h-3 w-3" />
                <span>Remove picture</span>
              </button>
            )}
          </div>
          <p className="text-2xs text-slate-500 dark:text-slate-400">
            PNG, JPEG, WebP, or GIF. Used on POS tiles and optionally in Inventory based on Settings.
          </p>
          {error && (
            <p className="text-2xs font-semibold text-rose-600 dark:text-rose-400" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
