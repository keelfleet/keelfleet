// The "Recently deleted" list: what each deleted task or project shows, and whether it can come back as it is.
// Pure, so it runs in the browser (window.KeelfleetTrashList) and in test/trashlist.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetTrashList = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DAY = 864e5;

  // How long an item is still kept, in words.
  function keptFor(until, now) {
    const left = until - now;
    if (left <= 0) return 'goes away soon';
    if (left < DAY) return 'kept for less than a day';
    const d = Math.floor(left / DAY);
    return d === 1 ? 'kept for 1 more day' : `kept for ${d} more days`;
  }

  // trash: the snapshot's summaries ({ id, kind, at, label, projectId, until, path? }); projects: the live ones.
  // Returns rows, newest first: { id, kind, label, where, kept, blocked }. blocked says why Restore can't work yet.
  function rows(trash, projects, now = Date.now()) {
    const live = new Map((projects || []).map((p) => [p.id, p]));
    const trashedProjects = new Map((trash || []).filter((x) => x.kind === 'project').map((x) => [x.projectId, x]));
    return (trash || []).slice().sort((a, b) => b.at - a.at).map((x) => {
      let where = '', blocked = null;
      if (x.kind === 'task') {
        const p = live.get(x.projectId);
        if (p) where = p.name;
        else if (trashedProjects.has(x.projectId)) { where = trashedProjects.get(x.projectId).label; blocked = `Restore the project "${where}" first.`; }
        else blocked = 'Its project is no longer in Keelfleet.';
      } else {
        where = x.path || '';
        if (x.path && [...live.values()].some((p) => p.path === x.path)) blocked = 'Another project now uses that folder.';
      }
      return { id: x.id, kind: x.kind, label: x.label, where, kept: keptFor(x.until, now), blocked };
    });
  }

  // The sidebar's entry: hidden when nothing is deleted.
  const entry = (trash) => ((trash || []).length ? `🗑 Recently deleted (${trash.length})` : '');

  return { rows, keptFor, entry };
});
