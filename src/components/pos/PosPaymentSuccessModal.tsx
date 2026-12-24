import React, { useEffect, useState } from 'react';
import { Check, ExternalLink, MessageCircle, Printer } from 'lucide-react';
import type { ApiPosCatalog } from '../../services/smartOpsApi';
import { formatCurrency } from '../../utils/currency';
import type { WhatsAppDeliveryState } from '../../shared/whatsapp';

type CompletedOrder = ApiPosCatalog['recentOrders'][number];

export interface PosPaymentSuccessModalProps {
  open: boolean;
  order: CompletedOrder | null;
  currency: string;
  paymentTimeLabel?: string;
  onNewOrder: () => void;
  onPrintReceipt: (order: CompletedOrder) => void;
  whatsappPhone?: string;
  onWhatsappPhoneChange?: (val: string) => void;
  onSendWhatsApp?: (order: CompletedOrder, phone: string) => void;
  whatsappBusy?: boolean;
  whatsappError?: string | null;
  whatsappState?: WhatsAppDeliveryState | null;
  whatsappLaunchUrl?: string | null;
  onConfirmWhatsAppSent?: () => void;
  onCancelWhatsApp?: () => void;
  onOpenWhatsAppUrl?: (url: string) => void;
}

function formatPaymentMethodLabel(order: CompletedOrder): string {
  if (order.tenderMode === 'split') return 'Split Payment';
  if (order.tenders?.[0]?.tenderMethod) return order.tenders[0].tenderMethod;
  switch (order.tenderMode) {
    case 'mobile_money':
      return 'Mobile Money';
    case 'bank_transfer':
      return 'Bank Transfer';
    case 'on_account':
      return 'On Account';
    case 'card':
      return 'Card';
    default:
      return 'Cash';
  }
}

export const PosPaymentSuccessModal: React.FC<PosPaymentSuccessModalProps> = ({
  open,
  order,
  currency,
  paymentTimeLabel,
  onNewOrder,
  onPrintReceipt,
  whatsappPhone = '',
  onWhatsappPhoneChange,
  onSendWhatsApp,
  whatsappBusy = false,
  whatsappError,
  whatsappState,
  whatsappLaunchUrl,
  onConfirmWhatsAppSent,
  onCancelWhatsApp,
  onOpenWhatsAppUrl,
}) => {
  const [showWhatsapp, setShowWhatsapp] = useState(false);

  useEffect(() => {
    if (!open) {
      setShowWhatsapp(false);
    }
  }, [open]);

  if (!open || !order) return null;

  const displayTime = paymentTimeLabel || order.orderDate;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-brand-950/55 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-success-modal-title"
        className="w-full max-w-[392px] rounded-2xl border border-hairline bg-paper px-7 pb-6 pt-8 text-center shadow-2xl"
      >
        {/* Success Emblem */}
        <div className="mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-full bg-emerald-600 text-white ring-[10px] ring-emerald-50 dark:bg-emerald-500 dark:ring-emerald-500/15">
          <Check className="h-10 w-10 stroke-[3]" aria-hidden="true" />
        </div>

        <h2
          id="pos-success-modal-title"
          className="text-2xl font-bold tracking-tight text-ink-heading"
        >
          Payment Success!
        </h2>

        <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
          {formatCurrency(order.total, currency)}
        </div>

        <div className="my-5 border-t border-hairline" />

        {/* Summary Rows */}
        <div className="space-y-2.5 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-ink-3">Order ID</span>
            <span className="font-semibold tabular-nums text-ink-heading">
              {order.receiptNumber}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-ink-3">Payment Method</span>
            <span className="font-semibold text-ink-heading">
              {formatPaymentMethodLabel(order)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-ink-3">Payment Time</span>
            <span className="font-semibold tabular-nums text-ink-heading">
              {displayTime}
            </span>
          </div>
          {order.changeDue > 0 && (
            <div className="flex items-center justify-between gap-3 border-t border-dashed border-hairline pt-2.5">
              <span className="font-medium text-emerald-700 dark:text-emerald-400">
                Change Due
              </span>
              <span className="font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                {formatCurrency(order.changeDue, currency)}
              </span>
            </div>
          )}
        </div>

        {/* Optional WhatsApp Receipt Delivery */}
        {onSendWhatsApp && (
          <div className="mt-4">
            {!showWhatsapp && !whatsappState && !whatsappError ? (
              <button
                type="button"
                onClick={() => setShowWhatsapp(true)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-3 transition hover:text-brand-700 dark:hover:text-brand-300"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                Send receipt via WhatsApp
              </button>
            ) : (
              <div className="space-y-2 rounded-xl border border-hairline bg-paper-subtle p-3 text-left">
                <div className="flex gap-2">
                  <input
                    type="tel"
                    value={whatsappPhone}
                    onChange={e => onWhatsappPhoneChange?.(e.target.value)}
                    placeholder="WhatsApp phone number"
                    aria-label="WhatsApp phone number"
                    className="app-input app-input-mono min-w-0 flex-1 text-xs"
                  />
                  <button
                    type="button"
                    disabled={whatsappBusy}
                    onClick={() => onSendWhatsApp(order, whatsappPhone)}
                    className="btn btn-emerald shrink-0 px-3 text-xs"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    {whatsappBusy ? 'Sending…' : 'Send'}
                  </button>
                </div>
                {whatsappError && (
                  <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                    {whatsappError}
                  </p>
                )}
                {whatsappState === 'whatsapp_opened' && onConfirmWhatsAppSent && (
                  <div className="flex items-center justify-between gap-2 text-[11px] text-brand-700 dark:text-brand-300">
                    <span>Confirm once sent:</span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        disabled={whatsappBusy}
                        onClick={onConfirmWhatsAppSent}
                        className="btn btn-primary btn-sm text-[11px]"
                      >
                        Confirm
                      </button>
                      {onCancelWhatsApp && (
                        <button
                          type="button"
                          disabled={whatsappBusy}
                          onClick={onCancelWhatsApp}
                          className="btn btn-secondary btn-sm text-[11px]"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {whatsappLaunchUrl && whatsappState === 'failed' && onOpenWhatsAppUrl && (
                  <button
                    type="button"
                    onClick={() => onOpenWhatsAppUrl(whatsappLaunchUrl)}
                    className="btn btn-secondary btn-sm w-full text-xs"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Conversation Link
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Primary Action */}
        <button
          type="button"
          onClick={onNewOrder}
          className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white shadow-xs transition hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
        >
          New Order
        </button>

        {/* Secondary Action */}
        <button
          type="button"
          onClick={() => onPrintReceipt(order)}
          className="mt-3.5 inline-flex w-full items-center justify-center gap-2 rounded-lg py-2 text-sm font-semibold text-ink-heading transition hover:bg-paper-subtle hover:text-emerald-700 dark:hover:text-emerald-400"
        >
          <Printer className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          Print Receipt
        </button>
      </div>
    </div>
  );
};
