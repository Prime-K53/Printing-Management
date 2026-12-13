import React from 'react';
import { BillsView } from './BillsView';

/** Standalone Bill Payments module (Purchasing & Suppliers hub). */
export const BillPaymentsView: React.FC = () => (
  <BillsView
    lockedTab="payments"
    title="Bill Payments"
    subtitle="Record supplier disbursements, execute batch check runs, and manage payment allocations."
  />
);

export default BillPaymentsView;
