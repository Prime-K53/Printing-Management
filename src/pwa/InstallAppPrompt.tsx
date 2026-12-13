import React, { useState } from 'react';
import { Download, X } from 'lucide-react';
import { requestInstall, useInstaller } from './installer';

const DISMISS_KEY = 'pms:install-prompt-dismissed';

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Dismissible "install this app" card. Only rendered once the browser has
 * confirmed the app is installable (`beforeinstallprompt`), so it never nags
 * users whose browser cannot install it.
 */
export const InstallAppPrompt: React.FC = () => {
  const { installed, canPrompt } = useInstaller();
  const [dismissed, setDismissed] = useState(readDismissed);

  if (installed || !canPrompt || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* storage unavailable — session-only dismissal */
    }
  };

  return (
    <aside
      aria-label="Install Printing Management System"
      className="no-print fixed bottom-11 right-3 z-40 w-[min(21rem,calc(100vw-1.5rem))] rounded-xl border border-slate-200/80 bg-white/95 p-3 shadow-pop backdrop-blur-md dark:border-white/[0.08] dark:bg-slate-900/95"
    >
      <div className="flex items-start gap-2.5">
        <img
          src="/icons/icon-192.png"
          alt=""
          aria-hidden="true"
          className="h-9 w-9 shrink-0 rounded-lg shadow-card"
        />
        <div className="min-w-0 flex-1">
          <p className="text-caption font-semibold leading-snug text-slate-900 dark:text-white">
            Install Printing Management System
          </p>
          <p className="mt-0.5 text-2xs leading-relaxed text-slate-500 dark:text-slate-400">
            Launch it from your desktop in its own window, like a native app.
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss install prompt"
          className="-mt-1 -mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="mt-2.5 flex items-center justify-end gap-1.5">
        <button type="button" onClick={dismiss} className="btn btn-secondary btn-sm">
          Not now
        </button>
        <button
          type="button"
          onClick={() => void requestInstall()}
          className="btn btn-primary btn-sm"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Install app
        </button>
      </div>
    </aside>
  );
};
