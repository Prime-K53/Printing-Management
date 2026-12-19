/**
 * Universal WhatsApp delivery service for all Send and Communication actions.
 *
 * Responsibilities:
 * - Resolve & normalize recipient phone numbers using company country context
 * - Preserve PDF generation + QR security payloads and share via native Web Share API where supported
 * - Fall back honestly to opening WhatsApp with an expiring, access-controlled document link
 * - Enforce duplicate-click protection
 * - Track distinct delivery states (prepared -> whatsapp_opened -> user_confirmed_sent / failed / cancelled)
 * - Detect blocked/unavailable WhatsApp launches without claiming sent prematurely
 */

import {
  buildWhatsAppConversationUrl,
  CountryPhoneContext,
  normalizePhoneToInternational,
  WhatsAppDeliveryMode,
  WhatsAppDeliveryState,
} from '../shared/whatsapp';
import { whatsappApi, ShareLinkAccessPolicy, WhatsAppDeliveryDto } from './whatsappApi';
import { documentsApi } from './documentsApi';
import { scopedTenantStorageKey } from './http';
import { mapApiPreviewToModel, type DocumentPreviewModel } from '../types/documents';
import type { CompanyProfile, Customer, Vendor } from '../types/accounting';
import type { DocType } from '../pdf/stubs/stores/documentStore';
import type { PrimeDocData } from '../pdf/schemas';

const inFlightOperations = new Map<string, Promise<any>>();

export function createClientRequestId(prefix = 'wa'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export function resolveCountryContextFromProfile(
  companyProfile?: Partial<CompanyProfile> | null
): CountryPhoneContext {
  let storedLocale: string | null = null;
  let storedTimezone: string | null = null;
  let storedWaBiz: string | null = null;
  let storedCurrency: string | null = null;

  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      const raw =
        localStorage.getItem(scopedTenantStorageKey('prime_master_settings')) ??
        localStorage.getItem('prime_master_settings');
      if (raw) {
        const parsed = JSON.parse(raw);
        storedLocale = parsed?.organization?.locale || null;
        storedTimezone = parsed?.organization?.timezone || null;
        storedWaBiz = parsed?.notifications?.whatsappBusinessNumber || null;
        storedCurrency = parsed?.currencies?.baseCurrency || null;
      }
    } catch {
      // ignore corrupted cache
    }
  }

  return {
    baseCurrency: storedCurrency || (companyProfile as any)?.baseCurrency || companyProfile?.currency || 'MWK',
    companyPhone: companyProfile?.phone || null,
    whatsappBusinessNumber: storedWaBiz,
    locale: storedLocale,
    timezone: storedTimezone,
  };
}

export function resolveRecipientPhoneCandidate(params: {
  explicitPhone?: string | null;
  customerId?: number | string | null;
  vendorId?: number | string | null;
  recipientName?: string | null;
  customers?: Customer[];
  vendors?: Vendor[];
}): { phone: string; customerId?: number; vendorId?: number } {
  const explicit = String(params.explicitPhone || '').trim();
  const normName = String(params.recipientName || '').trim().toLowerCase();

  let matchedCustomer: Customer | undefined;
  if (params.customers?.length) {
    if (params.customerId != null && String(params.customerId).trim() !== '') {
      matchedCustomer = params.customers.find(c => String(c.id) === String(params.customerId));
    }
    if (!matchedCustomer && normName) {
      matchedCustomer = params.customers.find(
        c =>
          String(c.companyName || '').trim().toLowerCase() === normName ||
          String(c.name || '').trim().toLowerCase() === normName
      );
    }
  }

  let matchedVendor: Vendor | undefined;
  if (params.vendors?.length) {
    if (params.vendorId != null && String(params.vendorId).trim() !== '') {
      matchedVendor = params.vendors.find(v => String(v.id) === String(params.vendorId));
    }
    if (!matchedVendor && normName) {
      matchedVendor = params.vendors.find(
        v =>
          String(v.companyName || '').trim().toLowerCase() === normName ||
          String(v.name || '').trim().toLowerCase() === normName
      );
    }
  }

  const phone = explicit || matchedCustomer?.phone || matchedVendor?.phone || '';
  const numCustId =
    params.customerId != null && Number(params.customerId) > 0
      ? Number(params.customerId)
      : matchedCustomer && Number(matchedCustomer.id) > 0
        ? Number(matchedCustomer.id)
        : undefined;
  const numVendId =
    params.vendorId != null && Number(params.vendorId) > 0
      ? Number(params.vendorId)
      : matchedVendor && Number(matchedVendor.id) > 0
        ? Number(matchedVendor.id)
        : undefined;

  return { phone, customerId: numCustId, vendorId: numVendId };
}

