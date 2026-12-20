// M4: keep what you are typing when the dashboard rebuilds a part of the page on a state push.
// Fields marked data-draft="<key>" keep what you changed in them, and the focused one keeps focus and cursor. One you
// didn't change shows the new value (n.defaultValue is what it was drawn with).
// Shared by the browser (served as /drafts.js, window.KeelfleetDrafts) and the tests (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetDrafts = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // fields(): the current draft fields (objects with dataset.draft, value, and for text fields selectionStart/End).
  function save(fields, active) {
    const values = {}; let focus = null;
    for (const n of fields) {
      const k = n.dataset && n.dataset.draft; if (!k) continue;
      if (n.defaultValue === undefined || n.value !== n.defaultValue) values[k] = n.value;
      if (n === active) focus = { key: k, start: n.selectionStart, end: n.selectionEnd };
    }
    return { values, focus };
  }
  function restore(saved, fields) {
    let focusNode = null;
    for (const n of fields) {
      const k = n.dataset && n.dataset.draft; if (!k) continue;
      if (k in saved.values && n.value !== saved.values[k]) n.value = saved.values[k];
      if (saved.focus && saved.focus.key === k) focusNode = n;
    }
    if (focusNode) {
      focusNode.focus({ preventScroll: true });
      if (saved.focus.start != null && focusNode.setSelectionRange) try { focusNode.setSelectionRange(saved.focus.start, saved.focus.end); } catch { /* not a text field */ }
    }
    return focusNode;
  }
  // Rebuild a container's contents, keeping drafts. rebuild() replaces the children.
  function keep(container, rebuild, active) {
    const saved = save(container.querySelectorAll('[data-draft]'), active);
    rebuild();
    return restore(saved, container.querySelectorAll('[data-draft]'));
  }
  return { save, restore, keep };
}));
