import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Braces,
  Check,
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  Paperclip,
  Printer,
  Send,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { InlineAlert } from '../../common/ui';
import { FileUploadZone, ValidatedUpload } from '../../uploads/FileUploadZone';
import { ExamPaperPreview } from './ExamPaperPreview';
import { ExamSpecEditor } from './ExamSpecEditor';
import { downloadBlob } from '../../../services/http';
import {
  ExamSpec,
  RedesignOutcome,
  TranscriptionOutcome,
  UploadListItem,
  uploadApi,
} from '../../../services/uploadApi';

export interface TranscriptionChatWorkspaceProps {
  onDataChanged?: () => void;
}

type AttachmentRole = 'target' | 'reference';

interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  type: string;
  role: AttachmentRole;
  source: 'upload' | 'vault';
  file?: File;
  storedFileId?: number;
}

interface TranscriptionCard {
  kind: 'transcription';
  data: TranscriptionOutcome;
}
interface RedesignCard {
  kind: 'redesign';
  data: RedesignOutcome;
  draft: ExamSpec;
  editing: boolean;
  acknowledged: boolean;
}
type Card = TranscriptionCard | RedesignCard;

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: ChatAttachment[];
  cards: Card[];
}

const PRESETS = ['standard', 'compact', 'spacious', 'primary', 'secondary'];
const FORMATS = ['html', 'json', 'pdf', 'docx'] as const;

let seq = 0;
function uid(prefix = 'id'): string {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Guess an attachment role from its MIME/extension. */
function guessRole(name: string, type: string): AttachmentRole {
  const t = `${name} ${type}`.toLowerCase();
  if (/docx|msword|officedocument|\.doc\b/.test(t)) return 'target';
  if (/pdf|png|jpe?g|image\//.test(t)) return 'reference';
  return 'target';
}

interface ParsedCommand {
  action: 'transcribe' | 'redesign' | 'export' | 'acknowledge' | 'edit' | 'chat';
  preset?: string;
  format?: (typeof FORMATS)[number];
}

/** Lightweight natural-language command parser. */
function parseCommand(raw: string): ParsedCommand {
  const text = raw.toLowerCase();
  const preset = PRESETS.find(p => new RegExp(`\\b${p}\\b`).test(text));
  const format = FORMATS.find(f => new RegExp(`\\b${f}\\b`).test(text));

  if (/acknowledge|approve|looks good|accept|yes\b/.test(text) && !/redesign|transcribe/.test(text)) {
    return { action: 'acknowledge' };
  }
  if (/export|download|print|save as/.test(text)) {
    return { action: 'export', format: format ?? 'pdf' };
  }
  if (/edit|change|update|adjust|marks|points/.test(text) && !/redesign|transcribe|match/.test(text)) {
    return { action: 'edit' };
  }
  if (/redesign|match|style|layout|template|design/.test(text)) {
    return { action: 'redesign', preset };
  }
  if (/transcribe|extract|read|ocr/.test(text)) {
    return { action: 'transcribe', preset };
  }
  return { action: 'chat', preset };
}

function FilePill({
  attachment,
  onToggleRole,
  onRemove,
}: {
  attachment: ChatAttachment;
  onToggleRole?: () => void;
  onRemove?: () => void;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-2xs text-slate-700 shadow-sm dark:border-white/10 dark:bg-slate-800 dark:text-slate-200">
      <FileText className="h-3 w-3 text-brand-500" />
      <span className="max-w-[160px] truncate font-semibold">{attachment.name}</span>
      <span className="text-slate-400">{formatSize(attachment.size)}</span>
      {onToggleRole ? (
        <button
          type="button"
          onClick={onToggleRole}
          className={`rounded-full px-1.5 py-0.5 font-bold ${
            attachment.role === 'target'
              ? 'bg-brand-100 text-brand-700 dark:bg-brand-500/20 dark:text-brand-300'
              : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
          }`}
          title="Click to swap role"
        >
          {attachment.role === 'target' ? 'Target' : 'Reference'}
        </button>
      ) : (
        <span
          className={`rounded-full px-1.5 py-0.5 font-bold ${
            attachment.role === 'target'
              ? 'bg-brand-100 text-brand-700 dark:bg-brand-500/20 dark:text-brand-300'
              : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
          }`}
        >
          {attachment.role === 'target' ? 'Target' : 'Reference'}
        </span>
      )}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Remove ${attachment.name}`} className="text-slate-400 hover:text-rose-500">
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

function TranscriptionCardView({ data }: { data: TranscriptionOutcome }) {
  const needsReview = data.status === 'needs_review';
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-2xs font-bold ${
            needsReview
              ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300'
              : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300'
          }`}
        >
          {needsReview ? <AlertTriangle className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
          {needsReview ? 'Needs review' : 'Transcribed'}
        </span>
        <span className="text-2xs text-slate-500 dark:text-slate-400">
          {data.result.metadata.detectedFormat.toUpperCase()} · {Math.round(data.result.confidence * 100)}% ·{' '}
          {data.result.blocks.length} blocks
        </span>
      </div>
      {data.result.warnings.length > 0 && (
        <ul className="mt-2 space-y-1">
          {data.result.warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2 py-1 text-2xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{w}</span>
            </li>
          ))}
        </ul>
      )}
      <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-2 font-mono text-2xs text-slate-800 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-200">
        {data.result.rawText}
      </pre>
    </div>
  );
}

