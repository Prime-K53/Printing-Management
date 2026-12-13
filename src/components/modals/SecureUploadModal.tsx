import React, { useMemo, useState } from 'react';
import { AlertTriangle, Loader2, ShieldCheck, Upload, X } from 'lucide-react';
import { uploadApi } from '../../services/uploadApi';
import { FileUploadZone, ValidatedUpload } from '../uploads/FileUploadZone';

export interface SecureUploadModalProps {
  open: boolean;
  onClose: () => void;
  /** Called after a successful upload so the caller can refresh its data. */
  onUploaded?: (count: number) => void | Promise<void>;
  defaultEntityType?: string;
  defaultEntityId?: number;
}

const ENTITY_TYPES: Array<{ value: string; label: string }> = [
  { value: 'company_vault', label: 'General company vault' },
  { value: 'customer', label: 'Customer account' },
  { value: 'vendor', label: 'Vendor / supplier account' },
  { value: 'printing_contract', label: 'School printing contract' },
  { value: 'exam_batch', label: 'Examination batch' },
  { value: 'invoice', label: 'Invoice / sales receipt' },
  { value: 'estimate', label: 'Quote / estimate' },
  { value: 'bill', label: 'Vendor bill' },
];

/**
 * Secure upload dialog: multi-format (PDF/PNG/JPEG) drag-and-drop with
 * real-time server validation. Files are only sent for storage once the
 * backend has approved each one.
 */
export const SecureUploadModal: React.FC<SecureUploadModalProps> = ({
  open,
  onClose,
  onUploaded,
  defaultEntityType = 'company_vault',
  defaultEntityId = 1,
}) => {
  const [entityType, setEntityType] = useState(defaultEntityType);
  const [entityId, setEntityId] = useState(String(defaultEntityId));
  const [notes, setNotes] = useState('');
  const [validated, setValidated] = useState<ValidatedUpload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setEntityType(defaultEntityType);
      setEntityId(String(defaultEntityId));
      setError(null);
    }
  }, [open, defaultEntityType, defaultEntityId]);

  const canSubmit = useMemo(
    () => validated.length > 0 && !uploading,
    [validated.length, uploading]
  );

  if (!open) return null;

  const reset = () => {
    setValidated([]);
    setNotes('');
    setError(null);
    setEntityId(String(defaultEntityId));
    setEntityType(defaultEntityType);
  };

  const close = () => {
    if (uploading) return;
    reset();
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setUploading(true);
    setError(null);
    try {
      const target = {
        entityType,
        entityId: Math.max(1, Math.floor(Number(entityId) || 1)),
        notes: notes.trim() || undefined,
      };
      await uploadApi.uploadFiles(
        validated.map(v => v.file),
        target
      );
      await onUploaded?.(validated.length);
      reset();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Upload failed. Please try again.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="secure-upload-title"
        className="modal-themed flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              <ShieldCheck className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 id="secure-upload-title" className="text-[22px] leading-tight tracking-[0.2px]">
                Secure Upload
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                PDF, PNG or JPEG · validated by the server before storage
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5 text-body">
          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <FileUploadZone
            disabled={uploading}
            onValidatedChange={setValidated}
            onError={setError}
          />

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="app-label">Link to module</label>
              <select
                value={entityType}
                onChange={e => setEntityType(e.target.value)}
                className="app-input"
                disabled={uploading}
              >
                {ENTITY_TYPES.map(t => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="app-label">Record reference ID</label>
              <input
                type="number"
                min="1"
                value={entityId}
                onChange={e => setEntityId(e.target.value)}
                className="app-input font-mono"
                disabled={uploading}
                required
              />
            </div>
          </div>

          <div>
            <label className="app-label">Description or notes</label>
            <input
              type="text"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="e.g. Signed 2026 school printing agreement scan"
              className="app-input"
              disabled={uploading}
            />
          </div>

          <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-white/10">
            <span className="modal-status">
              {validated.length > 0
                ? `${validated.length} file${validated.length === 1 ? '' : 's'} validated`
                : 'Files are validated before storage'}
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={close}
                disabled={uploading}
                className="btn btn-secondary modal-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!canSubmit}
                className="btn modal-btn-primary disabled:opacity-50"
              >
                {uploading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>{uploading ? 'Uploading…' : 'Upload files'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};