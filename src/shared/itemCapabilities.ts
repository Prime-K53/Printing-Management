/**
 * Canonical classification and capability model for Prime Printing ERP items.
 *
 * Shared by both backend read/validation services and the unified
 * ItemDetailsWorkspace UI so neither side invents contradictory combinations.
 */

export type CanonicalItemType =
  | 'raw_material'
  | 'printed_product'
  | 'stationery'
  | 'printing_service';

export type ItemBomMode = 'none' | 'where_used' | 'required' | 'optional';

export type ItemCostingMethod =
  | 'moving_average'
  | 'bom_rollup'
  | 'standard_service';

export interface ItemCapabilities {
  itemType: CanonicalItemType;
  label: string;
  shortLabel: string;
  badgeTone: 'warning' | 'brand' | 'info' | 'success';
  description: string;
  tracksInventory: boolean;
  bomMode: ItemBomMode;
  bomEligible: boolean;
  productionEligible: boolean;
  procurementEligible: boolean;
  directSaleEligible: boolean;
  consumesMaterials: boolean;
  costingMethod: ItemCostingMethod;
  costingMethodLabel: string;
}

const CAPABILITY_MAP: Record<CanonicalItemType, ItemCapabilities> = {
  raw_material: {
    itemType: 'raw_material',
    label: 'Raw Material',
    shortLabel: 'Raw Material',
    badgeTone: 'warning',
    description: 'Internal production material tracked in inventory and consumed through controlled press jobs. Not directly invoiceable.',
    tracksInventory: true,
    bomMode: 'where_used',
    bomEligible: false,
    productionEligible: true,
    procurementEligible: true,
    directSaleEligible: false,
    consumesMaterials: true,
    costingMethod: 'moving_average',
    costingMethodLabel: 'Moving Average (Purchase → Usage UOM)',
  },
  printed_product: {
    itemType: 'printed_product',
    label: 'Printed Product',
    shortLabel: 'Printed Product',
    badgeTone: 'brand',
    description: 'Made-to-order BOM product. Finished-goods stock tracking is disabled; materials are consumed through production jobs.',
    tracksInventory: false,
    bomMode: 'required',
    bomEligible: true,
    productionEligible: true,
    procurementEligible: false,
    directSaleEligible: true,
    consumesMaterials: true,
    costingMethod: 'bom_rollup',
    costingMethodLabel: 'BOM Roll-Up (Authoritative Material Avg. Cost)',
  },
  stationery: {
    itemType: 'stationery',
    label: 'Stationery',
    shortLabel: 'Stationery',
    badgeTone: 'info',
    description: 'Purchased finished goods stocked for direct sale with perpetual inventory, reservations, and reorder tracking.',
    tracksInventory: true,
    bomMode: 'none',
    bomEligible: false,
    productionEligible: false,
    procurementEligible: true,
    directSaleEligible: true,
    consumesMaterials: false,
    costingMethod: 'moving_average',
    costingMethodLabel: 'Moving Average (Perpetual Inventory)',
  },
  printing_service: {
    itemType: 'printing_service',
    label: 'Service',
    shortLabel: 'Service',
    badgeTone: 'success',
    description: 'Non-stock printing or finishing service priced per unit with optional material/BOM consumption via production workflows.',
    tracksInventory: false,
    bomMode: 'optional',
    bomEligible: true,
    productionEligible: true,
    procurementEligible: false,
    directSaleEligible: true,
    consumesMaterials: true,
    costingMethod: 'standard_service',
    costingMethodLabel: 'Standard Service Rate & Optional BOM Cost',
  },
};

export function normalizeItemType(raw: unknown): CanonicalItemType {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'raw_material') return 'raw_material';
  if (s === 'printed_product') return 'printed_product';
  if (s === 'stationery') return 'stationery';
  return 'printing_service';
}

export function getItemCapabilities(rawType: unknown): ItemCapabilities {
  return CAPABILITY_MAP[normalizeItemType(rawType)];
}

export function getItemAvailabilityBadge(
  rawType: unknown,
  onHand: number,
  reserved: number,
  reorderPoint: number
): { label: string; tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral' } {
  const cap = getItemCapabilities(rawType);
  if (!cap.tracksInventory) {
    return cap.itemType === 'printed_product'
      ? { label: 'Made to Order · Non-Stock', tone: 'info' }
      : { label: 'Service · Non-Stock', tone: 'neutral' };
  }
  const available = onHand - reserved;
  if (onHand <= 0) return { label: 'Out of Stock', tone: 'danger' };
  if (reorderPoint > 0 && available <= reorderPoint) {
    return { label: 'Low Stock · Reorder', tone: 'warning' };
  }
  return { label: 'In Stock', tone: 'success' };
}

export function isStockManagedItem(itemType: unknown, isStockManaged?: unknown): boolean {
  const t = String(itemType || '').trim().toLowerCase();
  if (t === 'raw_material' || t === 'stationery') return true;
  return Boolean(isStockManaged);
}

export function deriveItemCategoryRole(itemType: unknown, isStockManaged?: unknown): string {
  const t = normalizeItemType(itemType);
  if (t === 'raw_material') return 'raw_material';
  if (t === 'stationery') return 'stationery';
  if (t === 'printed_product') return 'printed_product';
  if (Boolean(isStockManaged)) return 'stocked_service';
  return 'service';
}
