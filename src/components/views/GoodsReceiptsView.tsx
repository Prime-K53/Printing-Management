import React from 'react';
import { BillsView } from './BillsView';

/** Standalone Goods Receipts module (Purchasing & Suppliers hub). */
export const GoodsReceiptsView: React.FC = () => (
  <BillsView
    lockedTab="goodsReceipts"
    title="Goods Receipts"
    subtitle="Physical receipts recorded against open purchase orders; receiving stock does not post a supplier bill."
  />
);

export default GoodsReceiptsView;