function RedesignCardView({
  card,
  onEdit,
  onCancelEdit,
  onSave,
  onChangeDraft,
  onAcknowledge,
  onExport,
  onOpenPrint,
  busy,
}: {
  card: RedesignCard;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: () => void;
  onChangeDraft: (spec: ExamSpec) => void;
  onAcknowledge: () => void;
  onExport: (format: (typeof FORMATS)[number]) => void;
  onOpenPrint: () => void;
  busy: boolean;
}) {
  const spec = card.draft;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">{spec.title}</h4>
          <p className="text-2xs text-slate-500 dark:text-slate-400">
            {spec.totalMarks} marks · {spec.sections.length} sections · {card.data.status}
            {card.acknowledged ? ' · acknowledged' : ''}
            {spec.metadata.reference
              ? ` · ref #${spec.metadata.reference.sourceUploadId} (${spec.metadata.reference.orientation})`
              : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {!card.editing && (
            <button type="button" onClick={onEdit} className="btn btn-secondary btn-sm">
              <Wand2 className="h-3.5 w-3.5" /> Edit / Review
            </button>
          )}
          <button type="button" onClick={onOpenPrint} className="btn btn-secondary btn-sm">
            <Printer className="h-3.5 w-3.5" /> Print
          </button>
          <button type="button" onClick={() => onExport('html')} className="btn btn-secondary btn-sm">
            <Download className="h-3.5 w-3.5" /> HTML
          </button>
          <button type="button" onClick={() => onExport('json')} className="btn btn-secondary btn-sm">
            <Braces className="h-3.5 w-3.5" /> JSON
          </button>
          <button type="button" onClick={() => onExport('pdf')} className="btn btn-secondary btn-sm">
            <Download className="h-3.5 w-3.5" /> PDF
          </button>
          <button type="button" onClick={() => onExport('docx')} className="btn btn-secondary btn-sm">
            <Download className="h-3.5 w-3.5" /> DOCX
          </button>
        </div>
      </div>

      {spec.warnings.length > 0 && (
        <ul className="mt-2 space-y-1">
          {spec.warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2 py-1 text-2xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{w}</span>
            </li>
          ))}
        </ul>
      )}

      {!card.acknowledged && spec.metadata.needsReview && (
        <button
          type="button"
          onClick={onAcknowledge}
          className="mt-2 inline-flex items-center gap-1 rounded-md border border-amber-400 px-2 py-1 text-2xs font-bold text-amber-800 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-500/10"
        >
          <Check className="h-3 w-3" /> Acknowledge needs_review
        </button>
      )}

      {card.editing && (
        <div className="mt-3 space-y-2">
          <ExamSpecEditor
            spec={card.draft}
            onChange={onChangeDraft}
            reviewAcknowledged={card.acknowledged}
            onAcknowledgeReview={onAcknowledge}
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onCancelEdit} className="btn btn-secondary btn-sm">
              Cancel
            </button>
            <button type="button" onClick={onSave} disabled={busy} className="btn btn-primary btn-sm disabled:opacity-50">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Save changes
            </button>
          </div>
        </div>
      )}

      <div className="mt-3">
        <ExamPaperPreview spec={spec} />
      </div>
    </div>
  );
}

