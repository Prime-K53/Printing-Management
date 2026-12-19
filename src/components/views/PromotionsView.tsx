import React from 'react';
import { Percent } from 'lucide-react';
import { PageHeader, PageShell } from '../common/ui';
import { PromotionsTab } from './smart-ops/PromotionsTab';

/** Standalone Promotions module (Operations Hub) — code-based POS offers, BOGO & bundles. */
export const PromotionsView: React.FC = () => (
  <PageShell>
    <PageHeader
      title="Promo Codes & Offers"
      subtitle="Manage coupon codes, BOGO offers, bundle promotions, redemptions, and WhatsApp price card offers."
      icon={<Percent className="h-4 w-4" strokeWidth={1.75} />}
    />
    <PromotionsTab />
  </PageShell>
);

export default PromotionsView;
