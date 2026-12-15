export type ItemPictureDisplayMode =
  | 'pos_only'
  | 'pos_and_inventory'
  | 'inventory_only'
  | 'hidden';

export type PosPictureLayout = 'thumbnail' | 'card_banner';

export interface ItemPictureDisplaySettings {
  itemPictureDisplayMode?: ItemPictureDisplayMode | string | null;
  posPictureLayout?: PosPictureLayout | string | null;
  showMissingPicturePlaceholder?: boolean | null;
  autoOptimizeItemPictures?: boolean | null;
  showPicturesInPosVariantPicker?: boolean | null;
}

export const ITEM_PICTURE_DISPLAY_MODES: readonly ItemPictureDisplayMode[] = [
  'pos_only',
  'pos_and_inventory',
  'inventory_only',
  'hidden',
];

export const POS_PICTURE_LAYOUTS: readonly PosPictureLayout[] = [
  'thumbnail',
  'card_banner',
];

/** Maximum characters (~1.5 MB binary after base64 encoding) for persisted item pictures. */
export const MAX_ITEM_IMAGE_DATA_URL_LENGTH = 2_000_000;

/**
 * Only safe raster data URLs are permitted (PNG, JPEG, WebP, GIF).
 * Rejects SVG (potential embedded scripts) and external URLs.
 */
export const RASTER_IMAGE_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i;

export function normalizeItemImageUrl(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error('Item picture must be a valid raster image data URL');
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_ITEM_IMAGE_DATA_URL_LENGTH) {
    throw new Error('Item picture is too large (maximum ~1.5 MB after encoding).');
  }
  if (!RASTER_IMAGE_DATA_URL_RE.test(trimmed)) {
    throw new Error('Invalid item picture format. Please upload a PNG, JPEG, WebP, or GIF image.');
  }
  return trimmed;
}

export function resolveItemPictureDisplayMode(
  settings?: ItemPictureDisplaySettings | null
): ItemPictureDisplayMode {
  const raw = settings?.itemPictureDisplayMode;
  if (raw && (ITEM_PICTURE_DISPLAY_MODES as readonly string[]).includes(raw)) {
    return raw as ItemPictureDisplayMode;
  }
  return 'pos_and_inventory';
}

export function resolvePosPictureLayout(
  settings?: ItemPictureDisplaySettings | null
): PosPictureLayout {
  const raw = settings?.posPictureLayout;
  if (raw && (POS_PICTURE_LAYOUTS as readonly string[]).includes(raw)) {
    return raw as PosPictureLayout;
  }
  return 'thumbnail';
}

export function shouldShowItemPictures(
  settings: ItemPictureDisplaySettings | null | undefined,
  surface: 'pos' | 'inventory'
): boolean {
  const mode = resolveItemPictureDisplayMode(settings);
  if (mode === 'hidden') return false;
  if (surface === 'pos') {
    return mode === 'pos_only' || mode === 'pos_and_inventory';
  }
  return mode === 'pos_and_inventory' || mode === 'inventory_only';
}
