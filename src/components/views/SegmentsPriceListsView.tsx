import React from 'react';
import { Layers } from 'lucide-react';
import { PageHeader, PageShell } from '../common/ui';
import { SegmentsAndPriceListsHub } from '../customers/pricing/SegmentsAndPriceListsHub';

/** Standalone Segments & Price Lists module (Customers Hub). */
export const SegmentsPriceListsView: React.FC = () => (
  <PageShell>
    <PageHeader
      title="Segments & Price Lists"
      subtitle="Manage customer segments, price lists, quantity tiers, auto-promo rules, bulk updates, simulation, and pricing approvals."
      icon={<Layers className="h-4 w-4" strokeWidth={1.75} />}
    />
    <div className="surface overflow-hidden">
      <SegmentsAndPriceListsHub />
    </div>
  </PageShell>
);

export default SegmentsPriceListsView;
