/**
 * Registers the app-shell service worker in production builds so the PWA is
 * installable and loads cleanly offline. Preserves IndexedDB and pending
 * offline mutations across service worker updates.
 */
export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  if (import.meta.env.DEV) {
    navigator.serviceWorker
      .getRegistrations()
      .then(registrations => {
        for (const reg of registrations) {
          void reg.unregister();
        }
      })
      .catch(() => {});
    return;
  }

  if (!window.isSecureContext) return;

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then(reg => {
        reg.addEventListener('updatefound', () => {
          const next = reg.installing;
          if (!next) return;
          next.addEventListener('statechange', () => {
            if (next.state === 'installed' && navigator.serviceWorker.controller) {
              // Notify app listeners that an update is ready without aborting active sync writes.
              window.dispatchEvent(new CustomEvent('pms:sw-update-available'));
            }
          });
        });
      })
      .catch(error => {
        console.warn('[pwa] Service worker registration failed:', error);
      });
  });
}

export async function applyPendingServiceWorkerUpdate(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration();
  if (reg?.waiting) {
    reg.waiting.postMessage('SKIP_WAITING');
    window.location.reload();
  }
}
