import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import { CreditCard, Plus } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { commercialApi } from '../../services/commercialApi';
import { documentsApi } from '../../services/documentsApi';
import { DocumentPreviewKind, mapApiPreviewToModel } from '../../types/documents';
import {
  OPEN_INVOICE_EVENT,
  consumePendingInvoiceTarget,
  openInvoiceRecord,
  type InvoiceOpenTarget,
} from '../../services/recordNavigation';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { confirmActionModal } from '../../design-system';
import { Button, InlineAlert, LoadingState, PageHeader, PageShell } from '../common/ui';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { CustomerPaymentsTable } from './InvoicesView';
import { ReceiptDetailsWorkspace } from '../documents/ReceiptDetailsWorkspace';

/**
 * Standalone Payments workspace (Customers & Sales hub → Payments).
 * Reuses the A/R ledger's payments table and receipt workspace; record
 * navigation deep-links highlight the target payment row.
 */
export const PaymentsView: React.FC = () => {
  const { companyProfile, triggerShortcutNotice, setCurrentView, openDocumentPreview, setIsReceivePaymentOpen } =
    useAccounting();
  const { activeCompany, authenticated, permissions, hasPermission } = useAuth();
  const currency = companyProfile.currency || 'K';
  const canWrite = hasPermission('invoices:write');

  const initialPaymentsCache = useMemo(
    () => getViewCache<any[]>('payments:list', activeCompany?.id),
    [activeCompany?.id]
  );

  const [payments, setPayments] = useState<any[]>(() => initialPaymentsCache ?? []);
  const [loading, setLoading] = useState(() => !initialPaymentsCache);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);

  const loadPayments = useCallback(async () => {
    const cached = getViewCache<any[]>('payments:list', activeCompany?.id);
    if (!cached) {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const next = await commercialApi.listPayments();
      setPayments(next);
      setViewCache('payments:list', next, activeCompany?.id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load customer payments');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id]);

  useEffect(() => {
    void loadPayments();
  }, [loadPayments]);

  // Refresh after the global Receive Payment modal posts a payment.
  useEffect(() => {
    const onUpdated = () => void loadPayments();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [loadPayments]);

  const handleOpenPreview = async (kind: DocumentPreviewKind, id: number) => {
    try {
      const raw = await documentsApi.getDocumentPreview(kind, id);
      openDocumentPreview(mapApiPreviewToModel(raw, currency));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load document preview');
    }
  };

  // Receipt Details Workspace (mirrors the A/R payments tab behaviour)
  const [receiptOpenId, setReceiptOpenId] = useState<number | null>(null);
  const [receiptWorkspace, setReceiptWorkspace] = useState<any | null>(null);
  const [receiptWorkspaceLoading, setReceiptWorkspaceLoading] = useState(false);
  const [receiptWorkspaceError, setReceiptWorkspaceError] = useState<string | null>(null);
  const receiptClickGuardRef = useRef<{ id: number; at: number } | null>(null);

  const openReceiptWorkspace = useCallback(async (paymentId: number, force = false) => {
    const now = Date.now();
    if (
      !force &&
      receiptClickGuardRef.current &&
      receiptClickGuardRef.current.id === paymentId &&
      now - receiptClickGuardRef.current.at < 450
    ) {
      return;
    }
    receiptClickGuardRef.current = { id: paymentId, at: now };
    setReceiptOpenId(paymentId);
    setReceiptWorkspaceLoading(true);
    setReceiptWorkspaceError(null);
    try {
      setReceiptWorkspace(await commercialApi.getReceiptWorkspace(paymentId));
    } catch (err: any) {
      setReceiptWorkspaceError(err?.message || 'Failed to load payment receipt workspace');
    } finally {
      setReceiptWorkspaceLoading(false);
    }
  }, []);

  // Cross-view payment deep-links: highlight + scroll to the target row.
  const pendingTargetRef = useRef<InvoiceOpenTarget | null>(null);

  const applyPaymentTarget = useCallback(
    (target: InvoiceOpenTarget | null): boolean => {
      if (!target || !(target.tab === 'payments' || target.paymentId || target.paymentNumber)) return false;
      const pmt = payments.find(
        p =>
          (target.paymentId != null && p.id === target.paymentId) ||
          (target.paymentNumber &&
            String(p.paymentNumber).trim().toUpperCase() === String(target.paymentNumber).trim().toUpperCase())
      );
      if (!pmt) return false;
      setHighlightedId(pmt.id);
      window.requestAnimationFrame(() => {
        window.setTimeout(() => {
          const row = document.querySelector<HTMLElement>(`[data-record-id="payment-${pmt.id}"]`);
          if (row && typeof row.scrollIntoView === 'function') {
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }, 60);
      });
      return true;
    },
    [payments]
  );

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<InvoiceOpenTarget>).detail;
      if (!detail || !(detail.tab === 'payments' || detail.paymentId || detail.paymentNumber)) return;
      if (applyPaymentTarget(detail)) {
        pendingTargetRef.current = null;
      } else {
        pendingTargetRef.current = detail;
      }
    };
    window.addEventListener(OPEN_INVOICE_EVENT, onOpen);

    const pending = consumePendingInvoiceTarget() || pendingTargetRef.current;
    if (pending) {
      if (applyPaymentTarget(pending)) {
        pendingTargetRef.current = null;
      } else {
        pendingTargetRef.current = pending;
      }
    }
    return () => window.removeEventListener(OPEN_INVOICE_EVENT, onOpen);
  }, [applyPaymentTarget]);

  if (receiptOpenId != null) {
    return (
      <PageShell>
        <ReceiptDetailsWorkspace
          workspace={receiptWorkspace}
          loading={receiptWorkspaceLoading}
          error={receiptWorkspaceError}
          onBack={() => {
            setReceiptOpenId(null);
            setReceiptWorkspace(null);
            setReceiptWorkspaceError(null);
          }}
          onRefresh={() => void openReceiptWorkspace(receiptOpenId, true)}
          onPrintPreview={id => void handleOpenPreview('payment_receipt', id)}
          onVoidReceipt={async (paymentId, receiptNumber) => {
            const ok = await confirmActionModal({
              title: `Void Receipt ${receiptNumber}?`,
              message:
                'This posts a compensating reversal journal entry and restores open balances on allocated invoices. The original receipt remains immutable for audit.',
              confirmLabel: 'Void Receipt',
              destructive: true,
            });
            if (!ok.confirmed) return;
            try {
              await commercialApi.voidPayment(paymentId);
              triggerShortcutNotice(`Reversed receipt ${receiptNumber}`);
              await loadPayments();
              await openReceiptWorkspace(paymentId, true);
            } catch (err: any) {
              triggerShortcutNotice(err?.message || 'Could not void payment receipt', 'error');
            }
          }}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Payments"
        subtitle="Record and track customer payments received against invoices."
        icon={<CreditCard className="h-4 w-4" strokeWidth={1.75} />}
      />

      {errorMsg && (
        <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
          {errorMsg}
        </InlineAlert>
      )}

      <ContentReveal
        loading={loading && payments.length === 0}
        fallback={<LoadingState label="Loading customer payments..." rows={5} />}
        revealKey="payments-register"
      >
        <CustomerPaymentsTable
          payments={payments}
          currency={currency}
          authenticated={authenticated}
          permissions={permissions}
          role={activeCompany?.role || null}
          companyId={activeCompany?.id ?? null}
          canWrite={canWrite}
          highlightedId={highlightedId}
          headerAction={
            canWrite ? (
              <Button
                variant="emerald"
                size="sm"
                onClick={() => setIsReceivePaymentOpen(true)}
                icon={<Plus className="w-3.5 h-3.5" />}
              >
                Record Payment
              </Button>
            ) : undefined
          }
          onPreview={id => void handleOpenPreview('payment_receipt', id)}
          onOpenWorkspace={id => void openReceiptWorkspace(id)}
          onOpenCustomer={() => setCurrentView('customers')}
          onOpenInvoiceNumber={({ invoiceId, invoiceNumber }) => {
            openInvoiceRecord({ invoiceId, invoiceNumber, tab: 'invoices', mode: 'highlight' });
            setCurrentView('invoices');
          }}
          reload={loadPayments}
          notify={(m, t) => triggerShortcutNotice(m, t)}
        />
      </ContentReveal>
      <div className="mt-4">
        <AiAssistPanel
          title="Prime Intelligence — Payments & Cash"
          moduleName="payments"
          context="Customer Payments Workspace"
          suggestions={[
            'Summarize recent cash collections and AR ageing',
            'Which overdue invoices should we follow up first?',
            'Compare cash inflows against upcoming supplier bills',
          ]}
        />
      </div>
    </PageShell>
  );
};

export default PaymentsView;
