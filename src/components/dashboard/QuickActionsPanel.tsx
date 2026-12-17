import React from 'react';
import { Plus } from 'lucide-react';
import { QUICK_ACTIONS, type HeaderActionId } from '../../config/navigation';

interface QuickActionsPanelProps {
  /** Dispatch a header action through the same handler the top-bar New menu uses. */
  onAction: (action: HeaderActionId) => void;
}

/** Curated 6-tile primary set (3×2 desktop) matching the Alerts panel height. */
const DASHBOARD_QUICK_ACTION_IDS = [
  'invoice',
  'receive-payment',
  'enter-bill',
  'create-quote',
  'pos',
  'reconcile',
];

/**
 * Quick Actions panel — uniform 6-tile grid sourced directly from the
 * `QUICK_ACTIONS` registry so the dashboard and the header "+ New" split
 * button remain single-source and permission-consistent.
 */
export const QuickActionsPanel: React.FC<QuickActionsPanelProps> = ({ onAction }) => {
  const tiles = DASHBOARD_QUICK_ACTION_IDS
    .map(id => QUICK_ACTIONS.find(a => a.id === id))
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  return (
    <section className="surface dashboard-panel quick-actions-panel" aria-label="Quick actions">
      <div className="dashboard-panel-header">
        <div className="flex items-center gap-2">
          <Plus className="h-4 w-4 text-brand-600 dark:text-brand-400" aria-hidden="true" />
          <h2 className="section-title">Quick Actions</h2>
        </div>
        <span className="dashboard-panel-meta">Common entries</span>
      </div>

      <div className="dashboard-panel-body quick-actions-grid">
        {tiles.map(action => {
          const Icon = action.icon;
          return (
            <button
              key={action.id}
              type="button"
              className="quick-action-tile"
              onClick={() => onAction(action.action)}
              title={action.shortcut ? `${action.label} (${action.shortcut})` : action.label}
            >
              <span className="quick-action-icon" aria-hidden="true">
                <Icon className="h-4.5 w-4.5" strokeWidth={1.75} />
              </span>
              <span className="quick-action-label">{action.shortLabel}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
};
