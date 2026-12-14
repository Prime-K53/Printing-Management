import { useCallback } from 'react';
import { useAccounting } from '../context/AccountingContext';
import { documentsApi } from '../services/documentsApi';
import { mapApiPreviewToModel, type DocumentPreviewKind } from '../types/documents';

/**
 * Opens the shared document preview modal for a backend record.
 *
 * Every document "Print" button must route through this (fetch the preview
 * payload, then `openDocumentPreview`) instead of calling
 * `printVerifiedBackendDocument` directly, so printing always starts from
 * the preview modal — the modal's own Print action still performs the
 * verified server-side print. Returns whether the preview opened; failures
 * surface via the shortcut notice.
 */
export function useBackendDocumentPreview() {
  const { openDocumentPreview, companyProfile, triggerShortcutNotice } = useAccounting();
  const currency = companyProfile?.currency;

  return useCallback(
    async (kind: DocumentPreviewKind, id: number, fallbackMessage = 'Unable to load document preview'): Promise<boolean> => {
      try {
        const raw = await documentsApi.getDocumentPreview(kind, id);
        openDocumentPreview(mapApiPreviewToModel(raw, currency));
        return true;
      } catch (err: any) {
        triggerShortcutNotice(err?.message || fallbackMessage, 'error');
        return false;
      }
    },
    [openDocumentPreview, currency, triggerShortcutNotice],
  );
}
