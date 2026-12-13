import React from 'react';
import { FileText } from 'lucide-react';
import { PageHeader, PageShell } from '../common/ui';
import { TranscriptionRedesignTab } from './smart-ops/TranscriptionRedesignTab';

/** Standalone Transcription & Redesign module (Operations Hub). */
export const TranscriptionRedesignView: React.FC = () => (
  <PageShell>
    <PageHeader
      title="Transcription & Redesign"
      subtitle="Transcribe uploads into text and redesign them into print-ready exam papers."
      icon={<FileText className="h-4 w-4" strokeWidth={1.75} />}
    />
    <TranscriptionRedesignTab />
  </PageShell>
);

export default TranscriptionRedesignView;
