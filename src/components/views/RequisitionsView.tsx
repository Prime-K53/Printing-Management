import React from 'react';
import { BillsView } from './BillsView';

/** Standalone Requisitions module (Purchasing & Suppliers hub). */
export const RequisitionsView: React.FC = () => (
  <BillsView
    lockedTab="requisitions"
    title="Requisitions"
    subtitle="Approval-gated material demand requests that convert into supplier purchase orders."
  />
);

export default RequisitionsView;
