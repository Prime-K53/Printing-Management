import type { DocType } from './stubs/stores/documentStore';
import type { PrimeDocData } from './schemas';
import type { CompanyConfig } from './stubs/types';

export async function downloadPrimeDocumentLazy(
  type: DocType,
  data: PrimeDocData,
  config?: CompanyConfig | any,
  fileName?: string
): Promise<void> {
  const { downloadPrimeDocument } = await import('./generatePrimeDocumentBlob');
  return downloadPrimeDocument(type, data, config, fileName);
}
