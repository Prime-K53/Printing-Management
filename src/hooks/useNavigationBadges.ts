import { useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../context/AccountingContext';
import { STOCKED_ITEM_TYPES } from '../types/accounting';
import type { NavigationBadgeCounts } from '../config/navigationConfig';

/**
 * Resolves live navigation badge counts from `/api/navigation/badges`,
 * falling back to already-loaded AccountingContext collections when offline
 * or when a specific endpoint key is omitted.
 */
export function useNavigationBadges(refreshKey?: string): NavigationBadgeCounts {
  const {
    invoices,
    bills,
    inventoryItems,
    quickPrintJobs,
    examPapers,
    printingContracts,
  } = useAccounting();

  const [serverBadges, setServerBadges] = useState<NavigationBadgeCounts>({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/navigation/badges', { credentials: 'include' });
        if (!res.ok) return;
        const payload = (await res.json()) as { badges?: NavigationBadgeCounts };
        if (!cancelled && payload.badges) {
          setServerBadges(payload.badges);
        }
      } catch {
        // Offline / server unavailable — local fallbacks still render where available.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const localBadges = useMemo<NavigationBadgeCounts>(() => {
    const today = new Date().toISOString().slice(0, 10);
    const listInvoices = invoices ?? [];
    const listBills = bills ?? [];
    const listInventory = inventoryItems ?? [];
    const listExams = examPapers ?? [];
    const listContracts = printingContracts ?? [];
    const listQuickJobs = quickPrintJobs ?? [];

    return {
      openInvoices: listInvoices.filter(
        i => !['paid', 'voided', 'cancelled', 'written_off'].includes(i.status as string)
      ).length,
      overdueInvoices: listInvoices.filter(
        i =>
          !['paid', 'voided', 'cancelled', 'written_off'].includes(i.status as string) &&
          (i.status === 'overdue' || (Boolean(i.dueDate) && i.dueDate < today && (i.balanceDue ?? 0) > 0))
      ).length,
      openBills: listBills.filter(b => b.status === 'open').length,
      lowStock: listInventory.filter(
        i => STOCKED_ITEM_TYPES.includes(i.type) && i.onHand <= i.reorderPoint
      ).length,
      readyExams: listExams.filter(p => p.status === 'completed').length,
      activeContracts: listContracts.filter(c => c.status === 'active').length,
      activeQuickJobs: listQuickJobs.length,
    };
  }, [invoices, bills, inventoryItems, examPapers, printingContracts, quickPrintJobs]);

  return useMemo<NavigationBadgeCounts>(() => {
    const pick = (key: keyof NavigationBadgeCounts) => {
      const serverVal = serverBadges[key];
      if (typeof serverVal === 'number') return serverVal;
      const localVal = localBadges[key];
      return typeof localVal === 'number' ? localVal : undefined;
    };

    return {
      openInvoices: pick('openInvoices'),
      overdueInvoices: pick('overdueInvoices'),
      openBills: pick('openBills'),
      lowStock: pick('lowStock'),
      readyExams: pick('readyExams'),
      activeContracts: pick('activeContracts'),
      activeQuickJobs: pick('activeQuickJobs'),
      pendingApprovals: pick('pendingApprovals'),
      pendingDeliveries: pick('pendingDeliveries'),
      pendingCommunications: pick('pendingCommunications'),
      unreadNotifications: pick('unreadNotifications'),
    };
  }, [localBadges, serverBadges]);
}
