import React, { useEffect, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { Button, PageHeader, PageShell } from '../common/ui';
import { CustomerStatementWorkspace } from '../customers/CustomerStatementWorkspace';
import {
  consumePendingCustomerStatementTarget,
  CustomerStatementOpenTarget,
  OPEN_CUSTOMER_STATEMENT_EVENT,
  openCustomerRecord,
} from '../../services/recordNavigation';
import { ScrollText, Users } from 'lucide-react';

/**
 * Unified Customer Statements module (`customer-statement` route).
 * Uses the exact same CustomerStatementWorkspace engine as Customer Center
 * and the global CustomerStatementModal so individual, branch, consolidated,
 * aging, snapshot archiving, PDF printing, and email/WhatsApp sending stay
 * 100% consistent across the application.
 */
export const ComplianceView: React.FC = () => {
  const { setCurrentView } = useAccounting();
  const [target, setTarget] = useState<CustomerStatementOpenTarget | null>(() =>
    consumePendingCustomerStatementTarget()
  );
  const [activeCustomerId, setActiveCustomerId] = useState<number | null>(
    target?.customerId ?? null
  );

  useEffect(() => {
    const pending = consumePendingCustomerStatementTarget();
    if (pending) {
      setTarget(pending);
      setActiveCustomerId(pending.customerId);
    }
    const onOpenTarget = (e: Event) => {
      const detail = (e as CustomEvent<CustomerStatementOpenTarget>).detail;
      if (detail?.customerId) {
        consumePendingCustomerStatementTarget();
        setTarget(detail);
        setActiveCustomerId(detail.customerId);
      }
    };
    window.addEventListener(OPEN_CUSTOMER_STATEMENT_EVENT, onOpenTarget);
    return () => window.removeEventListener(OPEN_CUSTOMER_STATEMENT_EVENT, onOpenTarget);
  }, []);

  const handleOpenCustomerCenter = () => {
    if (activeCustomerId && Number.isInteger(activeCustomerId) && activeCustomerId > 0) {
      openCustomerRecord(activeCustomerId);
    }
    setCurrentView('customers');
  };

  return (
    <PageShell>
      <PageHeader
        title="Customer Statements"
        subtitle="Generate individual, branch, or consolidated customer billing statements, archive snapshots, print verified PDFs, and send by email or WhatsApp."
        icon={<ScrollText className="h-5 w-5" />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={handleOpenCustomerCenter}
            icon={<Users className="h-3.5 w-3.5" />}
          >
            {activeCustomerId ? 'Open in Customer Center' : 'Customer Center'}
          </Button>
        }
      />

      <CustomerStatementWorkspace
        layout="page"
        showHistory={true}
        customerId={target?.customerId}
        initialPeriodStart={target?.periodStart}
        initialPeriodEnd={target?.periodEnd}
        initialStatementType={target?.statementType}
        initialBranchId={target?.branchId}
        saveSnapshotOnOpen={target?.saveSnapshot ?? false}
        onCustomerChange={setActiveCustomerId}
      />
    </PageShell>
  );
};