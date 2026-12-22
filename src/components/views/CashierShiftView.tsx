import React from 'react';
import { Banknote } from 'lucide-react';
import { PageHeader, PageShell } from '../common/ui';
import { ShiftManager } from '../pos/ShiftManager';
import { SuspendedSalesView } from '../pos/SuspendedSalesView';
import { RefundPanel } from '../pos/RefundPanel';
import { BarcodeScanner } from '../pos/BarcodeScanner';
import { OnlineStatusBanner } from '../pos/OnlineStatusBanner';
import { PosReportsPanel } from '../pos/PosReportsPanel';

/** Standalone Cashier Shift module (Operations Hub). */
export const CashierShiftView: React.FC = () => (
  <PageShell>
    <PageHeader
      title="Cashier Shift"
      subtitle="Open and close the till, record cash movements, reconcile expected cash, and run X/Z/Y reports."
      icon={<Banknote className="h-4 w-4" strokeWidth={1.75} />}
    />
    <div className="space-y-6">
      <OnlineStatusBanner />
      <div className="grid gap-6 min-[900px]:grid-cols-2">
        <ShiftManager />
        <SuspendedSalesView />
      </div>
      <div className="grid gap-6 min-[900px]:grid-cols-2">
        <BarcodeScanner />
        <RefundPanel />
      </div>
      <PosReportsPanel />
    </div>
  </PageShell>
);

export default CashierShiftView;
