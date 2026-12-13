import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileText, Loader2, UploadCloud, X } from 'lucide-react';
import {
  UPLOAD_ACCEPT,
  UPLOAD_MAX_BYTES,
  UploadFormat,
  uploadApi,
} from '../../services/uploadApi';

export interface ValidatedUpload {
  file: File;
  format: UploadFormat;
  sizeBytes: number;
}

export interface FileUploadZoneProps {
  /** HTML accept attribute. Defaults to PDF/PNG/JPEG. */
  accept?: string;
  /** Hard size limit in bytes. Defaults to the server policy (10 MB). */
  maxSizeBytes?: number;
  /** Allow more than one file. Defaults to true. */
  multiple?: boolean;
  disabled?: boolean;
  /** Fires whenever the set of server-validated files changes. */
  onValidatedChange?: (files: ValidatedUpload[]) => void;
  /** Fires with a human-readable message when a file is rejected. */
  onError?: (message: string) => void;
}

type ItemStatus = 'checking' | 'valid' | 'invalid';

interface UploadItem {
  id: string;
  file: File;
  status: ItemStatus;
  format: UploadFormat | null;
  sizeBytes: number;
  message?: string;
}

const FORMAT_BADGE: Record<UploadFormat, string> = {
  pdf: 'PDF',
  png: 'PNG',
  jpeg: 'JPG',
  doc: 'DOC',
  docx: 'DOCX',
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Accessible drag-and-drop + picker zone that validates every selected file
 * against the backend in real time. A file is only surfaced as "validated"
 * once the server confirms its magic bytes and size; the parent can then
 * process (store) the validated set.
 */
export const FileUploadZone: React.FC<FileUploadZoneProps> = ({
  accept = UPLOAD_ACCEPT,
  maxSizeBytes = UPLOAD_MAX_BYTES,
  multiple = true,
  disabled = false,
  onValidatedChange,
  onError,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);

  // Keep callbacks in refs so the emit effect doesn't re-run on every render.
  const onValidatedRef = useRef(onValidatedChange);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onValidatedRef.current = onValidatedChange;
    onErrorRef.current = onError;
  }, [onValidatedChange, onError]);

  const validateItem = useCallback(
    async (item: UploadItem) => {
      // Instant client-side size guard (avoids a pointless round-trip).
      if (item.file.size > maxSizeBytes) {
        const message = `File is ${formatSize(item.file.size)} — the limit is ${formatSize(maxSizeBytes)}.`;
        setItems(prev =>
          prev.map(x =>
            x.id === item.id
              ? { ...x, status: 'invalid', message, format: null }
              : x
          )
        );
        onErrorRef.current?.(message);
        return;
      }
      try {
        const verdict = await uploadApi.validateFile(item.file);
        setItems(prev =>
          prev.map(x =>
            x.id === item.id
              ? {
                  ...x,
                  status: verdict.ok ? 'valid' : 'invalid',
                  format: verdict.format,
                  message: verdict.message,
                }
              : x
          )
        );
        if (!verdict.ok) onErrorRef.current?.(verdict.message);
      } catch (err: any) {
        const message = err?.message || 'Validation failed. Please try again.';
        setItems(prev =>
          prev.map(x =>
            x.id === item.id ? { ...x, status: 'invalid', message } : x
          )
        );
        onErrorRef.current?.(message);
      }
    },
    [maxSizeBytes]
  );

  const addFiles = useCallback(
    (files: File[]) => {
      if (disabled || files.length === 0) return;
      const next: UploadItem[] = files.map(file => ({
        id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 9)}`,
        file,
        status: 'checking',
        format: null,
        sizeBytes: file.size,
      }));
      setItems(prev => (multiple ? [...prev, ...next] : next));
      next.forEach(item => {
        void validateItem(item);
      });
    },
    [disabled, multiple, validateItem]
  );

  // Emit the current server-validated set upward.
  useEffect(() => {
    const valid: ValidatedUpload[] = items
      .filter(i => i.status === 'valid' && i.format)
      .map(i => ({ file: i.file, format: i.format as UploadFormat, sizeBytes: i.sizeBytes }));
    onValidatedRef.current?.(valid);
  }, [items]);

  const removeItem = (id: string) => {
    setItems(prev => prev.filter(i => i.id !== id));
  };

  const onInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(e.target.files ?? []));
    e.target.value = '';
  };

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    addFiles(Array.from(e.dataTransfer.files ?? []));
  };

  const hasChecking = items.some(i => i.status === 'checking');

  return (
    <div className="space-y-3">
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        aria-label="Choose files to upload (PDF, PNG or JPEG)"
        onClick={() => !disabled && inputRef.current?.click()}
        onKeyDown={e => {
          if (disabled) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={e => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-7 text-center transition-colors ${
          disabled
            ? 'cursor-not-allowed border-slate-200 bg-slate-50 opacity-60 dark:border-white/10 dark:bg-white/[0.02]'
            : dragging
              ? 'border-brand-500 bg-brand-50 dark:border-brand-400 dark:bg-brand-500/10'
              : 'border-slate-300 bg-slate-50 hover:border-brand-400 hover:bg-brand-50/50 dark:border-white/15 dark:bg-white/[0.03] dark:hover:border-brand-500'
        }`}
      >
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-white text-brand-600 shadow-sm dark:bg-slate-800 dark:text-brand-400">
          <UploadCloud className="h-5 w-5" strokeWidth={1.8} />
        </span>
        <span className="text-body font-semibold text-slate-700 dark:text-slate-200">
          Drag &amp; drop files, or <span className="text-brand-600 dark:text-brand-400">browse</span>
        </span>
        <span className="text-2xs text-slate-500 dark:text-slate-400">
          PDF, PNG or JPEG · up to {formatSize(maxSizeBytes)} each
        </span>
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          multiple={multiple}
          onChange={onInputChange}
          disabled={disabled}
          className="hidden"
        />
      </div>

      {items.length > 0 && (
        <ul className="space-y-2" aria-live="polite">
          {items.map(item => (
            <li
              key={item.id}
              className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${
                item.status === 'invalid'
                  ? 'border-rose-300 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/30'
                  : item.status === 'valid'
                    ? 'border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/30'
                    : 'border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900'
              }`}
            >
              <span className="shrink-0 text-slate-500 dark:text-slate-400">
                {item.status === 'checking' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : item.status === 'valid' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                )}
              </span>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-500 dark:bg-white/5 dark:text-slate-400">
                <FileText className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-caption font-semibold text-slate-800 dark:text-slate-100">
                    {item.file.name}
                  </span>
                  {item.format && (
                    <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700 dark:bg-white/10 dark:text-slate-200">
                      {FORMAT_BADGE[item.format]}
                    </span>
                  )}
                </div>
                <div
                  className={`text-2xs ${
                    item.status === 'invalid'
                      ? 'text-rose-700 dark:text-rose-300'
                      : item.status === 'valid'
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {item.status === 'checking'
                    ? 'Validating with server…'
                    : item.message || formatSize(item.sizeBytes)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => removeItem(item.id)}
                aria-label={`Remove ${item.file.name}`}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 transition-colors hover:bg-black/5 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {hasChecking && (
        <p className="text-2xs text-slate-500 dark:text-slate-400">
          Checking file type and size against the server…
        </p>
      )}
    </div>
  );
};