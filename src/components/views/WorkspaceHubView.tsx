import React, { useEffect, useMemo, useRef } from 'react';
import { ArrowUpRight, ChevronRight, Home, Lock } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import {
  BUSINESS_HUB_BY_ID,
  getAuthorizedModulesForHub,
  resolveModuleBadge,
  type HubModuleDefinition,
  type ResolvedModuleBadge,
} from '../../config/navigationConfig';
import { useNavigationBadges } from '../../hooks/useNavigationBadges';
import { preloadViewModule } from '../../routing/lazyViews';

export interface WorkspaceHubViewProps {
  hubId: string;
}

interface SummaryPart {
  label: string;
  tone: 'neutral' | 'warning' | 'success';
}

export const WorkspaceHubView: React.FC<WorkspaceHubViewProps> = ({ hubId }) => {
  const { setCurrentView } = useAccounting();
  const { permissions } = useAuth();
  const badges = useNavigationBadges(hubId);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const hub = BUSINESS_HUB_BY_ID.get(hubId);
  const authorizedModules = useMemo(
    () => getAuthorizedModulesForHub(hubId, permissions),
    [hubId, permissions]
  );

  // Move focus cleanly to the hub heading when switching between hubs.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [hubId]);

  const moduleBadges = useMemo(() => {
    const map = new Map<string, ResolvedModuleBadge>();
    for (const mod of authorizedModules) {
      const resolved = resolveModuleBadge(mod, badges);
      if (resolved) {
        map.set(mod.id, resolved);
      }
    }
    return map;
  }, [authorizedModules, badges]);

  // Restrained hub-level summary built strictly from real authorized counts (> 0).
  const summaryParts = useMemo<SummaryPart[]>(() => {
    const parts: SummaryPart[] = [];
    for (const mod of authorizedModules) {
      const badge = moduleBadges.get(mod.id);
      if (!badge || badge.count <= 0) continue;
      const suffixText = badge.suffix ? `${badge.count} ${badge.suffix}` : `${badge.count}`;
      parts.push({
        label: `${mod.label}: ${suffixText}`,
        tone: badge.isWarning ? 'warning' : badge.tone === 'success' ? 'success' : 'neutral',
      });
    }
    return parts;
  }, [authorizedModules, moduleBadges]);

  if (!hub) {
    return null;
  }

  // PrimeERP GenericHub accent: tints the serif "Command" title word per hub.
  const pageStyle = { '--hub-accent': hub.accentColor ?? '#2eb12e' } as React.CSSProperties;

  if (authorizedModules.length === 0) {
    return (
      <div className="hub-page" style={pageStyle}>
        <header className="hub-header">
          <nav aria-label="Breadcrumb" className="hub-breadcrumb">
            <button
              type="button"
              onClick={() => setCurrentView('dashboard')}
              className="hub-breadcrumb-link"
            >
              <Home className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Home</span>
            </button>
            <ChevronRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <span aria-current="page" className="hub-breadcrumb-current">
              {hub.title}
            </span>
          </nav>

          <div className="hub-title-block">
            <div className="hub-accent-stripe" aria-hidden="true" />
            <h1 ref={headingRef} tabIndex={-1} className="hub-title focus:outline-none">
              {hub.title} <span className="hub-title-command">Command</span>
            </h1>
            <p className="hub-description">{hub.description}</p>
          </div>
        </header>

        <div className="hub-restricted" role="status">
          <span className="hub-restricted-icon" aria-hidden="true">
            <Lock className="h-5 w-5" />
          </span>
          <h2 className="hub-restricted-title">Access restricted for {hub.title}</h2>
          <p className="hub-restricted-copy">
            Your current role does not have permission to open any modules in this hub. Contact an
            administrator if you need access.
          </p>
          <button
            type="button"
            onClick={() => setCurrentView('dashboard')}
            className="btn btn-primary mt-4"
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  const openModule = (mod: HubModuleDefinition, overrideQuery?: HubModuleDefinition['queryParams']) => {
    setCurrentView(mod.routeViewId, overrideQuery ?? mod.queryParams);
  };

  return (
    <div className="hub-page" data-hub-id={hub.id} style={pageStyle}>
      <header className="hub-header">
        <nav aria-label="Breadcrumb" className="hub-breadcrumb">
          <button
            type="button"
            onClick={() => setCurrentView('dashboard')}
            className="hub-breadcrumb-link"
          >
            <Home className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Home</span>
          </button>
          <ChevronRight className="h-3.5 w-3.5 opacity-55" aria-hidden="true" />
          <span aria-current="page" className="hub-breadcrumb-current">
            {hub.title}
          </span>
        </nav>

        <div className="hub-title-block">
          <div className="hub-accent-stripe" aria-hidden="true" />
          <h1 ref={headingRef} tabIndex={-1} className="hub-title focus:outline-none">
            {hub.title} <span className="hub-title-command">Command</span>
          </h1>
          <p className="hub-description">{hub.description}</p>

          {summaryParts.length > 0 && (
            <div className="hub-summary" aria-label="Hub activity summary">
              {summaryParts.map((part, idx) => (
                <React.Fragment key={part.label}>
                  {idx > 0 && <span className="hub-summary-sep" aria-hidden="true">·</span>}
                  <span
                    className={`hub-summary-item ${
                      part.tone === 'warning'
                        ? 'is-warning'
                        : part.tone === 'success'
                          ? 'is-success'
                          : ''
                    }`.trim()}
                  >
                    {part.label}
                  </span>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
      </header>

      <section className="hub-launcher-stage" aria-label={`${hub.title} modules`}>
        <div className="hub-tile-grid">
          {authorizedModules.map((mod, index) => {
            const ModIcon = mod.icon;
            const badge = moduleBadges.get(mod.id);
            const badgeLabel = badge
              ? badge.suffix
                ? `${badge.count} ${badge.suffix}`
                : badge.count > 99
                  ? '99+'
                  : String(badge.count)
              : null;

            const tileAriaLabel = badge
              ? `${mod.label} — ${mod.description} (${badge.count} ${badge.ariaSuffix})`
              : `${mod.label} — ${mod.description}`;

            const badgeToneClass = badge
              ? badge.isWarning
                ? 'is-warning'
                : badge.tone === 'success'
                  ? 'is-success'
                  : 'is-neutral'
              : '';

            return (
              <div
                key={mod.id}
                className="hub-tile-wrap"
                style={{ animationDelay: `${index * 50}ms` }}
              >
                <button
                  type="button"
                  data-hub-tile={mod.id}
                  aria-label={tileAriaLabel}
                  onMouseEnter={() => preloadViewModule(mod.routeViewId)}
                  onFocus={() => preloadViewModule(mod.routeViewId)}
                  onClick={() => openModule(mod)}
                  className="hub-tile"
                >
                  <span className="hub-tile-icon-box" aria-hidden="true">
                    <ModIcon className="h-[22px] w-[22px]" strokeWidth={1.75} />
                  </span>
                  <span className="hub-tile-body">
                    <span className="hub-tile-title">{mod.label}</span>
                    <span className="hub-tile-desc">{mod.description}</span>
                  </span>
                </button>

                {badge && badgeLabel ? (
                  badge.routeQuery ? (
                    <button
                      type="button"
                      onClick={() => openModule(mod, badge.routeQuery)}
                      aria-label={`View ${badge.count} ${badge.ariaSuffix} in ${mod.label}`}
                      title={`Open ${mod.label} (${badgeLabel})`}
                      className={`hub-tile-badge hub-tile-badge-action ${badgeToneClass}`}
                    >
                      <span>{badgeLabel}</span>
                      <ArrowUpRight className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
                    </button>
                  ) : (
                    <span
                      aria-hidden="true"
                      className={`hub-tile-badge ${badgeToneClass}`}
                    >
                      {badgeLabel}
                    </span>
                  )
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      <footer className="hub-footer" aria-hidden="true">
        <span className="hub-footer-rule" />
        <span className="hub-footer-label">Operational Neural Link</span>
        <span className="hub-footer-rule" />
      </footer>
    </div>
  );
};

export default WorkspaceHubView;
