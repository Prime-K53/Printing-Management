import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  PenLine,
  Pin,
  PinOff,
  X,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { useNavigationBadges } from '../../hooks/useNavigationBadges';
import { preloadViewModule } from '../../routing/lazyViews';
import {
  displayLabel,
  isPinnedRef,
  moveIdInList,
  movePinnedRefInList,
  orderByIds,
  refKey,
  togglePinnedRef,
  useSidebarCustomization,
  withRenamedLabel,
  type SidebarContextTarget,
  type SidebarItemRef,
} from '../../hooks/useSidebarCustomization';
import {
  buildWorkspaceHash,
  parseWorkspaceLocation,
  type WorkspaceRouteQuery,
} from '../../routing/workspaceRoutes';
import {
  getAuthorizedGlobalItems,
  getAuthorizedHubs,
  getHubActionableBadgeCount,
  resolveHubForView,
  resolveModuleBadge,
  type BusinessHubDefinition,
  type GlobalWorkspaceItem,
  type HubModuleDefinition,
} from '../../config/navigationConfig';

type SidebarSurface = 'desktop' | 'drawer';

/**
 * A pinned entry resolved against the authorised navigation. Modules keep
 * their hub (route query, badge); hubs/globals pin as direct links.
 */
type ResolvedPinnedItem =
  | { ref: SidebarItemRef; kind: 'module'; hub: BusinessHubDefinition; module: HubModuleDefinition }
  | { ref: SidebarItemRef; kind: 'global'; item: GlobalWorkspaceItem }
  | { ref: SidebarItemRef; kind: 'hub'; hub: BusinessHubDefinition };

interface OpenContextMenu {
  x: number;
  y: number;
  target: SidebarContextTarget;
}

