// The Skills view's API (docs/design-role-skills.md). Every route needs the human's token, like the rest of /api:
// agents can only suggest a skill, with crew skill suggest.
const fs = require('fs');
const path = require('path');
const SKILLS = require('./skills');
const SOURCE = require('./skillsource');

const FETCH_TTL = 3600e3;
function skillRoutes(app, { SK, dataDir, project, shelf, roles, agentsOf, usedCount, lessons, changed, log, expandHome, base = process.env.KEELFLEET_SKILL_HOST || 'https://github.com', id }) {
  const FETCHED = path.join(dataDir, 'skill-fetch'); fs.rmSync(FETCHED, { recursive: true, force: true });
  const batches = new Map(); // id -> { dir, src, commit, url, license, skills, at }
  const forget = (k) => { const b = batches.get(k); if (!b) return; batches.delete(k); if (b.dir) fs.rmSync(b.dir, { recursive: true, force: true }); };
  setInterval(() => { for (const [k, b] of batches) if (Date.now() - b.at > FETCH_TTL) forget(k); }, 600e3).unref();
  const wrap = (fn) => async (req, res) => { try { const r = await fn(req, res); if (r !== undefined && !res.headersSent) res.json(r); } catch (e) { if (!res.headersSent) res.status(e.status || 409).json({ error: String(e.message || e).slice(0, 600) }); } };
  const stop = (status, message) => { throw Object.assign(new Error(message), { status }); };
  const projectOf = (pid) => { if (!pid) return null; const p = project(String(pid)); if (!p) stop(404, 'There is no such project.'); return p; };
  const scopeOf = (b) => { if (b.scope !== 'project') return null; const p = projectOf(b.projectId); if (!p) stop(400, 'Choose a project.'); return shelf(p); };
  const brief = ({ files, ...s }) => ({ ...s, used: usedCount(s.name) });
  const rolesIn = (l) => { const x = [...new Set((Array.isArray(l) ? l : []).map(String))]; const bad = x.find((r) => !roles()[r]); if (bad) stop(400, `There is no role ${bad.slice(0, 40)}.`); return x; };
  const agentsIn = (l, p) => { const ok = new Set(agentsOf(p).map((a) => a.id)); return [...new Set((Array.isArray(l) ? l : []).map(String))].filter((x) => ok.has(x)); };

  app.get('/api/skills', wrap((req) => {
    const p = projectOf(req.query.project); const s = p && shelf(p);
    return { library: SK.library(s).map(brief), held: SK.held(p && p.id).map(({ files, ...h }) => ({ ...h, files: files ? files.length : 0 })), importsOff: SK.importsAreOff(), limit: SKILLS.ALWAYS_ON_LIMIT,
      agents: agentsOf(p).map((a) => { const l = SK.forAgent(a, s); return { id: a.id, name: a.name, roleKey: a.roleKey, skills: l.map((x) => x.name), tokens: SKILLS.alwaysOn(l) }; }), lessons: lessons(p) };
  }));

  // ---------- import: fetched into a folder of Keelfleet's own, then held as data ----------
  const keep = (files, source, b, p) => SK.hold({ files, source, by: 'You', why: String(b.why || '').slice(0, 300) || undefined, projectId: p ? p.id : undefined }).id;
  async function bring(ref, b, p, fromHeld = null) {
    const src = SOURCE.parseRef(ref); if (src.error) stop(400, src.error);
    if (src.kind === 'folder') {
      const dir = expandHome(src.path); const at = (d) => fs.existsSync(path.join(d, 'SKILL.md'));
      if (at(dir)) return { held: [keep(SKILLS.readFolder(dir), { kind: 'import', ref: path.basename(dir), from: 'a folder on this computer' }, b, p)] };
      let l; try { l = fs.readdirSync(dir).flatMap((n) => (at(path.join(dir, n)) ? [n] : n === 'skills' ? fs.readdirSync(path.join(dir, n)).filter((m) => at(path.join(dir, n, m))).map((m) => `${n}/${m}`) : [])); } catch { stop(404, `There is no folder ${src.path}.`); }
      if (!l.length) stop(409, 'There is no SKILL.md in that folder.');
      const skills = l.slice(0, 200).map((r) => { const { meta } = SKILLS.parse(fs.readFileSync(path.join(dir, r, 'SKILL.md'), 'utf8').slice(0, 20000)); return { path: r, name: String(meta.name || path.basename(r)), description: String(meta.description || '').slice(0, 300) }; });
      const k = id(); batches.set(k, { at: Date.now(), folder: dir, skills }); return { batch: k, from: src.path, skills };
    }
    const k = id(); const dir = path.join(FETCHED, k); const r = await SOURCE.fetchRepo(src, dir, { base }); const b1 = { ...r, at: Date.now(), dir, src }; batches.set(k, b1);
    if (r.skills.length > 1) { if (fromHeld) b1.fromHeld = fromHeld; return { batch: k, from: src.ref, license: r.license, commit: r.commit, skills: r.skills }; }
    try { const held = [keep(await SOURCE.readSkill(dir, r.commit, r.skills[0].path), sourceOf(b1, r.skills[0]), b, p)]; if (fromHeld) SK.drop(fromHeld); return { held }; } finally { forget(k); }
  }
  const sourceOf = (b, s) => ({ kind: 'import', ref: `${b.src.owner}/${b.src.repo}${s.path ? `/${s.path}` : ''}`, from: b.url, commit: b.commit, license: b.license || undefined });
  app.post('/api/skills/import', wrap(async (req) => { const b = req.body; const r = await bring(b.ref, b, projectOf(b.projectId)); changed(); return r; }));
  app.post('/api/skills/import/:batch', wrap(async (req) => {
    const x = batches.get(req.params.batch); if (!x) stop(404, 'That list is gone. Import it again.'); const p = projectOf(req.body.projectId);
    const want = (Array.isArray(req.body.paths) ? req.body.paths : []).filter((d) => x.skills.some((s) => s.path === d)); if (!want.length) stop(400, 'Choose at least one skill.');
    const held = []; const errors = [];
    for (const d of want) { const s = x.skills.find((y) => y.path === d); try { held.push(keep(x.folder ? SKILLS.readFolder(path.join(x.folder, d)) : await SOURCE.readSkill(x.dir, x.commit, d), x.folder ? { kind: 'import', ref: path.basename(d), from: 'a folder on this computer' } : sourceOf(x, s), req.body, p)); } catch (e) { errors.push(`${s.name}: ${e.message}`); } }
    if (held.length && x.fromHeld) SK.drop(x.fromHeld); if (held.length) forget(req.params.batch); changed(); if (!held.length) stop(409, errors.join(' ')); return { held, errors };
  }));

  // ---------- review ----------
  app.get('/api/skills/held/:id', wrap((req) => { const h = SK.getHeld(req.params.id); if (!h) stop(404, 'That skill is not waiting any more.'); const p = projectOf(req.query.project); return SK.review(req.params.id, p && shelf(p)); }));
  app.post('/api/skills/held/:id/:action', wrap(async (req) => {
    const h = SK.getHeld(req.params.id); if (!h) stop(404, 'That skill is not waiting any more.'); const b = req.body; const p = projectOf(b.projectId); const name = h.name || h.source.ref;
    if (req.params.action === 'reject') { SK.drop(h.id); log(`You rejected the skill "${name}"; it was deleted`, p); changed(); return { ok: true }; }
    // An agent only named it. The download starts here, with your click, never with the agent's message.
    if (req.params.action === 'fetch') { if (h.files) stop(409, 'It is here already.'); const r = await bring(h.source.ref, { why: h.why }, p, h.id); changed(); return r; }
    if (req.params.action !== 'approve') stop(404, 'unknown action');
    const s = scopeOf(b); const x = SK.approve(h.id, { project: s, version: String(b.version || ''), roles: rolesIn(b.roles), add: agentsIn(b.agents, p), acknowledged: b.acknowledged === true });
    log(`You approved the skill "${x.name}" (${x.version.slice(0, 8)}) for ${s ? 'this project' : 'all projects'}`, p); changed(); return { ok: true, name: x.name };
  }));
  app.post('/api/skills/lesson', wrap((req) => {
    const p = projectOf(req.body.projectId); const l = lessons(p).find((x) => x.id === req.body.lessonId); if (!l) stop(404, 'That lesson is gone, or not approved.');
    const name = `lesson-${l.text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '')}`; const one = l.text.replace(/\s+/g, ' ');
    const md = `---\nname: ${name}\ndescription: ${JSON.stringify(`${one.slice(0, 160)}${one.length > 160 ? '…' : ''} Use when a task touches this.`)}\n---\n# ${one.slice(0, 80)}\n\n${l.text}\n`;
    const h = SK.hold({ files: [SKILLS.fileOf('SKILL.md', md)], source: { kind: 'lesson', ref: `a lesson from ${l.agentName}` }, by: 'You', roles: l.roleKey ? [l.roleKey] : [], projectId: p ? p.id : undefined }); changed(); return { held: [h.id] };
  }));

  // ---------- library and editor ----------
  const item = (name, s) => { const x = SK.library(s).find((y) => y.name === name); if (!x) stop(404, 'There is no such skill.'); return x; };
  app.get('/api/skills/item/:name', wrap((req) => {
    const s = scopeOf(req.query); const x = item(req.params.name, s); const v = req.query.version; let files = x.files; let diff;
    if (v && v !== x.version) { if (!SK.versions(s, x.name).some((y) => y.version === v) || !(files = SK.load(v))) stop(404, 'That version is gone.'); diff = SK.diffOf(x.files, files); }
    return { ...brief(x), files: files.map((f) => ({ path: f.path, text: SKILLS.textOf(f) })), versions: SK.versions(s, x.name), diff };
  }));
  app.put('/api/skills/item/:name', wrap((req) => {
    const b = req.body; const s = scopeOf(b); const x = item(req.params.name, s); const md = String(b.md || '').replace(/\r\n/g, '\n');
    const r = SK.save(s, x.name, [SKILLS.fileOf('SKILL.md', md), ...x.files.filter((f) => f.path !== 'SKILL.md')], { base: b.base }); if (!r.same) log(`You changed the skill "${x.name}" (${r.version.slice(0, 8)})`, s && project(s.id)); changed(); return r;
  }));
  app.post('/api/skills/item/:name/:action', wrap((req) => {
    const b = req.body; const s = scopeOf(b); const x = item(req.params.name, s); const p = projectOf(b.projectId);
    switch (req.params.action) {
      case 'rollback': SK.rollback(s, x.name, String(b.version || '')); log(`You brought back version ${String(b.version).slice(0, 8)} of the skill "${x.name}"`, p); break;
      case 'on': case 'off': SK.change(s, x.name, { status: req.params.action === 'on' ? 'active' : 'disabled' }); log(`You turned the skill "${x.name}" ${req.params.action}`, p); break;
      case 'assign': SK.change(s, x.name, { assignments: { roles: rolesIn(b.roles), add: [...agentsIn(b.add, p), ...x.assignments.add.filter((y) => !agentsOf(p).some((a) => a.id === y))], remove: [...agentsIn(b.remove, p), ...x.assignments.remove.filter((y) => !agentsOf(p).some((a) => a.id === y))] } }); break;
      case 'remove': SK.remove(s, x.name); log(`You removed the skill "${x.name}"`, p); break;
      default: stop(404, 'unknown action');
    }
    changed(); return { ok: true };
  }));
  app.post('/api/skills/imports', wrap((req) => { SK.importsOff(!!req.body.off); log(req.body.off ? 'You turned all imported skills off' : 'You turned imported skills back on'); changed(); return { ok: true }; }));
}
module.exports = { skillRoutes };
