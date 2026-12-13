import React from 'react';
import { Percent } from 'lucide-react';
import { PageHeader, PageShell } from '../common/ui';
import { PromotionsTab } from './smart-ops/PromotionsTab';

/** Standalone Promotions module (Operations Hub). */
export const PromotionsView: React.FC = () => (
  <PageShell>
    <PageHeader
      title="Promotions"
      subtitle="Manage discount codes, BOGO offers, and bundle promotions."
      icon={<Percent className="h-4 w-4" strokeWidth={1.75} />}
    />
    <PromotionsTab />
  </PageShell>
);

export default PromotionsView;
