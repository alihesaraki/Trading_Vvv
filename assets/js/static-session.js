/* Start-up for the static GitHub Pages build. It replaces supabase-auth.js, which needs the Node server's /auth endpoints.
   Two jobs: (1) namespace browser storage, (2) start the app loader.

   Storage is shared by every page of one origin, and all Pages sites of an account live on <user>.github.io, so a second copy of
   this app (or any other site there) would otherwise read and overwrite these settings, drawings and alerts. The app already
   prefixes its keys with window.tradingScope (core/bootstrap.js, alerts/alert-leader.js, assets/js/alert-database.js); here that
   prefix is the site's own path, e.g. /my-repo/. */
(() => {
  'use strict';
  const scope = 'trading.static:' + encodeURIComponent(location.pathname.replace(/[^/]*$/, '')) + ':';
  window.tradingScope = scope;

  /* Browsers announce storage changes made in other tabs/frames under the full prefixed key, but the app listens for its
     plain keys (multi-chart panes rely on this). Swallow the real events and re-announce this site's own keys without the prefix.
     Re-announced events are untrusted, so they pass through this listener untouched. */
  addEventListener('storage', event => {
    if (!event.isTrusted) return;
    event.stopImmediatePropagation();
    if (typeof event.key === 'string' && event.key.startsWith(scope)) {
      dispatchEvent(new StorageEvent('storage', { key: event.key.slice(scope.length), oldValue: event.oldValue, newValue: event.newValue }));
    }
  }, true);

  const loader = document.createElement('script');
  loader.src = 'assets/js/loader.js';
  loader.onerror = () => {
    const errorBox = document.getElementById('libErr');
    if (!errorBox) return;
    errorBox.firstChild.nodeValue = 'Application failed to load. Reload to retry.';
    errorBox.hidden = false;
    errorBox.style.display = 'flex';
  };
  document.body.appendChild(loader);
})();
