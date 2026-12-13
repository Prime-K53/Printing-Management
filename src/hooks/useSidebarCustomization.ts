import { useEffect, useState } from 'react';

/**
 * User-customisable sidebar state: which items are pinned, custom labels
 * from the rename action, and per-section ordering from move up/down.
 * Persisted to localStorage so the layout survives reloads. Pure helpers
 * live here too so they can be unit-tested without rendering the sidebar.
 */

export type SidebarItemKind = 'hub' | 'global' | 'module';

export interface SidebarItemRef {
  kind: SidebarItemKind;
  id: string;
  /** Owning hub for module refs — resolution hint when an id is reused. */
  hubId?: string;
}

export type SidebarMoveScope =
  | { type: 'hubs' }
  | { type: 'globals' }
  | { type: 'pinned' }
  | { type: 'modules'; hubId: string };

export interface SidebarContextTarget {
  ref: SidebarItemRef;
  scope: SidebarMoveScope;
  /** Label shown when the menu was opened (rename pre-fill, menu header). */
  label: string;
}

export interface SidebarCustomization {
  pinned: SidebarItemRef[];
  /** Custom labels keyed by {@link refKey}; absence means the default label. */
  labels: Record<string, string>;
  hubOrder: string[] | null;
  globalOrder: string[] | null;
  /** hubId -> module ids in display order. */
  moduleOrders: Record<string, string[]>;
}

export const SIDEBAR_CUSTOMIZATION_STORAGE_KEY = 'prime:sidebar-customization:v1';

/** Daily-work modules pinned by default, before any user pin/unpin. */
export const DEFAULT_PINNED_REFS: SidebarItemRef[] = [
  { kind: 'module', id: 'quick-print', hubId: 'hub-production-printing' },
  { kind: 'module', id: 'invoices', hubId: 'hub-customers-sales' },
  { kind: 'module', id: 'contracts', hubId: 'hub-production-printing' },
];

const freshCopy = (refs: SidebarItemRef[]): SidebarItemRef[] =>
  refs.map(r => ({ ...r }));

export const defaultSidebarCustomization = (): SidebarCustomization => ({
  pinned: freshCopy(DEFAULT_PINNED_REFS),
  labels: {},
  hubOrder: null,
  globalOrder: null,
  moduleOrders: {},
});

export const refKey = (ref: SidebarItemRef): string => `${ref.kind}:${ref.id}`;

export const isPinnedRef = (custom: SidebarCustomization, ref: SidebarItemRef): boolean =>
  custom.pinned.some(p => refKey(p) === refKey(ref));

export const displayLabel = (
  custom: SidebarCustomization,
  ref: SidebarItemRef,
  fallback: string
): string => custom.labels[refKey(ref)] ?? fallback;

export const togglePinnedRef = (
  custom: SidebarCustomization,
  ref: SidebarItemRef
): SidebarCustomization => {
  if (isPinnedRef(custom, ref)) {
    return {
      ...custom,
      pinned: custom.pinned.filter(p => refKey(p) !== refKey(ref)),
    };
  }
  return { ...custom, pinned: [...custom.pinned, { ...ref }] };
};

/** Empty/blank label clears the custom name and restores the default. */
export const withRenamedLabel = (
  custom: SidebarCustomization,
  ref: SidebarItemRef,
  label: string
): SidebarCustomization => {
  const key = refKey(ref);
  const trimmed = label.trim();
  const labels = { ...custom.labels };
  if (trimmed) labels[key] = trimmed;
  else delete labels[key];
  return { ...custom, labels };
};

/**
 * Stable reorder: items named in `order` come first in that order; items
 * missing from it keep their relative config order at the end. Stale ids
 * in `order` (removed/unauthorised items) are ignored.
 */
export const orderByIds = <T extends { id: string }>(
  items: readonly T[],
  order: readonly string[] | null | undefined
): T[] => {
  if (!order || order.length === 0) return [...items];
  const rank = new Map(order.map((id, i) => [id, i]));
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const ra = rank.get(a.item.id) ?? Number.POSITIVE_INFINITY;
      const rb = rank.get(b.item.id) ?? Number.POSITIVE_INFINITY;
      return ra === rb ? a.index - b.index : ra - rb;
    })
    .map(({ item }) => item);
};

