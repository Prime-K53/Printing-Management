/**
 * Registers the app-shell service worker in production builds so the PWA is
 * installable and lets the shell load offline. In Vite dev mode, skips SW
 * registration (and unregisters stale dev workers) so module fetches are
 * never intercepted or cached across dev server restarts.
 */
export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  if (import.meta.env.DEV) {
    navigator.serviceWorker.getRegistrations().then(registrations => {
      for (const reg of registrations) {
        void reg.unregister();
      }
    }).catch(() => {});
    return;
  }

  if (!window.isSecureContext) return;

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(error => {
      console.warn('[pwa] Service worker registration failed:', error);
    });
  });
}
