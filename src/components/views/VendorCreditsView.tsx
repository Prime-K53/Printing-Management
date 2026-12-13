import React from 'react';
import { BillsView } from './BillsView';

/** Standalone Vendor Credits module (Purchasing & Suppliers hub). */
export const VendorCreditsView: React.FC = () => (
  <BillsView
    lockedTab="vendorCredits"
    title="Vendor Credits"
    subtitle="Record supplier credit memos for returns or allowances and apply credits against open vendor bills."
  />
);

export default VendorCreditsView;
