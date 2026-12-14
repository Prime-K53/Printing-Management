import React, { Suspense, useMemo } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { DocumentPreviewModal } from './DocumentPreviewModal';

const PreviewModal = lazyWithRetry(() =>
  import('../../pdf/PreviewModal').then(m => ({ default: m.PreviewModal }))
);

/**
 * PrimeDocumentPreviewModal
 *
 * Bridges the app's DocumentPreviewModel (set via openDocumentPreview) to the
 * real PrimeERPsystem PreviewModal, which renders the actual PrimeDocument PDF
 * (invoices, quotations, receipts, printing contracts, statements, etc.).
 *
 * Attachments / stored files keep the legacy DocumentPreviewModal, which owns
 * the vault file viewer.
 */
export const PrimeDocumentPreviewModal: React.FC = () => {
  const { previewDocument, closeDocumentPreview } = useAccounting();

  const mapped = useMemo(() => {
    if (!previewDocument) return null;
    return mapPreviewModelToPrimeDoc(previewDocument);
  }, [previewDocument]);

  // Stored files / attachments keep the legacy viewer. Kinds with no
  // PrimeDocument DocType mapping (e.g. goods receipts, journals) also use
  // the legacy generic preview so the preview modal always opens instead of
  // silently doing nothing; its Print button still runs the verified
  // server-side print for the kind.
  if (previewDocument && (previewDocument.kind === 'attachment' || !mapped)) {
    return <DocumentPreviewModal />;
  }

  return (
    <Suspense fallback={null}>
      <PreviewModal
        isOpen={!!previewDocument && !!mapped}
        onClose={closeDocumentPreview}
        type={mapped?.type}
        data={mapped?.data ?? null}
        title={previewDocument?.title}
      />
    </Suspense>
  );
};