import React from 'react';
import { Sparkles } from 'lucide-react';
import { TranscriptionChatWorkspace } from './TranscriptionChatWorkspace';

export interface TranscriptionRedesignTabProps {
  onDataChanged?: () => void;
}

/**
 * Smart Operations → Transcription & Redesign.
 *
 * Conversational workspace: attach multiple files (new or from the vault) and
 * type natural instructions to transcribe, redesign, edit, acknowledge and
 * export exam papers.
 */
export const TranscriptionRedesignTab: React.FC<TranscriptionRedesignTabProps> = ({
  onDataChanged,
}) => {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 rounded-xl border border-brand-200 bg-brand-50/60 px-4 py-2.5 text-xs text-brand-800 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-200">
        <Sparkles className="h-4 w-4 shrink-0" />
        <span>
          Attach a target document (DOC/DOCX/PDF/image) and an optional reference, then ask
          e.g. <strong>“transcribe and redesign to match the PDF design”</strong>.
        </span>
      </div>
      <TranscriptionChatWorkspace onDataChanged={onDataChanged} />
    </div>
  );
};