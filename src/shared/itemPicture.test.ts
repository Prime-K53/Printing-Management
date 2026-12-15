import { describe, expect, it } from 'vitest';
import { normalizeItemImageUrl, shouldShowItemPictures } from './itemPicture';

describe('itemPicture shared helpers', () => {
  it('validates raster image data URLs and rejects unsafe SVG/external URLs', () => {
    const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    expect(normalizeItemImageUrl(validPng)).toBe(validPng);
    expect(normalizeItemImageUrl('')).toBeNull();
    expect(normalizeItemImageUrl(null)).toBeNull();

    expect(() =>
      normalizeItemImageUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')
    ).toThrow(/Invalid item picture format/i);
    expect(() => normalizeItemImageUrl('https://example.com/item.png')).toThrow(
      /Invalid item picture format/i
    );
  });

  it('evaluates POS vs Inventory visibility for every display mode', () => {
    expect(shouldShowItemPictures({ itemPictureDisplayMode: 'pos_only' }, 'pos')).toBe(true);
    expect(shouldShowItemPictures({ itemPictureDisplayMode: 'pos_only' }, 'inventory')).toBe(false);

    expect(shouldShowItemPictures({ itemPictureDisplayMode: 'pos_and_inventory' }, 'pos')).toBe(true);
    expect(shouldShowItemPictures({ itemPictureDisplayMode: 'pos_and_inventory' }, 'inventory')).toBe(true);

    expect(shouldShowItemPictures({ itemPictureDisplayMode: 'inventory_only' }, 'pos')).toBe(false);
    expect(shouldShowItemPictures({ itemPictureDisplayMode: 'inventory_only' }, 'inventory')).toBe(true);

    expect(shouldShowItemPictures({ itemPictureDisplayMode: 'hidden' }, 'pos')).toBe(false);
    expect(shouldShowItemPictures({ itemPictureDisplayMode: 'hidden' }, 'inventory')).toBe(false);
  });
});