/**
 * Conversational workspace: attach multiple files (new or from the vault),
 * type natural instructions, and get structured transcription/redesign cards
 * with inline editing, needs_review acknowledgement and exports.
 */
export const TranscriptionChatWorkspace: React.FC<TranscriptionChatWorkspaceProps> = ({ onDataChanged }) => {
  const [uploads, setUploads] = useState<UploadListItem[]>([]);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [pending, setPending] = useState<ChatAttachment[]>([]);
  const [composer, setComposer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadUploads = useCallback(async () => {
    try {
      setUploads(await uploadApi.listUploads());
    } catch (err: any) {
      setError(err?.message || 'Failed to load vault uploads');
    }
  }, []);

  useEffect(() => {
    void loadUploads();
  }, [loadUploads]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight });
    }
  }, [turns, busy]);

  const latestRedesignIndex = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const idx = turns[i].cards.findIndex(c => c.kind === 'redesign');
      if (idx >= 0) return { turn: i, card: idx };
    }
    return null;
  }, [turns]);

  const latestTranscription = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const c = turns[i].cards.find(c => c.kind === 'transcription');
      if (c) return c as TranscriptionCard;
    }
    return null;
  }, [turns]);

  const pushTurn = (turn: ChatTurn) => setTurns(prev => [...prev, turn]);
  const patchCard = (turnIdx: number, cardIdx: number, patch: Partial<RedesignCard>) =>
    setTurns(prev =>
      prev.map((t, i) =>
        i === turnIdx
          ? { ...t, cards: t.cards.map((c, j) => (j === cardIdx && c.kind === 'redesign' ? { ...c, ...patch } : c)) }
          : t
      )
    );

  const onValidatedFiles = (validated: ValidatedUpload[]) => {
    setPending(prev => [
      ...prev.filter(a => a.source === 'vault'),
      ...validated.map(v => ({
        id: uid('att'),
        name: v.file.name,
        size: v.sizeBytes,
        type: v.file.type || guessTypeFromName(v.file.name),
        role: guessRole(v.file.name, v.file.type),
        source: 'upload' as const,
        file: v.file,
      })),
    ]);
  };

  const addVaultPick = (storedFileId: number) => {
    const u = uploads.find(x => x.storedFileId === storedFileId);
    if (!u) return;
    setPending(prev => {
      if (prev.some(a => a.storedFileId === storedFileId)) return prev;
      const hasTarget = prev.some(a => a.role === 'target');
      const role: AttachmentRole = hasTarget ? 'reference' : guessRole(u.originalName, u.contentType);
      return [
        ...prev,
        {
          id: uid('att'),
          name: u.originalName,
          size: u.sizeBytes,
          type: u.contentType,
          role,
          source: 'vault',
          storedFileId,
        },
      ];
    });
  };

  const resolveAttachments = async (atts: ChatAttachment[]): Promise<ChatAttachment[]> => {
    const out: ChatAttachment[] = [];
    for (const a of atts) {
      if (a.source === 'vault' && a.storedFileId) {
        out.push(a);
      } else if (a.file) {
        const uploaded = await uploadApi.uploadFiles([a.file], { entityType: 'company_vault', entityId: 1 });
        const fileId = uploaded[0]?.fileId ?? 0;
        out.push({ ...a, storedFileId: fileId });
      }
    }
    return out;
  };

  const doExport = async (format: (typeof FORMATS)[number], card?: RedesignCard) => {
    const target = card ?? (latestRedesignIndex ? (turns[latestRedesignIndex.turn].cards[latestRedesignIndex.card] as RedesignCard) : null);
    if (!target) return;
    const spec = target.draft;
    const blobOrJson = await uploadApi.exportWithSpec(Number(target.data.id), format, spec, target.acknowledged);
    if (format === 'json') {
      downloadBlob(new Blob([JSON.stringify(blobOrJson, null, 2)], { type: 'application/json' }), `redesign-${target.data.id}.json`);
    } else {
      downloadBlob(blobOrJson as Blob, `redesign-${target.data.id}.${format}`);
    }
  };

  const handleSend = async () => {
    const text = composer.trim();
    if (busy || (!text && pending.length === 0)) return;
    const attachments = pending;
    pushTurn({ id: uid('turn'), role: 'user', text, attachments, cards: [] });
    setComposer('');
    setPending([]);
    setBusy(true);
    setError(null);
    try {
      const cmd = parseCommand(text);
      const resolved = await resolveAttachments(attachments);
      const target = resolved.find(a => a.role === 'target');
      const reference = resolved.find(a => a.role === 'reference');

      if (cmd.action === 'export') {
        await doExport(cmd.format ?? 'pdf');
        pushTurn({ id: uid('turn'), role: 'assistant', text: `Exported ${(cmd.format ?? 'pdf').toUpperCase()}.`, cards: [] });
        return;
      }
      if (cmd.action === 'acknowledge') {
        if (latestRedesignIndex) {
          const card = turns[latestRedesignIndex.turn].cards[latestRedesignIndex.card] as RedesignCard;
          patchCard(latestRedesignIndex.turn, latestRedesignIndex.card, {
            acknowledged: true,
            draft: { ...card.draft, metadata: { ...card.draft.metadata, needsReview: false } },
          });
        }
        pushTurn({ id: uid('turn'), role: 'assistant', text: 'Acknowledged the review flag.', cards: [] });
        return;
      }
      if (cmd.action === 'edit') {
        if (latestRedesignIndex) patchCard(latestRedesignIndex.turn, latestRedesignIndex.card, { editing: true });
        pushTurn({ id: uid('turn'), role: 'assistant', text: 'Editing the latest redesign — adjust fields and save.', cards: [] });
        return;
      }

      let transcription: TranscriptionOutcome | null = null;
      if (target?.storedFileId) {
        transcription = await uploadApi.transcribe(target.storedFileId);
        pushTurn({ id: uid('turn'), role: 'assistant', text: '', cards: [{ kind: 'transcription', data: transcription }] });
      } else if (latestTranscription) {
        transcription = latestTranscription.data;
      }

      const wantsRedesign =
        cmd.action === 'redesign' || !!reference || !!cmd.preset || /redesign|match|style|layout/i.test(text);
      if (wantsRedesign && transcription) {
        const out = await uploadApi.redesign(Number(transcription.id), {
          preset: cmd.preset,
          styleInstructions: text || undefined,
          referenceUploadId: reference?.storedFileId,
        });
        pushTurn({
          id: uid('turn'),
          role: 'assistant',
          text: reference ? `Redesigned to match ${reference.name}.` : 'Redesigned the exam paper.',
          cards: [{ kind: 'redesign', data: out, draft: out.spec, editing: false, acknowledged: false }],
        });
        onDataChanged?.();
      } else if (!transcription && cmd.action === 'chat') {
        pushTurn({
          id: uid('turn'),
          role: 'assistant',
          text: 'Attach a target document (DOC/DOCX/PDF/image) or pick one from the vault, then ask me to transcribe and redesign.',
          cards: [],
        });
      }
    } catch (err: any) {
      setError(err?.message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const saveCard = async (turnIdx: number, cardIdx: number) => {
    const card = turns[turnIdx].cards[cardIdx] as RedesignCard;
    setBusy(true);
    try {
      const out = await uploadApi.updateRedesign(Number(card.data.id), card.draft, card.acknowledged);
      patchCard(turnIdx, cardIdx, { data: out, draft: out.spec, editing: false, acknowledged: false });
      onDataChanged?.();
    } catch (err: any) {
      setError(err?.message || 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  const openPrint = async (card: RedesignCard) => {
    try {
      const blob = (await uploadApi.exportWithSpec(Number(card.data.id), 'html', card.draft, card.acknowledged)) as Blob;
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err: any) {
      setError(err?.message || 'Print view failed');
    }
  };

  return (
    <div className="flex h-[calc(100vh-220px)] min-h-[520px] flex-col rounded-2xl border border-slate-200 bg-white shadow-card dark:border-white/[0.07] dark:bg-slate-900">
      <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto p-4">
        {turns.length === 0 && (
          <div className="mx-auto max-w-lg py-10 text-center">
            <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-400">
              <Sparkles className="h-6 w-6" />
            </span>
            <h3 className="mt-3 text-sm font-bold text-slate-900 dark:text-white">Transcribe & redesign, conversationally</h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Attach a DOC/DOCX target and a PDF/image reference, then type e.g.
              <br />
              <span className="font-semibold">“transcribe and redesign the Word doc to match the PDF design”</span>.
            </p>
          </div>
        )}

        {turns.map((turn, ti) => (
          <div key={turn.id} className={`flex ${turn.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] space-y-2 ${turn.role === 'user' ? 'items-end' : 'items-start'}`}>
              {turn.role === 'user' ? (
                <div className="rounded-2xl rounded-br-sm bg-brand-600 px-3 py-2 text-xs text-white">
                  {turn.text && <p className="whitespace-pre-wrap">{turn.text}</p>}
                  {turn.attachments && turn.attachments.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {turn.attachments.map(a => (
                        <FilePill key={a.id} attachment={a} />
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {turn.text && (
                    <div className="rounded-2xl rounded-bl-sm bg-slate-100 px-3 py-2 text-xs text-slate-800 dark:bg-white/[0.06] dark:text-slate-200">
                      {turn.text}
                    </div>
                  )}
                  {turn.cards.map((card, ci) =>
                    card.kind === 'transcription' ? (
                      <TranscriptionCardView key={ci} data={card.data} />
                    ) : (
                      <RedesignCardView
                        key={ci}
                        card={card}
                        busy={busy}
                        onEdit={() => patchCard(ti, ci, { editing: true })}
                        onCancelEdit={() => patchCard(ti, ci, { editing: false })}
                        onSave={() => saveCard(ti, ci)}
                        onChangeDraft={spec => patchCard(ti, ci, { draft: spec })}
                        onAcknowledge={() =>
                          patchCard(ti, ci, {
                            acknowledged: true,
                            draft: { ...card.draft, metadata: { ...card.draft.metadata, needsReview: false } },
                          })
                        }
                        onExport={fmt => void doExport(fmt, card)}
                        onOpenPrint={() => void openPrint(card)}
                      />
                    )
                  )}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && (
          <div className="flex items-center gap-2 text-2xs text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Working…
          </div>
        )}
      </div>

      <div className="border-t border-slate-200 p-3 dark:border-white/10">
        {error && (
          <div className="mb-2">
            <InlineAlert tone="error" onDismiss={() => setError(null)}>
              {error}
            </InlineAlert>
          </div>
        )}

        {pending.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {pending.map(a => (
              <FilePill
                key={a.id}
                attachment={a}
                onToggleRole={() =>
                  setPending(prev =>
                    prev.map(x => (x.id === a.id ? { ...x, role: x.role === 'target' ? 'reference' : 'target' } : x))
                  )
                }
                onRemove={() => setPending(prev => prev.filter(x => x.id !== a.id))}
              />
            ))}
          </div>
        )}

        <div className="mb-2 grid gap-2 md:grid-cols-[1fr_auto]">
          <FileUploadZone multiple onValidatedChange={onValidatedFiles} onError={setError} disabled={busy} />
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label className="app-label">Vault</label>
              <select
                className="app-input"
                defaultValue=""
                onChange={e => {
                  if (e.target.value) addVaultPick(Number(e.target.value));
                  e.target.value = '';
                }}
                aria-label="Vault upload"
                disabled={busy || uploads.length === 0}
              >
                <option value="">{uploads.length === 0 ? 'No uploads' : 'Pick existing…'}</option>
                {uploads.map(u => (
                  <option key={u.storedFileId} value={u.storedFileId}>
                    {u.originalName}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="flex items-end gap-2">
          <textarea
            className="app-input flex-1"
            rows={2}
            value={composer}
            onChange={e => setComposer(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder='e.g. "transcribe and redesign the Word doc to match the PDF design"'
            aria-label="Message"
            disabled={busy}
          />
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={busy || (!composer.trim() && pending.length === 0)}
            className="btn btn-primary disabled:opacity-50"
            aria-label="Send"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
};

function guessTypeFromName(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'doc') return 'application/msword';
  if (ext === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return 'application/octet-stream';
}