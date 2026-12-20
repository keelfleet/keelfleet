// M10: getting the access token into the dashboard, and out of the address bar.
// Shared by the browser (served as /access.js, window.KeelfleetAccess) and the tests (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetAccess = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // What someone pasted: the link Keelfleet printed, or the token on its own. Returns the token or ''.
  function tokenFromInput(text) {
    const s = String(text || '').trim();
    const m = s.match(/[?&#]token=([^&#\s]+)/);
    const t = m ? decodeURIComponent(m[1]) : s;
    return /^[A-Za-z0-9_-]{8,200}$/.test(t) ? t : '';
  }
  // The same address without the token, so it isn't kept in the address bar, history or bookmarks.
  function urlWithoutToken(href) {
    const u = new URL(href);
    u.searchParams.delete('token');
    return u.pathname + (u.searchParams.toString() ? `?${u.searchParams}` : '') + (/^#token=/.test(u.hash) ? '' : u.hash);
  }
  // The token in the address, or ''. After # it isn't even sent to the server; ?token= is how older links have it.
  function tokenInUrl(href) { const u = new URL(href); const h = /^#token=([^&]+)/.exec(u.hash); try { return h ? decodeURIComponent(h[1]) : u.searchParams.get('token') || ''; } catch { return ''; } }
  return { tokenFromInput, urlWithoutToken, tokenInUrl };
}));
