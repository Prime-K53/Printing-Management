import React from 'react';
import { InvoicesView } from './InvoicesView';

/** Standalone Reminders & Log module (Customers & Sales hub). */
export const RemindersLogView: React.FC = () => (
  <InvoicesView
    lockedTab="collections"
    title="Reminders & Log"
    subtitle="Send payment reminders and review the collections log."
  />
);

export default RemindersLogView;
