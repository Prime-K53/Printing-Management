import React from 'react';
import { InvoicesView } from './InvoicesView';

/** Standalone Recurring module (Customers & Sales hub). */
export const RecurringInvoicesView: React.FC = () => (
  <InvoicesView
    lockedTab="recurring"
    title="Recurring"
    subtitle="Schedule recurring invoices and run due billing automatically."
  />
);

export default RecurringInvoicesView;
