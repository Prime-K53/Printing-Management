import React from 'react';
import { BillsView } from './BillsView';

/** Standalone Purchase Orders module (Purchasing & Suppliers hub). */
export const PurchaseOrdersView: React.FC = () => (
  <BillsView
    lockedTab="purchaseOrders"
    title="Purchase Orders"
    subtitle="Issue supplier purchase orders, approve drafts, receive ordered stock, and bill via three-way match."
  />
);

export default PurchaseOrdersView;
