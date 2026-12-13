import { useSyncExternalStore } from 'react';
import { appDialog } from '../design-system';

/**
 * Browser install prompt plumbing for the PWA.
 *
 * Chrome/Edge fire `beforeinstallprompt` once the manifest and a service
 * worker are in place; Safari never fires it and needs manual "Add to Home
 * Screen" instructions. The captured event is kept in a module-level store so
 * the header menu and the install banner act on the same prompt.
 */
export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

export interface InstallerState {
  installed: boolean;
  canPrompt: boolean;
  isIos: boolean;
}

export function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return Boolean(nav.standalone) || window.matchMedia?.('(display-mode: standalone)').matches === true;
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

let deferredEvent: BeforeInstallPromptEvent | null = null;
let listening = false;
const listeners = new Set<() => void>();

let state: InstallerState = {
  installed: isStandaloneMode(),
  canPrompt: false,
  isIos: isIosDevice(),
};

function publish(patch: Partial<InstallerState>) {
  state = { ...state, ...patch };
  listeners.forEach(listener => listener());
}

function startWatching() {
  if (listening || typeof window === 'undefined') return;
  listening = true;

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredEvent = event as BeforeInstallPromptEvent;
    publish({ canPrompt: true });
  });

  window.addEventListener('appinstalled', () => {
    deferredEvent = null;
    publish({ canPrompt: false, installed: true });
  });

  window.matchMedia?.('(display-mode: standalone)').addEventListener?.('change', () => {
    publish({ installed: isStandaloneMode() });
  });

  publish({ installed: isStandaloneMode(), canPrompt: Boolean(deferredEvent), isIos: isIosDevice() });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): InstallerState {
  return state;
}

/** Step-by-step fallback for browsers that expose no install prompt. */
export function installInstructions(isIos: boolean): string {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return 'Installing needs a secure (https) connection. Reopen the app over https and try again.';
  }
  if (isIos) {
    return 'On iPhone or iPad: open this app in Safari, tap the Share button, then choose “Add to Home Screen”.';
  }
  return 'Open the browser menu (⋮ or ⋯ in the address bar) and choose “Install app” / “Install Printing Management System”. In Firefox, use “Add to Home Screen” from the menu.';
}

export async function requestInstall(): Promise<InstallOutcome> {
  const event = deferredEvent;
  if (!event) {
    await appDialog.alert({
      title: 'Install Printing Management System',
      message: installInstructions(state.isIos),
      closeLabel: 'Got it',
      tone: 'brand',
    });
    return 'unavailable';
  }

  deferredEvent = null;
  try {
    await event.prompt();
    const choice = await event.userChoice;
    publish({ canPrompt: false });
    if (choice.outcome === 'accepted') publish({ installed: true });
    return choice.outcome;
  } catch {
    publish({ canPrompt: false });
    return 'unavailable';
  }
}

export function useInstaller(): InstallerState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

// Capture `beforeinstallprompt` as early as the module graph loads — the event
// can fire before the React tree has mounted its first subscriber.
if (typeof window !== 'undefined') {
  startWatching();
}
