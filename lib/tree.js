// Project file tree for the sidebar: each project groups its files by type (Tasks, Agents, Docs,
// Discussions), and the user can add folders inside a group and drag items between them.
// Shared by the browser (served as /tree.js, window.KeelfleetTree) and the server and tests (require).
//
// A project's saved layout (project.tree on the server):
//   { folders: [{ id, group, name }], place: { itemKey: folderId }, order: { containerKey: [itemKey] } }
// Item keys: 't:<taskId>', 'a:<agentId>', 'd:<path>', 'q:<questionId>'.
// Container keys: 'g:<group>' (the group's top level) or 'f:<folderId>'.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetTree = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const GROUPS = [
    { key: 'tasks', label: 'Tasks', prefix: 't', icon: '☰' },
    { key: 'agents', label: 'Agents', prefix: 'a', icon: '◉' },
    { key: 'docs', label: 'Docs', prefix: 'd', icon: '▤' },
    { key: 'discussions', label: 'Discussions', prefix: 'q', icon: '✉' },
  ];
  const GROUP_KEYS = GROUPS.map((g) => g.key);
  const MAX_FOLDERS = 100;
  const MAX_ORDER = 500;
  const FOLDER_ID = /^[a-z0-9]{1,16}$/;

  const groupOfItem = (itemKey) => { const g = GROUPS.find((x) => String(itemKey).startsWith(`${x.prefix}:`)); return g ? g.key : null; };
  const emptyLayout = () => ({ folders: [], place: {}, order: {} });
  const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);

  // Anything read from disk or the network goes through here: unknown fields, groups and folders are dropped.
  function normalize(layout) {
    const out = emptyLayout();
    if (!layout || typeof layout !== 'object') return out;
    const seen = new Set();
    for (const f of Array.isArray(layout.folders) ? layout.folders : []) {
      if (!f || !FOLDER_ID.test(f.id) || seen.has(f.id) || !GROUP_KEYS.includes(f.group) || !cleanName(f.name)) continue;
      if (out.folders.length >= MAX_FOLDERS) break;
      seen.add(f.id); out.folders.push({ id: f.id, group: f.group, name: cleanName(f.name) });
    }
    const folderGroup = Object.fromEntries(out.folders.map((f) => [f.id, f.group]));
    for (const [k, fid] of Object.entries(layout.place && typeof layout.place === 'object' ? layout.place : {})) {
      if (typeof k === 'string' && k.length <= 600 && folderGroup[fid] && folderGroup[fid] === groupOfItem(k)) out.place[k] = fid;
    }
    for (const [c, list] of Object.entries(layout.order && typeof layout.order === 'object' ? layout.order : {})) {
      const ok = (c.startsWith('g:') && GROUP_KEYS.includes(c.slice(2))) || (c.startsWith('f:') && folderGroup[c.slice(2)]);
      if (!ok || !Array.isArray(list)) continue;
      const items = [...new Set(list.filter((k) => typeof k === 'string' && k.length <= 600 && groupOfItem(k)))].slice(0, MAX_ORDER);
      if (items.length) out.order[c] = items;
    }
    return out;
  }

  const containerOf = (layout, itemKey) => (layout.place[itemKey] ? `f:${layout.place[itemKey]}` : `g:${groupOfItem(itemKey)}`);
  const groupOfContainer = (layout, c) => (c.startsWith('g:') ? c.slice(2) : (layout.folders.find((f) => f.id === c.slice(2)) || {}).group || null);

  // Apply one change. Returns { layout, folderId? } or { error }. The input is never modified.
  // makeId: () => a fresh folder id (the server passes a random one; tests a counter).
  function apply(input, op, makeId) {
    const layout = normalize(input);
    if (!op || typeof op !== 'object') return { error: 'unknown change' };
    if (op.op === 'folder.add') {
      if (!GROUP_KEYS.includes(op.group)) return { error: 'unknown group' };
      const name = cleanName(op.name); if (!name) return { error: 'folder name required' };
      if (layout.folders.length >= MAX_FOLDERS) return { error: `at most ${MAX_FOLDERS} folders` };
      if (layout.folders.some((f) => f.group === op.group && f.name.toLowerCase() === name.toLowerCase())) return { error: `There is already a folder called "${name}" here.` };
      let id = String(makeId ? makeId() : Math.random().toString(36).slice(2, 10)).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
      while (!id || layout.folders.some((f) => f.id === id)) id = Math.random().toString(36).slice(2, 10);
      layout.folders.push({ id, group: op.group, name });
      return { layout, folderId: id };
    }
    if (op.op === 'folder.rename') {
      const f = layout.folders.find((x) => x.id === op.id); if (!f) return { error: 'no such folder' };
      const name = cleanName(op.name); if (!name) return { error: 'folder name required' };
      if (layout.folders.some((x) => x !== f && x.group === f.group && x.name.toLowerCase() === name.toLowerCase())) return { error: `There is already a folder called "${name}" here.` };
      f.name = name; return { layout };
    }
    if (op.op === 'folder.remove') {
      const f = layout.folders.find((x) => x.id === op.id); if (!f) return { error: 'no such folder' };
      // Its items go back to the top of the group, after what is already there.
      const moved = Object.keys(layout.place).filter((k) => layout.place[k] === f.id);
      const orderInFolder = layout.order[`f:${f.id}`] || [];
      for (const k of moved) delete layout.place[k];
      const g = `g:${f.group}`;
      const back = [...orderInFolder.filter((k) => moved.includes(k)), ...moved.filter((k) => !orderInFolder.includes(k))];
      // A group with no saved order shows items in their natural order, so there is nothing to record.
      if (back.length && layout.order[g]) layout.order[g] = [...layout.order[g].filter((k) => !back.includes(k)), ...back];
      delete layout.order[`f:${f.id}`];
      layout.folders = layout.folders.filter((x) => x !== f);
      return { layout };
    }
    if (op.op === 'move') {
      const item = String(op.item || ''); const group = groupOfItem(item);
      if (!group) return { error: 'unknown item' };
      const to = String(op.to || `g:${group}`);
      const toGroup = groupOfContainer(layout, to);
      if (!toGroup) return { error: 'no such folder' };
      if (toGroup !== group) return { error: `${GROUPS.find((g) => g.key === group).label} can only be moved within ${GROUPS.find((g) => g.key === group).label}.` };
      const from = containerOf(layout, item);
      if (layout.order[from]) { layout.order[from] = layout.order[from].filter((k) => k !== item); if (!layout.order[from].length) delete layout.order[from]; }
      if (to.startsWith('f:')) layout.place[item] = to.slice(2); else delete layout.place[item];
      // No position given and no saved order: the item takes its natural place there.
      if (!Array.isArray(op.shown) && !Number.isInteger(op.index) && !layout.order[to]) return { layout };
      // index: position among the container's items as currently shown (see build). Absent = at the end.
      const shown = Array.isArray(op.shown) ? op.shown.filter((k) => typeof k === 'string' && k !== item && groupOfItem(k) === group) : (layout.order[to] || []);
      const list = [...shown];
      const i = Number.isInteger(op.index) ? Math.max(0, Math.min(op.index, list.length)) : list.length;
      list.splice(i, 0, item);
      layout.order[to] = list.slice(0, MAX_ORDER);
      return { layout };
    }
    return { error: 'unknown change' };
  }

  // Items in a container, in saved order first, then the rest in their natural order.
  function arrange(items, order) {
    if (!order || !order.length) return items;
    const rank = new Map(order.map((k, i) => [k, i]));
    const known = items.filter((x) => rank.has(x.key)).sort((a, b) => rank.get(a.key) - rank.get(b.key));
    return [...known, ...items.filter((x) => !rank.has(x.key))];
  }

  // The project's tree. itemsByGroup: { tasks: [{ key, ... }], agents: [...], docs: [...], discussions: [...] },
  // each item already carrying whatever the caller wants to display. Returns groups, each with
  // children = its folders (with their items) followed by its loose items.
  function build(itemsByGroup, rawLayout) {
    const layout = normalize(rawLayout);
    return GROUPS.map((g) => {
      const items = (itemsByGroup && itemsByGroup[g.key]) || [];
      const folders = layout.folders.filter((f) => f.group === g.key).map((f) => {
        const mine = items.filter((x) => layout.place[x.key] === f.id);
        return { key: `f:${f.id}`, kind: 'folder', id: f.id, group: g.key, label: f.name, count: mine.length, children: arrange(mine, layout.order[`f:${f.id}`]) };
      });
      const loose = arrange(items.filter((x) => !layout.place[x.key] || !layout.folders.some((f) => f.id === layout.place[x.key])), layout.order[`g:${g.key}`]);
      return { key: `g:${g.key}`, kind: 'group', group: g.key, label: g.label, icon: g.icon, count: items.length, children: [...folders, ...loose] };
    });
  }

  // Rows a reader can see, top to bottom, given which containers are open: [{ key, depth, parent }].
  function visibleRows(nodes, isOpen, depth = 0, parent = null, out = []) {
    for (const n of nodes) {
      out.push({ key: n.key, depth, parent });
      if (n.children && n.children.length && isOpen(n)) visibleRows(n.children, isOpen, depth + 1, n.key, out);
    }
    return out;
  }
  // By default the Agents group is open (it was the whole tree before), folders are open, other groups closed.
  const openByDefault = (n) => (n.kind === 'group' ? n.group === 'agents' : true);

  // What activating an item opens.
  function openTarget(itemKey) {
    const i = String(itemKey).indexOf(':'); if (i < 0) return null;
    const p = itemKey.slice(0, i); const rest = itemKey.slice(i + 1);
    return { t: { kind: 'task', id: rest }, a: { kind: 'agent', id: rest }, d: { kind: 'doc', path: rest }, q: { kind: 'discussion', id: rest } }[p] || null;
  }

  return { GROUPS, GROUP_KEYS, emptyLayout, normalize, apply, build, arrange, visibleRows, openByDefault, openTarget, groupOfItem, containerOf };
}));