export async function generatePdfFileFromPreviewModel(
  model: DocumentPreviewModel,
  companyName?: string
): Promise<File | null> {
  const { mapPreviewModelToPrimeDoc } = await import('../pdf/previewModelMapper');
  const mapped = mapPreviewModelToPrimeDoc(model);
  if (!mapped) return null;
  return generatePdfFileFromPrimeDoc({
    type: mapped.type,
    data: mapped.data,
    fileName: `${model.documentNumber || model.title || 'document'}.pdf`,
    companyName: companyName || model.company?.name,
  });
}

export async function generatePdfFileFromPrimeDoc(params: {
  type: DocType;
  data: PrimeDocData;
  fileName: string;
  companyName?: string;
}): Promise<File> {
  const [{ ensureBackendDocumentSecurity }, { getStoredCompanyConfig, initializePrimePdfFonts }, { hydrateCompanyPdfAssets }, { generatePrimeDocumentBlob }] =
    await Promise.all([
      import('../pdf/documentSecurity'),
      import('../pdf/templateSettings'),
      import('../pdf/companyAssetUtils'),
      import('../pdf/generatePrimeDocumentBlob'),
    ]);

  const config = await hydrateCompanyPdfAssets(getStoredCompanyConfig());
  await initializePrimePdfFonts();
  const secured = await ensureBackendDocumentSecurity(
    params.type,
    params.data as Record<string, any>,
    {
      companyName: params.companyName || config?.companyName,
      allowOfflinePreview: false,
    }
  );
  const blob = await generatePrimeDocumentBlob(params.type, secured as PrimeDocData, config);
  const safeName = params.fileName.replace(/[^a-zA-Z0-9._-]+/g, '_');
  const finalName = safeName.toLowerCase().endsWith('.pdf') ? safeName : `${safeName}.pdf`;
  return new File([blob], finalName, { type: 'application/pdf' });
}

export function canShareFileNatively(file: File | null | undefined): boolean {
  if (!file || typeof navigator === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    return Boolean(navigator.canShare({ files: [file] }));
  } catch {
    return false;
  }
}

export interface WhatsAppLaunchOutcome {
  opened: boolean;
  unavailableReason?: string;
}

export function openWhatsAppConversation(url: string): WhatsAppLaunchOutcome {
  if (typeof window === 'undefined') {
    return { opened: false, unavailableReason: 'Window environment unavailable.' };
  }
  try {
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (win) {
      return { opened: true };
    }
    return {
      opened: false,
      unavailableReason:
        'WhatsApp window could not open automatically (popup blocked or WhatsApp handler unavailable). Use the direct link or copy the message below.',
    };
  } catch (err: any) {
    return {
      opened: false,
      unavailableReason: err?.message || 'Unable to launch WhatsApp.',
    };
  }
}

export interface DeliverViaWhatsAppInput {
  sourceModule: string;
  clientRequestId?: string;
  documentKind?: string | null;
  documentId?: number | null;
  documentNumber?: string | null;
  customerId?: number | null;
  vendorId?: number | null;
  recipientName?: string | null;
  recipientPhone?: string | null;
  countryContext?: CountryPhoneContext | null;
  allowUnspecifiedRecipient?: boolean;
  message: string;
  /** Pre-built PDF or image file to attach natively when supported. */
  attachmentFile?: File | null;
  /** Optional lazy PDF resolver (only called if native file share is potentially available or requested). */
  resolveAttachmentFile?: () => Promise<File | null>;
  /** Generate an expiring protected document link when native attachment sharing is unavailable. */
  allowSecureLinkFallback?: boolean;
  accessPolicy?: ShareLinkAccessPolicy;
  periodStart?: string | null;
  periodEnd?: string | null;
  syncCommunicationsInbox?: boolean;
  /** Optional pre-prepared delivery record if user already generated the link before editing text. */
  preparedDelivery?: WhatsAppDeliveryDto | null;
  /** Currency code when fetching preview model from backend. */
  currencyCode?: string;
}

export interface DeliverViaWhatsAppResult {
  ok: boolean;
  state: WhatsAppDeliveryState;
  deliveryMode: WhatsAppDeliveryMode;
  delivery: WhatsAppDeliveryDto | null;
  normalizedPhone: string | null;
  whatsappUrl: string | null;
  finalMessage: string;
  shareUrl: string | null;
  shareVerificationHint: string | null;
  errorCode?: string;
  errorMessage?: string;
  whatsappUnavailable?: boolean;
}

/**
 * Resolve PDF File automatically from backend document preview when a documentKind + documentId is provided.
 */
export async function resolveDocumentPdfById(
  kind: string,
  id: number,
  currencyCode = 'MWK',
  companyName?: string
): Promise<File | null> {
  try {
    const raw = await documentsApi.getDocumentPreview(kind as any, id);
    const model = mapApiPreviewToModel(raw, currencyCode);
    return await generatePdfFileFromPreviewModel(model, companyName);
  } catch {
    return null;
  }
}

