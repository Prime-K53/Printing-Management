import React from 'react';
import { BillsView } from './BillsView';

/** Standalone Auto-Replenish module (Purchasing & Suppliers hub). */
export const AutoReplenishView: React.FC = () => (
  <BillsView
    lockedTab="replenishment"
    title="Auto-Replenish"
    subtitle="Automated shortage forecasting, supplier ranking, replenishment approvals, and delivery tracking."
  />
);

export default AutoReplenishView;
