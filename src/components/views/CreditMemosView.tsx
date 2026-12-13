import React from 'react';
import { InvoicesView } from './InvoicesView';

/** Standalone Credit Memos module (Customers & Sales hub). */
export const CreditMemosView: React.FC = () => (
  <InvoicesView
    lockedTab="creditMemos"
    title="Credit Memos"
    subtitle="Issue credit memos and adjustments against customer invoices."
  />
);

export default CreditMemosView;
