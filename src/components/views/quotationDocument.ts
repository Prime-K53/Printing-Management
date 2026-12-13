import { documentsApi } from '../../services/documentsApi';
import { mapApiPreviewToModel } from '../../types/documents';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { downloadPrimeDocumentLazy } from '../../pdf/lazyDownload';
import { getStoredCompanyConfig } from '../../pdf/templateSettings';

/**
 * Authoritative quotation print/PDF output.
 *
 * Print and download both go through the server's document preview payload
 * (`GET /api/documents/preview/quote/:id`): the current version snapshot,
 * customer details and commercial terms as the database holds them. Internal
 * notes are never part of that payload (the server does not select them), so
 * they can never leak into printed output.
 */

export interface QuotationDocumentDeps {
  openPrimePreview: (type: string, data: any, title?: string) => void;
  currency: string;
  companyProfile?: { name?: string; address?: string; phone?: string; email?: string } | null;
}

export interface LoadedQuotationDocument {
  type: string;
  data: any;
  title: string;
  documentNumber: string;
}

export async function loadQuotationDocument(quoteId: number, currency: string): Promise<LoadedQuotationDocument> {
  const raw = await documentsApi.getDocumentPreview('quote', quoteId);
  const model = mapApiPreviewToModel(raw, currency);
  const mapped = mapPreviewModelToPrimeDoc(model);
  if (!mapped?.type) {
    throw new Error('Quotation document could not be prepared for preview');
  }
  return {
    type: mapped.type,
    data: mapped.data,
    title: `Quotation ${model.documentNumber}`,
    documentNumber: model.documentNumber,
  };
}

/** Open the branded print/PDF preview modal for a quotation. */
export async function openQuotationPreview(deps: QuotationDocumentDeps, quoteId: number): Promise<void> {
  const doc = await loadQuotationDocument(quoteId, deps.currency);
  deps.openPrimePreview(doc.type, doc.data, doc.title);
}

/** Download the branded quotation PDF for a quotation. */
export async function downloadQuotationPdf(deps: QuotationDocumentDeps, quoteId: number): Promise<string> {
  const doc = await loadQuotationDocument(quoteId, deps.currency);
  const profile = deps.companyProfile || {};
  const config = {
    ...(getStoredCompanyConfig() || {}),
    companyName: profile.name,
    address: profile.address,
    phone: profile.phone,
    email: profile.email,
  };
  const fileName = `quotation-${doc.documentNumber || quoteId}.pdf`;
  await downloadPrimeDocumentLazy(doc.type as any, doc.data, config, fileName);
  return fileName;
}
