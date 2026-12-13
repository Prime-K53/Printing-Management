import React from 'react';
import { Megaphone } from 'lucide-react';
import { PageHeader, PageShell } from '../common/ui';
import { MarketingMessagesTab } from './smart-ops/MarketingMessagesTab';

/** Standalone Marketing Messages module (Operations Hub). */
export const MarketingMessagesView: React.FC = () => (
  <PageShell>
    <PageHeader
      title="Marketing Messages"
      subtitle="Automate WhatsApp messages, bulk campaigns, and customer communications."
      icon={<Megaphone className="h-4 w-4" strokeWidth={1.75} />}
    />
    <MarketingMessagesTab />
  </PageShell>
);

export default MarketingMessagesView;
