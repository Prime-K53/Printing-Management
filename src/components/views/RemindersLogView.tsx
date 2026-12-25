import React, { useState } from 'react';
import { Activity, Bell, Receipt } from 'lucide-react';
import { InvoicesView } from './InvoicesView';
import { RemindersFollowUpsPanel } from '../communications/RemindersFollowUpsPanel';
import { ActivityLogPanel } from '../communications/ActivityLogPanel';

type RemindersTab = 'collections' | 'follow_ups' | 'activity_log';

/**
 * Standalone Reminders & Log module (Customers & Sales hub).
 * Preserves the existing InvoicesView collections tab as the default view
 * and connects directly to Reminders & Follow-ups and the unified Activity Log.
 */
export const RemindersLogView: React.FC = () => {
  const [tab, setTab] = useState<RemindersTab>('collections');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1.5 px-1">
        <button
          type="button"
          onClick={() => setTab('collections')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
            tab === 'collections'
              ? 'bg-brand-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
          }`}
        >
          <Receipt className="h-3.5 w-3.5" />
          Collections &amp; Payment Reminders
        </button>
        <button
          type="button"
          onClick={() => setTab('follow_ups')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
            tab === 'follow_ups'
              ? 'bg-brand-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
          }`}
        >
          <Bell className="h-3.5 w-3.5" />
          Reminders &amp; Follow-ups
        </button>
        <button
          type="button"
          onClick={() => setTab('activity_log')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
            tab === 'activity_log'
              ? 'bg-brand-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
          }`}
        >
          <Activity className="h-3.5 w-3.5" />
          Activity Log
        </button>
      </div>

      {tab === 'collections' && (
        <InvoicesView
          lockedTab="collections"
          title="Reminders & Log"
          subtitle="Send payment reminders and review the collections log."
        />
      )}
      {tab === 'follow_ups' && <RemindersFollowUpsPanel />}
      {tab === 'activity_log' && <ActivityLogPanel />}
    </div>
  );
};

export default RemindersLogView;
