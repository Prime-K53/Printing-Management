/**
 * Window-event contract between the lazily loaded authenticated workspace
 * and the app-level splash gate in `App.tsx`.
 *
 * Why a DOM event: the splash lives above `AuthProvider`, while the shell
 * (and its `AccountingProvider` + views) is a lazy chunk below it. A window
 * event crosses that boundary without prop-drilling a callback through the
 * providers, and matches the existing `pms:*` event patterns
 * (`SESSION_EXPIRED_EVENT`, `ACCOUNTING_UPDATED_EVENT`).
 */

/**
 * Dispatched once the initially shown workspace view has finished loading:
 * - `DashboardView` dispatches it when its first data load completes
 *   (success or handled error — the dashboard's own loading state settles).
 * - The shell dispatches it when the entry route is a non-dashboard view,
 *   which has no dashboard load to wait for.
 *
 * The splash gate listens for it to exit the post-sign-in splash. It is
 * idempotent: later dispatches (refreshes, revisits) are ignored.
 */
export const WORKSPACE_READY_EVENT = 'pms:workspace-ready';
