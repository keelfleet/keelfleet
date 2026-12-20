// Run synchronously in the head so the first styled frame uses the saved scheme.
// Until the user picks, the theme follows the system. One item in the header's "⋯" menu flips between
// light and dark; the choice is remembered.
(() => {
  // Keelfleet was called Helm: carry saved browser settings (helm-*) over to their new keys once.
  try {
    for (const old of Object.keys(localStorage).filter((k) => k.startsWith('helm-'))) {
      const key = 'keelfleet-' + old.slice(5);
      if (localStorage.getItem(key) === null) localStorage.setItem(key, localStorage.getItem(old));
      localStorage.removeItem(old);
    }
  } catch { /* Storage may be unavailable. */ }
  const key = 'keelfleet-theme';
  const light = window.matchMedia?.('(prefers-color-scheme: light)');
  let preference = null;
  try {
    const saved = localStorage.getItem(key);
    if (saved === 'light' || saved === 'dark') preference = saved;
  } catch { /* Storage may be unavailable. */ }

  const current = () => preference || (light?.matches ? 'light' : 'dark');
  function label() {
    const btn = document.querySelector('#theme-toggle'); if (!btn) return;
    const text = current() === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    btn.setAttribute('aria-label', text);
    // In the header's "⋯" menu the item shows its label; a tooltip would only repeat it.
    const inMenu = typeof btn.closest === 'function' && btn.closest('[role="menu"]');
    if (inMenu) { const l = btn.querySelector('.mi-label'); if (l) l.textContent = current() === 'dark' ? 'Light theme' : 'Dark theme'; } else btn.dataset.tip = text;
  }
  function apply() { document.documentElement.dataset.theme = current(); label(); }
  apply();
  light?.addEventListener('change', apply);
  document.addEventListener('DOMContentLoaded', () => {
    label();
    document.querySelector('#theme-toggle').addEventListener('click', () => {
      preference = current() === 'dark' ? 'light' : 'dark';
      apply();
      try { localStorage.setItem(key, preference); } catch { /* Keep this session's choice. */ }
    });
  });
})();
