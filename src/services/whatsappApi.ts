import { requestJson, buildQuery } from './http';
import type { WhatsAppDeliveryMode, WhatsAppDeliveryState } from '../shared/whatsapp';

export type ShareLinkAccessPolicy = 'authenticated_only' | 'recipient_verified';

export interface WhatsAppDeliveryDto {
  id: number;
  companyId: number;
  clientRequestId: string;
  sourceModule: string;
  documentKind: string | null;
  documentId: number | null;
  documentNumber: string | null;
  recipientName: string | null;
  recipientPhone: string;
  deliveryMode: WhatsAppDeliveryMode;
  state: WhatsAppDeliveryState;
  shareLinkId: number | null;
  shareUrl: string | null;
  shareExpiresAt: string | null;
  shareAccessPolicy: ShareLinkAccessPolicy | null;
  shareVerificationHint: string | null;
  communicationMessageId: number | null;
  failureReason: string | null;
  preparedAt: string;
  openedAt: string | null;
  confirmedSentAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
}

export interface PrepareWhatsAppDeliveryPayload {
  clientRequestId: string;
  sourceModule: string;
  documentKind?: string | null;
  documentId?: number | null;
  documentNumber?: string | null;
  customerId?: number | null;
  vendorId?: number | null;
  recipientName?: string | null;
  recipientPhone?: string | null;
  deliveryMode: WhatsAppDeliveryMode;
  messageLength?: number;
  createShareLink?: boolean;
  accessPolicy?: ShareLinkAccessPolicy;
  expiresInHours?: number;
  periodStart?: string | null;
  periodEnd?: string | null;
  syncCommunicationsInbox?: boolean;
  messageBodyForInbox?: string | null;
}

export const whatsappApi = {
  prepareDelivery(payload: PrepareWhatsAppDeliveryPayload) {
    return requestJson<{ delivery: WhatsAppDeliveryDto; idempotentReplay: boolean }>(
      '/api/whatsapp/deliveries/prepare',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  updateDeliveryState(
    deliveryId: number,
    payload: {
      state: WhatsAppDeliveryState;
      failureReason?: string | null;
      communicationMessageId?: number | null;
    }
  ) {
    return requestJson<{ delivery: WhatsAppDeliveryDto }>(
      `/api/whatsapp/deliveries/${deliveryId}/state`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  listDeliveries(params?: { documentKind?: string; documentId?: number; limit?: number }) {
    return requestJson<{ deliveries: WhatsAppDeliveryDto[] }>(
      `/api/whatsapp/deliveries${buildQuery(params || {})}`
    );
  },

  revokeShareLink(linkId: number) {
    return requestJson<{ revoked: boolean }>(`/api/whatsapp/links/${linkId}/revoke`, {
      method: 'POST',
    });
  },
};