/**
 * Shared WhatsApp delivery pipeline with duplicate-click lock, international phone
 * validation, native PDF sharing, secure expiring link fallback, and honest state tracking.
 */
export async function deliverViaWhatsApp(
  input: DeliverViaWhatsAppInput
): Promise<DeliverViaWhatsAppResult> {
  const opKey = `${input.sourceModule}:${input.documentKind || 'msg'}:${input.documentNumber || input.recipientPhone || 'anon'}`;
  const active = inFlightOperations.get(opKey);
  if (active) {
    return active;
  }

  const run = (async (): Promise<DeliverViaWhatsAppResult> => {
    const rawMessage = String(input.message || '').trim();
    if (!rawMessage) {
      return {
        ok: false,
        state: 'failed',
        deliveryMode: 'message_only',
        delivery: null,
        normalizedPhone: null,
        whatsappUrl: null,
        finalMessage: '',
        shareUrl: null,
        shareVerificationHint: null,
        errorCode: 'EMPTY_MESSAGE',
        errorMessage: 'Message text cannot be empty.',
      };
    }

    // 1. Validate & normalize phone number
    let normalizedPhone: string | null = null;
    if (!input.allowUnspecifiedRecipient || String(input.recipientPhone || '').trim()) {
      const phoneCheck = normalizePhoneToInternational(input.recipientPhone, input.countryContext);
      if (!phoneCheck.ok) {
        return {
          ok: false,
          state: 'failed',
          deliveryMode: 'message_only',
          delivery: null,
          normalizedPhone: null,
          whatsappUrl: null,
          finalMessage: rawMessage,
          shareUrl: null,
          shareVerificationHint: null,
          errorCode: phoneCheck.code,
          errorMessage: phoneCheck.reason,
        };
      }
      normalizedPhone = phoneCheck.e164;
    }

    // 2. Prepare attachment file if provided or resolvable
    let fileToShare = input.attachmentFile || null;
    if (!fileToShare && input.resolveAttachmentFile && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        fileToShare = await input.resolveAttachmentFile();
      } catch {
        fileToShare = null;
      }
    }
    const nativeSupported = canShareFileNatively(fileToShare);

    // 3. Decide delivery mode & prepare backend tracking / protected link
    let delivery = input.preparedDelivery || null;
    let deliveryMode: WhatsAppDeliveryMode = delivery?.deliveryMode
      ? delivery.deliveryMode
      : nativeSupported
        ? 'native_pdf_share'
        : input.allowSecureLinkFallback && input.documentKind && input.documentId && Number(input.documentId) > 0
          ? 'secure_link_fallback'
          : 'message_only';

    const clientRequestId = input.clientRequestId || createClientRequestId(input.sourceModule);

    if (!delivery && normalizedPhone) {
      try {
        const prep = await whatsappApi.prepareDelivery({
          clientRequestId,
          sourceModule: input.sourceModule,
          documentKind: input.documentKind ?? null,
          documentId: input.documentId ?? null,
          documentNumber: input.documentNumber ?? null,
          customerId: input.customerId ?? null,
          vendorId: input.vendorId ?? null,
          recipientName: input.recipientName ?? null,
          recipientPhone: normalizedPhone,
          deliveryMode,
          messageLength: rawMessage.length,
          createShareLink: deliveryMode === 'secure_link_fallback',
          accessPolicy: input.accessPolicy || 'recipient_verified',
          periodStart: input.periodStart ?? null,
          periodEnd: input.periodEnd ?? null,
          syncCommunicationsInbox: input.syncCommunicationsInbox,
          messageBodyForInbox: input.syncCommunicationsInbox ? rawMessage : null,
        });
        delivery = prep.delivery;
        deliveryMode = delivery.deliveryMode;
      } catch (err: any) {
        return {
          ok: false,
          state: 'failed',
          deliveryMode,
          delivery: null,
          normalizedPhone,
          whatsappUrl: null,
          finalMessage: rawMessage,
          shareUrl: null,
          shareVerificationHint: null,
          errorCode: err?.code || 'PREPARE_FAILED',
          errorMessage: err?.message || 'Unable to prepare WhatsApp delivery.',
        };
      }
    }

    // 4. Build final message with protected link (if secure_link_fallback)
    let finalMessage = rawMessage;
    const shareUrl = delivery?.shareUrl || null;
    const shareVerificationHint = delivery?.shareVerificationHint || null;
    if (shareUrl && !finalMessage.includes(shareUrl)) {
      const linkFooter = [
        '',
        `Protected document link: ${shareUrl}`,
        shareVerificationHint ? `(${shareVerificationHint})` : null,
      ]
        .filter(Boolean)
        .join('\n');
      finalMessage = `${finalMessage}\n${linkFooter}`;
    }

    const urlRes = buildWhatsAppConversationUrl(normalizedPhone, finalMessage, {
      countryContext: input.countryContext,
      allowUnspecifiedRecipient: input.allowUnspecifiedRecipient,
    });
    const whatsappUrl = urlRes.ok ? urlRes.url : null;

    // 5. Try native file sharing when supported
    if (nativeSupported && fileToShare) {
      try {
        await navigator.share({
          title: input.documentNumber
            ? `${input.documentKind || 'Document'} ${input.documentNumber}`
            : 'Prime Printing Document',
          text: finalMessage,
          files: [fileToShare],
        });
        if (delivery) {
          delivery = (
            await whatsappApi.updateDeliveryState(delivery.id, {
              state: 'whatsapp_opened',
              communicationMessageId: delivery.communicationMessageId,
            })
          ).delivery;
        }
        return {
          ok: true,
          state: 'whatsapp_opened',
          deliveryMode: 'native_pdf_share',
          delivery,
          normalizedPhone,
          whatsappUrl,
          finalMessage,
          shareUrl,
          shareVerificationHint,
        };
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          if (delivery) {
            delivery = (
              await whatsappApi.updateDeliveryState(delivery.id, {
                state: 'cancelled',
                failureReason: 'Native share sheet cancelled by user',
                communicationMessageId: delivery.communicationMessageId,
              })
            ).delivery;
          }
          return {
            ok: false,
            state: 'cancelled',
            deliveryMode: 'native_pdf_share',
            delivery,
            normalizedPhone,
            whatsappUrl,
            finalMessage,
            shareUrl,
            shareVerificationHint,
            errorCode: 'SHARE_CANCELLED',
            errorMessage: 'Sharing was cancelled before selecting WhatsApp.',
          };
        }
        // Non-abort share error -> fall back cleanly to WhatsApp URL if possible
      }
    }

    // 6. Open WhatsApp conversation URL with prefilled editable message
    if (!whatsappUrl) {
      if (delivery) {
        delivery = (
          await whatsappApi.updateDeliveryState(delivery.id, {
            state: 'failed',
            failureReason: 'Unable to construct valid WhatsApp URL',
            communicationMessageId: delivery.communicationMessageId,
          })
        ).delivery;
      }
      return {
        ok: false,
        state: 'failed',
        deliveryMode,
        delivery,
        normalizedPhone,
        whatsappUrl: null,
        finalMessage,
        shareUrl,
        shareVerificationHint,
        errorCode: 'INVALID_WHATSAPP_URL',
        errorMessage: 'Could not construct a valid WhatsApp conversation link.',
      };
    }

    const launch = openWhatsAppConversation(whatsappUrl);
    if (!launch.opened) {
      if (delivery) {
        delivery = (
          await whatsappApi.updateDeliveryState(delivery.id, {
            state: 'failed',
            failureReason: launch.unavailableReason || 'WhatsApp unavailable or popup blocked',
            communicationMessageId: delivery.communicationMessageId,
          })
        ).delivery;
      }
      return {
        ok: false,
        state: 'failed',
        deliveryMode,
        delivery,
        normalizedPhone,
        whatsappUrl,
        finalMessage,
        shareUrl,
        shareVerificationHint,
        whatsappUnavailable: true,
        errorCode: 'WHATSAPP_UNAVAILABLE',
        errorMessage: launch.unavailableReason || 'WhatsApp could not be opened.',
      };
    }

    if (delivery) {
      delivery = (
        await whatsappApi.updateDeliveryState(delivery.id, {
          state: 'whatsapp_opened',
          communicationMessageId: delivery.communicationMessageId,
        })
      ).delivery;
    }

    return {
      ok: true,
      state: 'whatsapp_opened',
      deliveryMode,
      delivery,
      normalizedPhone,
      whatsappUrl,
      finalMessage,
      shareUrl,
      shareVerificationHint,
    };
  })();

  inFlightOperations.set(opKey, run);
  try {
    return await run;
  } finally {
    inFlightOperations.delete(opKey);
  }
}

export async function confirmWhatsAppSent(delivery: WhatsAppDeliveryDto): Promise<WhatsAppDeliveryDto> {
  const res = await whatsappApi.updateDeliveryState(delivery.id, {
    state: 'user_confirmed_sent',
    communicationMessageId: delivery.communicationMessageId,
  });
  return res.delivery;
}

export async function markWhatsAppCancelled(
  delivery: WhatsAppDeliveryDto,
  reason = 'User cancelled sending in WhatsApp'
): Promise<WhatsAppDeliveryDto> {
  const res = await whatsappApi.updateDeliveryState(delivery.id, {
    state: 'cancelled',
    failureReason: reason,
    communicationMessageId: delivery.communicationMessageId,
  });
  return res.delivery;
}
