import { beforeEach, describe, expect, it } from 'vitest';
import {
  SIDEBAR_CUSTOMIZATION_STORAGE_KEY,
  defaultSidebarCustomization,
  displayLabel,
  isPinnedRef,
  loadSidebarCustomization,
  moveIdInList,
  movePinnedRefInList,
  orderByIds,
  refKey,
  sanitizeSidebarCustomization,
  saveSidebarCustomization,
  togglePinnedRef,
  withRenamedLabel,
  type SidebarItemRef,
} from './useSidebarCustomization';

const mod = (id: string): SidebarItemRef => ({ kind: 'module', id });

beforeEach(() => {
  window.localStorage.clear();
});

describe('useSidebarCustomization helpers', () => {
  it('defaults to the daily-work pinned modules', () => {
    const custom = defaultSidebarCustomization();
    expect(custom.pinned.map(p => p.id)).toEqual(['quick-print', 'invoices', 'contracts']);
    expect(custom.labels).toEqual({});
    expect(custom.hubOrder).toBeNull();
    expect(custom.globalOrder).toBeNull();
    expect(custom.moduleOrders).toEqual({});
  });

  it('toggles pins on and off by kind+id', () => {
    const start = defaultSidebarCustomization();
    const bills: SidebarItemRef = { kind: 'module', id: 'bills', hubId: 'hub-purchasing-suppliers' };

    expect(isPinnedRef(start, bills)).toBe(false);
    const pinned = togglePinnedRef(start, bills);
    expect(isPinnedRef(pinned, bills)).toBe(true);
    expect(pinned.pinned.at(-1)).toEqual(bills);

    const unpinned = togglePinnedRef(pinned, { kind: 'module', id: 'bills' });
    expect(isPinnedRef(unpinned, bills)).toBe(false);
    // A hub/global with the same id is a different item
    expect(isPinnedRef(unpinned, { kind: 'hub', id: 'bills' })).toBe(false);
  });

  it('renames with trim, and an empty rename restores the default label', () => {
    const start = defaultSidebarCustomization();
    const ref = mod('bills');

    const renamed = withRenamedLabel(start, ref, '  Bills & Payables  ');
    expect(displayLabel(renamed, ref, 'Bills')).toBe('Bills & Payables');
    expect(renamed.labels[refKey(ref)]).toBe('Bills & Payables');

    const cleared = withRenamedLabel(renamed, ref, '   ');
    expect(displayLabel(cleared, ref, 'Bills')).toBe('Bills');
    expect(cleared.labels).toEqual({});
  });

  it('orders items by stored order, appending unlisted items in config order', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    expect(orderByIds(items, ['c', 'a']).map(i => i.id)).toEqual(['c', 'a', 'b', 'd']);
    // Stale ids are ignored; null/empty order keeps config order
    expect(orderByIds(items, ['gone', 'd']).map(i => i.id)).toEqual(['d', 'a', 'b', 'c']);
    expect(orderByIds(items, null).map(i => i.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(orderByIds(items, []).map(i => i.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('moves an id up/down by one slot and no-ops at the bounds', () => {
    expect(moveIdInList(['a', 'b', 'c'], 'b', 'up')).toEqual(['b', 'a', 'c']);
    expect(moveIdInList(['a', 'b', 'c'], 'b', 'down')).toEqual(['a', 'c', 'b']);
    expect(moveIdInList(['a', 'b', 'c'], 'a', 'up')).toEqual(['a', 'b', 'c']);
    expect(moveIdInList(['a', 'b', 'c'], 'c', 'down')).toEqual(['a', 'b', 'c']);
    expect(moveIdInList(['a', 'b', 'c'], 'zzz', 'up')).toEqual(['a', 'b', 'c']);
  });

  it('moves visible pinned refs while preserving slots of unresolved refs', () => {
    const a = mod('a');
    const hidden = mod('hidden');
    const b = mod('b');
    const c = mod('c');
    const pinned = [a, hidden, b, c];
    const visible = [a, b, c];

    // Moving b up swaps visually with a; the hidden ref keeps its slot.
    expect(movePinnedRefInList(pinned, visible, b, 'up').map(refKey)).toEqual(
      [b, hidden, a, c].map(refKey)
    );
    expect(movePinnedRefInList(pinned, visible, a, 'up').map(refKey)).toEqual(
      pinned.map(refKey)
    );
  });

  it('sanitises corrupt storage back to safe values', () => {
    expect(sanitizeSidebarCustomization(null).pinned.map(p => p.id)).toEqual([
      'quick-print',
      'invoices',
      'contracts',
    ]);
    expect(sanitizeSidebarCustomization('junk').labels).toEqual({});

    const clean = sanitizeSidebarCustomization({
      pinned: [
        { kind: 'module', id: 'bills' },
        { kind: 'module', id: 'bills' },
        { kind: 'nope', id: 'x' },
        { kind: 'hub', id: '' },
        'garbage',
      ],
      labels: { 'module:bills': '  Payables ', 'module:expenses': '   ', 'x': 42 },
      hubOrder: ['hub-b', 'hub-b', 7, 'hub-a'],
      globalOrder: 'not-an-array',
      moduleOrders: { 'hub-a': ['m2', 'm2', 'm1'], 'hub-b': [] },
    });
    expect(clean.pinned).toEqual([{ kind: 'module', id: 'bills' }]);
    expect(clean.labels).toEqual({ 'module:bills': 'Payables' });
    expect(clean.hubOrder).toEqual(['hub-b', 'hub-a']);
    expect(clean.globalOrder).toBeNull();
    expect(clean.moduleOrders).toEqual({ 'hub-a': ['m2', 'm1'] });
  });

  it('round-trips through localStorage', () => {
    const custom = withRenamedLabel(
      togglePinnedRef(defaultSidebarCustomization(), mod('bills')),
      mod('bills'),
      'Payables'
    );
    saveSidebarCustomization({ ...custom, hubOrder: ['hub-b', 'hub-a'] });

    const loaded = loadSidebarCustomization();
    expect(loaded.pinned.map(p => p.id)).toContain('bills');
    expect(displayLabel(loaded, mod('bills'), 'Bills')).toBe('Payables');
    expect(loaded.hubOrder).toEqual(['hub-b', 'hub-a']);
    expect(
      JSON.parse(window.localStorage.getItem(SIDEBAR_CUSTOMIZATION_STORAGE_KEY) ?? '{}')
    ).toMatchObject({ hubOrder: ['hub-b', 'hub-a'] });
  });

  it('falls back to defaults when stored JSON is corrupt', () => {
    window.localStorage.setItem(SIDEBAR_CUSTOMIZATION_STORAGE_KEY, '{not json');
    expect(loadSidebarCustomization().pinned.map(p => p.id)).toEqual([
      'quick-print',
      'invoices',
      'contracts',
    ]);
  });
});