export const SidebarNavigator: React.FC = () => {
  const {
    currentView,
    setCurrentView,
    isSidebarCollapsed,
    isMobileDrawerOpen,
    setIsMobileDrawerOpen,
  } = useAccounting();

  const auth = useAuth();
  const permissions = auth.permissions ?? [];
  const badges = useNavigationBadges(currentView);

  const navScrollRef = useRef<HTMLElement>(null);

  // Hub accordion: expanded hub ids. The active hub auto-expands (below) so
  // the current module is visible without hunting through the tree.
  const [expandedHubIds, setExpandedHubIds] = useState<ReadonlySet<string>>(new Set());
  // Collapsed-rail flyout: hub being previewed + its fixed-panel top offset.
  const [flyout, setFlyout] = useState<{ hubId: string; top: number } | null>(null);
  const flyoutCloseTimer = useRef<number | null>(null);

  // Right-click customisation: pinned items, renamed labels, section order.
  // Loaded from / persisted to localStorage by the hook (see
  // useSidebarCustomization) so pins, names and positions survive reloads.
  const { customization, setCustomization } = useSidebarCustomization();
  const [contextMenu, setContextMenu] = useState<OpenContextMenu | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const contextMenuTriggerRef = useRef<HTMLElement | null>(null);
  const [renameTarget, setRenameTarget] = useState<SidebarContextTarget | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);

  const currentRouteQuery = useMemo(() => {
    if (typeof window === 'undefined') return undefined;
    const parsed = parseWorkspaceLocation(window.location);
    if (parsed && parsed.view === currentView) return parsed.query;
    return undefined;
  }, [currentView]);

  const activeHubMatch = useMemo(
    () => resolveHubForView(currentView, currentRouteQuery),
    [currentView, currentRouteQuery]
  );

  useEffect(() => {
    if (!activeHubMatch) return;
    setExpandedHubIds(prev => {
      if (prev.has(activeHubMatch.hub.id)) return prev;
      const next = new Set(prev);
      next.add(activeHubMatch.hub.id);
      return next;
    });
  }, [activeHubMatch]);

  // Keep active item visible inside scrollable nav
  useEffect(() => {
    const root = navScrollRef.current;
    if (!root) return;
    const activeTargetId =
      activeHubMatch?.module?.id ?? (activeHubMatch ? activeHubMatch.hub.id : currentView);
    try {
      const el = root.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(activeTargetId)}"]`);
      el?.scrollIntoView({ block: 'nearest' });
    } catch {
      // jsdom / older engines
    }
  }, [activeHubMatch, currentView, isSidebarCollapsed]);

  // Accessible mobile drawer focus trap & background scroll lock
  const drawerRef = useRef<HTMLElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isMobileDrawerOpen) return;

    const opener = document.querySelector<HTMLElement>('[data-header-nav-toggle]');
    restoreFocusRef.current =
      opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => drawerCloseRef.current?.focus(), 30);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsMobileDrawerOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const root = drawerRef.current;
      if (!root) return;

      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter(element => element.getClientRects().length > 0);

      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousBodyOverflow;
      const restoreTarget = restoreFocusRef.current;
      if (restoreTarget && document.body.contains(restoreTarget)) {
        window.setTimeout(() => restoreTarget.focus(), 0);
      }
    };
  }, [isMobileDrawerOpen, setIsMobileDrawerOpen]);

  const authorizedGlobals = useMemo(
    () => orderByIds(getAuthorizedGlobalItems(permissions), customization.globalOrder),
    [permissions, customization.globalOrder]
  );

  const authorizedHubs = useMemo(
    () => orderByIds(getAuthorizedHubs(permissions), customization.hubOrder),
    [permissions, customization.hubOrder]
  );

  const orderedModules = (hub: BusinessHubDefinition): HubModuleDefinition[] =>
    orderByIds(hub.modules, customization.moduleOrders[hub.id]);

  // Pinned section entries, in pin order. Unpermitted/unresolvable pins are
  // skipped for display but retained in storage (they reappear if access returns).
  const pinnedItems = useMemo<ResolvedPinnedItem[]>(() => {
    const resolved: ResolvedPinnedItem[] = [];
    for (const ref of customization.pinned) {
      if (ref.kind === 'module') {
        const preferred = ref.hubId
          ? authorizedHubs.find(h => h.id === ref.hubId)
          : undefined;
        const hub =
          preferred?.modules.some(m => m.id === ref.id)
            ? preferred
            : authorizedHubs.find(h => h.modules.some(m => m.id === ref.id));
        const module = hub?.modules.find(m => m.id === ref.id);
        if (hub && module) resolved.push({ ref, kind: 'module', hub, module });
      } else if (ref.kind === 'global') {
        const item = authorizedGlobals.find(g => g.id === ref.id);
        if (item) resolved.push({ ref, kind: 'global', item });
      } else {
        const hub = authorizedHubs.find(h => h.id === ref.id);
        if (hub) resolved.push({ ref, kind: 'hub', hub });
      }
    }
    return resolved;
  }, [customization.pinned, authorizedHubs, authorizedGlobals]);

  const hubDisplayLabel = (hub: BusinessHubDefinition): string =>
    displayLabel(customization, { kind: 'hub', id: hub.id }, hub.title);
  const globalDisplayLabel = (item: GlobalWorkspaceItem): string =>
    displayLabel(customization, { kind: 'global', id: item.id }, item.label);
  const moduleDisplayLabel = (hub: BusinessHubDefinition, module: HubModuleDefinition): string =>
    displayLabel(
      customization,
      { kind: 'module', id: module.id, hubId: hub.id },
      module.label
    );

  const handleNavigate = (viewId: string, queryParams?: WorkspaceRouteQuery) => {
    setFlyout(null);
    setContextMenu(null);
    setCurrentView(viewId, queryParams);
    setIsMobileDrawerOpen(false);
  };

  const toggleHub = (hubId: string) => {
    setExpandedHubIds(prev => {
      const next = new Set(prev);
      if (next.has(hubId)) next.delete(hubId);
      else next.add(hubId);
      return next;
    });
  };

  /* ---- Right-click context menu (pin / unpin / rename / move) ----------- */

  const makeHubTarget = (
    hub: BusinessHubDefinition,
    scope: SidebarContextTarget['scope']
  ): SidebarContextTarget => ({
    ref: { kind: 'hub', id: hub.id },
    scope,
    label: hubDisplayLabel(hub),
  });

  const makeGlobalTarget = (
    item: GlobalWorkspaceItem,
    scope: SidebarContextTarget['scope']
  ): SidebarContextTarget => ({
    ref: { kind: 'global', id: item.id },
    scope,
    label: globalDisplayLabel(item),
  });

  const makeModuleTarget = (
    hub: BusinessHubDefinition,
    module: HubModuleDefinition,
    scope: SidebarContextTarget['scope']
  ): SidebarContextTarget => ({
    ref: { kind: 'module', id: module.id, hubId: hub.id },
    scope,
    label: moduleDisplayLabel(hub, module),
  });

  const openContextMenu = (
    event: React.MouseEvent<HTMLElement>,
    target: SidebarContextTarget
  ) => {
    event.preventDefault();
    event.stopPropagation();
    contextMenuTriggerRef.current = event.currentTarget;
    setFlyout(null);
    if (typeof window === 'undefined') {
      setContextMenu({ x: event.clientX, y: event.clientY, target });
      return;
    }
    const MENU_WIDTH = 212;
    const MENU_HEIGHT = 198;
    const maxX = Math.max(8, window.innerWidth - MENU_WIDTH - 8);
    const maxY = Math.max(8, window.innerHeight - MENU_HEIGHT - 8);
    setContextMenu({
      x: Math.min(Math.max(8, event.clientX), maxX),
      y: Math.min(Math.max(8, event.clientY), maxY),
      target,
    });
  };

  const closeContextMenu = (restoreFocus = false) => {
    setContextMenu(null);
    if (restoreFocus) contextMenuTriggerRef.current?.focus();
  };

  // Dismiss on outside click, Escape, another right-click (capture phase so
  // a fresh right-click on another item can reopen), scroll, resize, or blur.
  useEffect(() => {
    if (!contextMenu) return;
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return;
      if (contextMenuRef.current?.contains(event.target as Node)) return;
      setContextMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeContextMenu(true);
    };
    const onContextMenuCapture = () => setContextMenu(null);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('contextmenu', onContextMenuCapture, true);
    window.addEventListener('scroll', onContextMenuCapture, true);
    window.addEventListener('resize', onContextMenuCapture);
    window.addEventListener('blur', onContextMenuCapture);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('contextmenu', onContextMenuCapture, true);
      window.removeEventListener('scroll', onContextMenuCapture, true);
      window.removeEventListener('resize', onContextMenuCapture);
      window.removeEventListener('blur', onContextMenuCapture);
    };
  }, [contextMenu]);

  // Move focus into the menu so keyboard users land on the first action.
  useEffect(() => {
    if (!contextMenu) return;
    contextMenuRef.current
      ?.querySelector<HTMLButtonElement>('button:not([disabled])')
      ?.focus();
  }, [contextMenu]);

  useEffect(() => {
    if (!renameTarget) return;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [renameTarget]);

  /** Ref-keys of the items in the target's move scope, in display order. */
  const scopeRefKeys = (target: SidebarContextTarget): string[] => {
    switch (target.scope.type) {
      case 'hubs':
        return authorizedHubs.map(h => refKey({ kind: 'hub', id: h.id }));
      case 'globals':
        return authorizedGlobals.map(g => refKey({ kind: 'global', id: g.id }));
      case 'modules': {
        const { hubId } = target.scope;
        const hub = authorizedHubs.find(h => h.id === hubId);
        return hub
          ? orderedModules(hub).map(m => refKey({ kind: 'module', id: m.id, hubId: hub.id }))
          : [];
      }
      case 'pinned':
        return pinnedItems.map(p => refKey(p.ref));
    }
  };

  const moveContextItem = (direction: 'up' | 'down') => {
    if (!contextMenu) return;
    const { target } = contextMenu;
    const { ref, scope } = target;
    setCustomization(prev => {
      switch (scope.type) {
        case 'hubs': {
          const ids = orderByIds(getAuthorizedHubs(permissions), prev.hubOrder).map(h => h.id);
          return { ...prev, hubOrder: moveIdInList(ids, ref.id, direction) };
        }
        case 'globals': {
          const ids = orderByIds(getAuthorizedGlobalItems(permissions), prev.globalOrder).map(
            g => g.id
          );
          return { ...prev, globalOrder: moveIdInList(ids, ref.id, direction) };
        }
        case 'modules': {
          const hub = authorizedHubs.find(h => h.id === scope.hubId);
          if (!hub) return prev;
          const ids = orderByIds(hub.modules, prev.moduleOrders[hub.id]).map(m => m.id);
          return {
            ...prev,
            moduleOrders: {
              ...prev.moduleOrders,
              [hub.id]: moveIdInList(ids, ref.id, direction),
            },
          };
        }
        case 'pinned': {
          return {
            ...prev,
            pinned: movePinnedRefInList(
              prev.pinned,
              pinnedItems.map(p => p.ref),
              ref,
              direction
            ),
          };
        }
      }
    });
    closeContextMenu(true);
  };

  const togglePinFromMenu = () => {
    if (!contextMenu) return;
    setCustomization(prev => togglePinnedRef(prev, contextMenu.target.ref));
    closeContextMenu(true);
  };

  const startRenameFromMenu = () => {
    if (!contextMenu) return;
    setRenameTarget(contextMenu.target);
    setRenameValue(contextMenu.target.label);
    setContextMenu(null);
  };

  const saveRename = () => {
    if (!renameTarget) return;
    setCustomization(prev => withRenamedLabel(prev, renameTarget.ref, renameValue));
    setRenameTarget(null);
    contextMenuTriggerRef.current?.focus();
  };

  const cancelRename = () => {
    setRenameTarget(null);
    contextMenuTriggerRef.current?.focus();
  };

  const isModuleActive = (module: HubModuleDefinition) => {
    const viewMatches =
      currentView === module.routeViewId || (module.routeAliases?.includes(currentView) ?? false);
    if (!viewMatches) return false;
    if (!module.queryParams) return true;
    return Object.entries(module.queryParams).every(
      ([key, value]) => currentRouteQuery?.[key as keyof WorkspaceRouteQuery] === value
    );
  };

  const openFlyout = (hub: BusinessHubDefinition, el: HTMLElement) => {
    if (flyoutCloseTimer.current) window.clearTimeout(flyoutCloseTimer.current);
    const rect = el.getBoundingClientRect();
    const top = Math.max(8, Math.min(rect.top, window.innerHeight - 360));
    setFlyout({ hubId: hub.id, top });
  };

  const scheduleFlyoutClose = () => {
    if (flyoutCloseTimer.current) window.clearTimeout(flyoutCloseTimer.current);
    flyoutCloseTimer.current = window.setTimeout(() => setFlyout(null), 180);
  };

  const cancelFlyoutClose = () => {
    if (flyoutCloseTimer.current) window.clearTimeout(flyoutCloseTimer.current);
  };

  const badgeClassName = (tone: string, isActive: boolean) =>
    isActive
      ? 'nav-count-active'
      : tone === 'warning'
        ? 'nav-count-warning'
        : tone === 'success'
          ? 'nav-count-success'
          : tone === 'danger'
            ? 'nav-count-danger'
            : '';

  // Module row used by the pinned section, hub accordions and the flyout.
  const renderModuleItem = (
    hub: BusinessHubDefinition,
    module: HubModuleDefinition,
    variant: 'pinned' | 'sub' | 'flyout'
  ) => {
    const Icon = module.icon;
    const isActive = isModuleActive(module);
    const badge = resolveModuleBadge(module, badges);
    const label = moduleDisplayLabel(hub, module);
    const ariaLabel = badge ? `${label}: ${badge.count} ${badge.ariaSuffix}` : label;
    const className =
      variant === 'flyout'
        ? `sidebar-flyout-item${isActive ? ' is-active' : ''}`
        : `nav-item ${variant === 'sub' ? 'nav-subitem' : ''}${isActive ? ' nav-item-active' : ''}`.trim();

    return (
      <a
        key={`${variant}-${hub.id}-${module.id}`}
        href={buildWorkspaceHash(module.routeViewId, null, module.queryParams)}
        data-nav-id={module.id}
        data-hub-id={hub.id}
        onMouseEnter={() => preloadViewModule(module.routeViewId)}
        onFocus={() => preloadViewModule(module.routeViewId)}
        onClick={event => {
          event.preventDefault();
          handleNavigate(module.routeViewId, module.queryParams);
        }}
        onContextMenu={event =>
          openContextMenu(
            event,
            makeModuleTarget(
              hub,
              module,
              variant === 'pinned' ? { type: 'pinned' } : { type: 'modules', hubId: hub.id }
            )
          )
        }
        aria-current={isActive ? 'page' : undefined}
        aria-label={ariaLabel}
        title={variant === 'flyout' ? undefined : ariaLabel}
        className={className}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Icon className="nav-icon" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </span>
        {badge && (
          <span
            className={`${variant === 'flyout' ? 'nav-count' : 'nav-count'} ${badgeClassName(badge.tone, isActive)}`.trim()}
            aria-hidden="true"
          >
            {badge.count > 99 ? '99+' : badge.count}
          </span>
        )}
      </a>
    );
  };

  // Global-workspace row, reused by the Global Workspace section and (when
  // pinned) the Pinned section; the move scope differs between the two.
  const renderGlobalItem = (
    item: GlobalWorkspaceItem,
    collapsed: boolean,
    scope: SidebarContextTarget['scope']
  ) => {
    const Icon = item.icon;
    const isActive = currentView === item.routeViewId;
    const label = globalDisplayLabel(item);
    return (
      <a
        key={`${scope.type}-${item.id}`}
        href={buildWorkspaceHash(item.routeViewId)}
        data-nav-id={item.id}
        onMouseEnter={() => preloadViewModule(item.routeViewId)}
        onFocus={() => preloadViewModule(item.routeViewId)}
        onClick={event => {
          event.preventDefault();
          handleNavigate(item.routeViewId);
        }}
        onContextMenu={event => openContextMenu(event, makeGlobalTarget(item, scope))}
        title={collapsed ? label : undefined}
        data-tooltip={collapsed ? label : undefined}
        aria-current={isActive ? 'page' : undefined}
        aria-label={label}
        className={`nav-item ${collapsed ? 'nav-item-collapsed has-tooltip' : ''} ${
          isActive ? 'nav-item-active' : ''
        }`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Icon className="nav-icon" aria-hidden="true" />
          {!collapsed && <span className="truncate">{label}</span>}
        </span>
      </a>
    );
  };

  const sidebarContent = (collapsed: boolean, surface: SidebarSurface) => (
    <div className="flex h-full min-h-0 flex-col">
      {/* Primary Scrollable Navigation */}
      <nav
        ref={surface === 'desktop' ? navScrollRef : undefined}
        className="sidebar-nav-scroll flex-1 space-y-1 overflow-y-auto px-2 py-2.5"
        aria-label="Primary navigation"
      >
        {/* Pinned items (one click, no hub landing). Defaults are pinned by
            useSidebarCustomization; right-click Pin/Unpin edits this list. */}
        {pinnedItems.length > 0 && (
          <div className="nav-group" role="group" aria-label="Pinned">
            {!collapsed && <div className="sidebar-section-label">Pinned</div>}
            {pinnedItems.map(pinned => {
              if (pinned.kind === 'module') {
                const { hub, module } = pinned;
                if (!collapsed) return renderModuleItem(hub, module, 'pinned');
                const Icon = module.icon;
                const isActive = isModuleActive(module);
                const label = moduleDisplayLabel(hub, module);
                return (
                  <a
                    key={`pinned-collapsed-${module.id}`}
                    href={buildWorkspaceHash(module.routeViewId, null, module.queryParams)}
                    data-nav-id={module.id}
                    onMouseEnter={() => preloadViewModule(module.routeViewId)}
                    onFocus={() => preloadViewModule(module.routeViewId)}
                    onClick={event => {
                      event.preventDefault();
                      handleNavigate(module.routeViewId, module.queryParams);
                    }}
                    onContextMenu={event =>
                      openContextMenu(
                        event,
                        makeModuleTarget(hub, module, { type: 'pinned' })
                      )
                    }
                    title={label}
                    data-tooltip={label}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={label}
                    className={`nav-item nav-item-collapsed has-tooltip${isActive ? ' nav-item-active' : ''}`}
                  >
                    <Icon className="nav-icon" aria-hidden="true" />
                  </a>
                );
              }

              if (pinned.kind === 'global') {
                return renderGlobalItem(pinned.item, collapsed, { type: 'pinned' });
              }

              // Pinned hub: direct link to the hub landing page
              const hub = pinned.hub;
              const HubIcon = hub.icon;
              const label = hubDisplayLabel(hub);
              const isHubLanding = currentView === hub.id;
              const hubBadge = getHubActionableBadgeCount(hub.id, permissions, badges);
              const hasBadge = hubBadge.count > 0;
              const hubAriaLabel = hasBadge
                ? `${label}: ${hubBadge.count} items needing attention`
                : label;
              if (collapsed) {
                return (
                  <a
                    key={`pinned-collapsed-${hub.id}`}
                    href={buildWorkspaceHash(hub.id)}
                    data-nav-id={hub.id}
                    onClick={event => {
                      event.preventDefault();
                      handleNavigate(hub.id);
                    }}
                    onContextMenu={event =>
                      openContextMenu(event, makeHubTarget(hub, { type: 'pinned' }))
                    }
                    title={label}
                    data-tooltip={label}
                    aria-current={isHubLanding ? 'page' : undefined}
                    aria-label={hubAriaLabel}
                    className={`nav-item nav-item-collapsed has-tooltip${isHubLanding ? ' nav-item-active' : ''}`}
                  >
                    <span className="relative shrink-0">
                      <HubIcon className="nav-icon" aria-hidden="true" />
                      {hasBadge && (
                        <span
                          className={`nav-count-dot ${hubBadge.tone === 'warning' ? 'is-warning' : ''}`}
                          aria-hidden="true"
                        />
                      )}
                    </span>
                  </a>
                );
              }
              return (
                <a
                  key={`pinned-${hub.id}`}
                  href={buildWorkspaceHash(hub.id)}
                  data-nav-id={hub.id}
                  onClick={event => {
                    event.preventDefault();
                    handleNavigate(hub.id);
                  }}
                  onContextMenu={event =>
                    openContextMenu(event, makeHubTarget(hub, { type: 'pinned' }))
                  }
                  aria-current={isHubLanding ? 'page' : undefined}
                  aria-label={hubAriaLabel}
                  title={hubAriaLabel}
                  className={`nav-item${isHubLanding ? ' nav-item-active' : ''}`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <HubIcon className="nav-icon" aria-hidden="true" />
                    <span className="truncate">{label}</span>
                  </span>
                  {hasBadge && (
                    <span
                      className={`nav-count ${badgeClassName(hubBadge.tone, isHubLanding)}`.trim()}
                      aria-hidden="true"
                    >
                      {hubBadge.count > 99 ? '99+' : hubBadge.count}
                    </span>
                  )}
                </a>
              );
            })}
          </div>
        )}

        {/* Global Workspace */}
        {authorizedGlobals.length > 0 && (
          <div className="nav-group" role="group" aria-label="Global Workspace">
            {!collapsed && <div className="sidebar-section-label">Global Workspace</div>}
            {authorizedGlobals.map(item => renderGlobalItem(item, collapsed, { type: 'globals' }))}
          </div>
        )}

        {/* Business Hubs: accordion when expanded, flyout rail when collapsed */}
        {authorizedHubs.length > 0 && (
          <div className="nav-group" role="group" aria-label="Business Hubs">
            {!collapsed && <div className="sidebar-section-label">Business Hubs</div>}
            {authorizedHubs.map(hub => {
              const HubIcon = hub.icon;
              const isHubLanding = currentView === hub.id;
              const isChildActive = !isHubLanding && activeHubMatch?.hub.id === hub.id;
              const isActive = isHubLanding || isChildActive;
              const hubBadge = getHubActionableBadgeCount(hub.id, permissions, badges);
              const hasBadge = hubBadge.count > 0;
              const badgeDisplay = hubBadge.count > 99 ? '99+' : String(hubBadge.count);
              const displayTitle = hubDisplayLabel(hub);
              const hubAriaLabel = hasBadge
                ? `${displayTitle}: ${hubBadge.count} items needing attention`
                : displayTitle;

              if (collapsed) {
                return (
                  <a
                    key={hub.id}
                    href={buildWorkspaceHash(hub.id)}
                    data-nav-id={hub.id}
                    data-hub-active={isActive ? 'true' : undefined}
                    onClick={event => {
                      event.preventDefault();
                      handleNavigate(hub.id);
                    }}
                    onMouseEnter={event => openFlyout(hub, event.currentTarget)}
                    onMouseLeave={scheduleFlyoutClose}
                    onFocus={event => openFlyout(hub, event.currentTarget)}
                    onBlur={scheduleFlyoutClose}
                    onContextMenu={event =>
                      openContextMenu(event, makeHubTarget(hub, { type: 'hubs' }))
                    }
                    aria-current={isHubLanding ? 'page' : undefined}
                    aria-label={hubAriaLabel}
                    className={`nav-item nav-item-collapsed${isActive ? ' nav-item-active' : ''}`}
                  >
                    <span className="relative shrink-0">
                      <HubIcon className="nav-icon" aria-hidden="true" />
                      {hasBadge && (
                        <span
                          className={`nav-count-dot ${
                            hubBadge.tone === 'warning' ? 'is-warning' : ''
                          }`}
                          aria-hidden="true"
                        />
                      )}
                    </span>
                  </a>
                );
              }

              const expanded = expandedHubIds.has(hub.id);
              return (
                <div
                  key={hub.id}
                  onContextMenu={event =>
                    openContextMenu(event, makeHubTarget(hub, { type: 'hubs' }))
                  }
                >
                  <div className="nav-hub-row">
                    {/* Item name opens the hub landing page */}
                    <a
                      href={buildWorkspaceHash(hub.id)}
                      data-nav-id={hub.id}
                      data-hub-active={isActive ? 'true' : undefined}
                      onClick={event => {
                        event.preventDefault();
                        handleNavigate(hub.id);
                      }}
                      aria-current={isHubLanding ? 'page' : undefined}
                      aria-label={hubAriaLabel}
                      title={hubAriaLabel}
                      className={`nav-item${isActive ? ' nav-item-active' : ''}`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <HubIcon className="nav-icon" aria-hidden="true" />
                        <span className="truncate">{displayTitle}</span>
                      </span>
                      {hasBadge && (
                        <span
                          className={`nav-count ${badgeClassName(hubBadge.tone, isActive)}`.trim()}
                          aria-hidden="true"
                        >
                          {badgeDisplay}
                        </span>
                      )}
                    </a>
                    {/* Chevron icon only toggles the module dropdown */}
                    <button
                      type="button"
                      onClick={() => toggleHub(hub.id)}
                      aria-expanded={expanded}
                      aria-controls={`sidebar-hub-modules-${surface}-${hub.id}`}
                      aria-label={`${expanded ? 'Collapse' : 'Expand'} ${displayTitle} modules`}
                      title={`${expanded ? 'Collapse' : 'Expand'} ${displayTitle} modules`}
                      className="nav-hub-toggle"
                    >
                      <ChevronDown
                        className={`nav-hub-chevron${expanded ? ' is-expanded' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                  {expanded && (
                    <div
                      id={`sidebar-hub-modules-${surface}-${hub.id}`}
                      role="group"
                      aria-label={`${displayTitle} modules`}
                      className="nav-hub-modules"
                    >
                      {orderedModules(hub).map(module => renderModuleItem(hub, module, 'sub'))}
                      <a
                        href={buildWorkspaceHash(hub.id)}
                        onClick={event => {
                          event.preventDefault();
                          handleNavigate(hub.id);
                        }}
                        className="nav-hub-all"
                      >
                        <span>Open {displayTitle} hub</span>
                        <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </nav>

      {/* Collapsed-rail flyout (fixed so the scrollable nav cannot clip it) */}
      {collapsed && flyout && surface === 'desktop' && (() => {
        const hub = authorizedHubs.find(h => h.id === flyout.hubId);
        if (!hub) return null;
        const flyoutTitle = hubDisplayLabel(hub);
        return (
          <div
            role="menu"
            aria-label={flyoutTitle}
            className="sidebar-flyout"
            style={{ top: flyout.top }}
            onMouseEnter={cancelFlyoutClose}
            onMouseLeave={() => setFlyout(null)}
            onFocus={cancelFlyoutClose}
            onKeyDown={event => {
              if (event.key === 'Escape') setFlyout(null);
            }}
          >
            <div className="sidebar-flyout-title">{flyoutTitle}</div>
            {orderedModules(hub).map(module => renderModuleItem(hub, module, 'flyout'))}
            <a
              href={buildWorkspaceHash(hub.id)}
              onClick={event => {
                event.preventDefault();
                handleNavigate(hub.id);
              }}
              className="sidebar-flyout-item sidebar-flyout-open"
            >
              <span className="truncate">Open hub page</span>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </a>
          </div>
        );
      })()}

      {/* Footer: copyright attribution */}
      {collapsed ? (
        <div
          className="sidebar-org-footer is-collapsed"
          title="© 2026 Printing System"
          aria-label="© 2026 Printing System"
        >
          <span className="text-[10px] font-medium tracking-tight text-white/60 whitespace-nowrap">
            © 2026
          </span>
        </div>
      ) : (
        <div className="sidebar-org-footer">
          <p className="px-2 py-1 text-center text-[11px] font-medium text-white/60">
            © 2026 Printing System
          </p>
        </div>
      )}
    </div>
  );

  const handleContextMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
    );
    if (buttons.length === 0) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex: number;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = buttons.length - 1;
    else if (event.key === 'ArrowDown')
      nextIndex = current < 0 ? 0 : (current + 1) % buttons.length;
    else nextIndex = current <= 0 ? buttons.length - 1 : current - 1;
    buttons[nextIndex]?.focus();
  };

  const renderContextMenu = () => {
    if (!contextMenu) return null;
    const { target } = contextMenu;
    const pinned = isPinnedRef(customization, target.ref);
    const scopeKeys = scopeRefKeys(target);
    const scopeIndex = scopeKeys.indexOf(refKey(target.ref));
    const canMoveUp = scopeIndex > 0;
    const canMoveDown = scopeIndex >= 0 && scopeIndex < scopeKeys.length - 1;

    return (
      <div
        ref={contextMenuRef}
        className="sidebar-context-menu"
        style={{ left: contextMenu.x, top: contextMenu.y }}
        role="menu"
        aria-label={`${target.label} actions`}
        onContextMenu={event => event.preventDefault()}
        onKeyDown={handleContextMenuKeyDown}
      >
        <div className="sidebar-context-menu-title">{target.label}</div>
        <button
          type="button"
          role="menuitem"
          className="sidebar-context-menu-item"
          onClick={togglePinFromMenu}
        >
          {pinned ? (
            <PinOff className="sidebar-context-menu-icon" aria-hidden="true" />
          ) : (
            <Pin className="sidebar-context-menu-icon" aria-hidden="true" />
          )}
          {pinned ? 'Unpin' : 'Pin'}
        </button>
        <button
          type="button"
          role="menuitem"
          className="sidebar-context-menu-item"
          onClick={startRenameFromMenu}
        >
          <PenLine className="sidebar-context-menu-icon" aria-hidden="true" />
          Rename
        </button>
        <button
          type="button"
          role="menuitem"
          className="sidebar-context-menu-item"
          disabled={!canMoveUp}
          onClick={() => moveContextItem('up')}
        >
          <ArrowUp className="sidebar-context-menu-icon" aria-hidden="true" />
          Move up
        </button>
        <button
          type="button"
          role="menuitem"
          className="sidebar-context-menu-item"
          disabled={!canMoveDown}
          onClick={() => moveContextItem('down')}
        >
          <ArrowDown className="sidebar-context-menu-icon" aria-hidden="true" />
          Move down
        </button>
      </div>
    );
  };

  const renderRenameDialog = () => {
    if (!renameTarget) return null;
    return (
      <div
        className="sidebar-rename-overlay"
        onMouseDown={event => {
          if (event.target === event.currentTarget) cancelRename();
        }}
      >
        <form
          className="sidebar-rename-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sidebar-rename-title"
          onSubmit={event => {
            event.preventDefault();
            saveRename();
          }}
        >
          <div id="sidebar-rename-title" className="sidebar-rename-title">
            Rename item
          </div>
          <label className="sidebar-rename-label" htmlFor="sidebar-rename-input">
            Name for &ldquo;{renameTarget.label}&rdquo;
          </label>
          <input
            id="sidebar-rename-input"
            ref={renameInputRef}
            className="sidebar-rename-input"
            type="text"
            value={renameValue}
            maxLength={60}
            onChange={event => setRenameValue(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault();
                cancelRename();
              }
            }}
          />
          <p className="sidebar-rename-hint">
            Leave empty to restore the original name.
          </p>
          <div className="sidebar-rename-actions">
            <button
              type="button"
              className="sidebar-rename-btn"
              onClick={cancelRename}
            >
              Cancel
            </button>
            <button type="submit" className="sidebar-rename-btn is-primary">
              Save
            </button>
          </div>
        </form>
      </div>
    );
  };

  return (
    <>
      {/* Desktop Persistent Compact Hub Sidebar */}
      <aside
        id="app-navigation-sidebar"
        aria-label="Main navigation"
        className={`app-sidebar no-print hidden shrink-0 flex-col transition-[width] duration-200 ease-out select-none min-[1200px]:flex ${
          isSidebarCollapsed ? 'w-[68px]' : 'w-[248px]'
        }`}
      >
        {sidebarContent(isSidebarCollapsed, 'desktop')}
      </aside>

      {/* Tablet Slide-Over Drawer (600px-1199px, plus fallback) */}
      {isMobileDrawerOpen && (
        <div className="no-print fixed inset-0 z-50 flex min-[1200px]:hidden">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-sm min-[600px]:bg-transparent min-[600px]:backdrop-blur-none"
            aria-hidden="true"
            onClick={() => setIsMobileDrawerOpen(false)}
          />
          <aside
            ref={drawerRef}
            id="app-navigation-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            className="app-sidebar animate-pop-enter relative z-10 flex h-full w-[248px] max-w-[82vw] flex-col overflow-hidden shadow-pop"
          >
            <div className="sidebar-drawer-head">
              <span className="sidebar-drawer-title">Navigation</span>
              <button
                ref={drawerCloseRef}
                type="button"
                onClick={() => setIsMobileDrawerOpen(false)}
                className="sidebar-drawer-close"
                aria-label="Close navigation menu"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1 flex flex-col overflow-hidden">
              {sidebarContent(false, 'drawer')}
            </div>
          </aside>
        </div>
      )}

      {/* Right-click popup + rename dialog (single instance, above drawer) */}
      {renderContextMenu()}
      {renderRenameDialog()}
    </>
  );
};