/** Swap `id` with its neighbour; out-of-bounds moves return an unchanged copy. */
export const moveIdInList = (
  ids: readonly string[],
  id: string,
  direction: 'up' | 'down'
): string[] => {
  const next = [...ids];
  const index = next.indexOf(id);
  if (index < 0) return next;
  const swapWith = direction === 'up' ? index - 1 : index + 1;
  if (swapWith < 0 || swapWith >= next.length) return next;
  [next[index], next[swapWith]] = [next[swapWith], next[index]];
  return next;
};

/**
 * Reorder the *visible* pinned refs inside the full pinned list, leaving
 * refs that are currently unresolvable (e.g. permissions changed) in their
 * original slots so a move never silently drops or duplicates them.
 */
export const movePinnedRefInList = (
  pinned: readonly SidebarItemRef[],
  visibleRefs: readonly SidebarItemRef[],
  ref: SidebarItemRef,
  direction: 'up' | 'down'
): SidebarItemRef[] => {
  const reorderedVisible = moveIdInList(
    visibleRefs.map(refKey),
    refKey(ref),
    direction
  );
  const byKey = new Map(visibleRefs.map(r => [refKey(r), r]));
  const queue = reorderedVisible.map(key => byKey.get(key)!).filter(Boolean);
  const visibleKeys = new Set(visibleRefs.map(refKey));
  let cursor = 0;
  return pinned.map(p => (visibleKeys.has(refKey(p)) ? queue[cursor++] : p));
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const sanitizeRef = (v: unknown): SidebarItemRef | null => {
  if (!isRecord(v)) return null;
  if (v.kind !== 'hub' && v.kind !== 'global' && v.kind !== 'module') return null;
  if (typeof v.id !== 'string' || v.id.trim() === '') return null;
  return {
    kind: v.kind,
    id: v.id,
    ...(typeof v.hubId === 'string' && v.hubId ? { hubId: v.hubId } : {}),
  };
};

const sanitizeIds = (v: unknown): string[] =>
  Array.isArray(v)
    ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.trim() !== ''))]
    : [];

/** Parse + validate a stored customization; anything malformed falls back to defaults. */
export const sanitizeSidebarCustomization = (raw: unknown): SidebarCustomization => {
  if (!isRecord(raw)) return defaultSidebarCustomization();

  const seenPinned = new Set<string>();
  const pinned: SidebarItemRef[] = [];
  for (const entry of Array.isArray(raw.pinned) ? raw.pinned : []) {
    const ref = sanitizeRef(entry);
    if (!ref || seenPinned.has(refKey(ref))) continue;
    seenPinned.add(refKey(ref));
    pinned.push(ref);
  }

  const labels: Record<string, string> = {};
  if (isRecord(raw.labels)) {
    for (const [key, value] of Object.entries(raw.labels)) {
      if (typeof value === 'string' && value.trim() !== '') labels[key] = value.trim();
    }
  }

  const moduleOrders: Record<string, string[]> = {};
  if (isRecord(raw.moduleOrders)) {
    for (const [hubId, ids] of Object.entries(raw.moduleOrders)) {
      const clean = sanitizeIds(ids);
      if (clean.length > 0) moduleOrders[hubId] = clean;
    }
  }

  const hubOrder = sanitizeIds(raw.hubOrder);
  const globalOrder = sanitizeIds(raw.globalOrder);

  return {
    pinned,
    labels,
    hubOrder: hubOrder.length > 0 ? hubOrder : null,
    globalOrder: globalOrder.length > 0 ? globalOrder : null,
    moduleOrders,
  };
};

export const loadSidebarCustomization = (): SidebarCustomization => {
  try {
    if (typeof window === 'undefined') return defaultSidebarCustomization();
    const saved = window.localStorage.getItem(SIDEBAR_CUSTOMIZATION_STORAGE_KEY);
    if (!saved) return defaultSidebarCustomization();
    return sanitizeSidebarCustomization(JSON.parse(saved));
  } catch {
    return defaultSidebarCustomization();
  }
};

export const saveSidebarCustomization = (custom: SidebarCustomization): void => {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(SIDEBAR_CUSTOMIZATION_STORAGE_KEY, JSON.stringify(custom));
  } catch {
    // Storage unavailable (private mode / quota) — customisation stays in-memory.
  }
};

/** Sidebar pin/labels/order state, loaded once and persisted on every change. */
export function useSidebarCustomization() {
  const [customization, setCustomization] = useState<SidebarCustomization>(
    loadSidebarCustomization
  );

  useEffect(() => {
    saveSidebarCustomization(customization);
  }, [customization]);

  return { customization, setCustomization };
}
