import React from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { PageHeader, PageShell } from '../common/ui';
import { PriceCardsTab } from './smart-ops/PriceCardsTab';

/** Standalone Price Cards module (Operations Hub). */
export const PriceCardsView: React.FC = () => (
  <PageShell>
    <PageHeader
      title="Price Cards"
      subtitle="Generate WhatsApp-ready price cards from live POS pricing."
      icon={<ImageIcon className="h-4 w-4" strokeWidth={1.75} />}
    />
    <PriceCardsTab />
  </PageShell>
);

export default PriceCardsView;
