// Getting a skill from outside (docs/design-role-skills.md, Import). What you typed becomes a GitHub repository; git
// fetches it into a bare folder in Keelfleet's own data folder and the files are read from there as data. Nothing is
// checked out, no hook, filter or install script runs, links are refused, and your git settings and logins stay out of it.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const S = require('./skills');

const MAX_REPO_MB = 200; const MAX_LISTED = 200;
// "owner/repo", "owner/repo/skill", a skills.sh or GitHub link, "npx skills add owner/repo --skill x", or a folder.
function parseRef(text) {
  let t = String(text || '').trim(); if (!t) return { error: 'Give a name like owner/repo, a GitHub link, or a folder.' };
  if (t.length > 500 || /[\0-\x1f]/.test(t)) return { error: "I can't read that." };
  let skill = null; const add = /^(?:npx\s+(?:-y\s+)?)?skills\s+add\s+(\S+)(?:\s+(?:--skill|-s)\s+(\S+))?\s*$/.exec(t); if (add) { t = add[1]; skill = add[2] || null; }
  if (/^(?:~?\/|~$|\.\.?\/)/.test(t)) return { kind: 'folder', path: t, ref: t };
  const NAME = /^(?!\.{1,2}$)[\w.-]{1,100}$/; let parts; let ref = null; let dir = '';
  if (/^https?:\/\//i.test(t)) {
    let u; try { u = new URL(t); } catch { return { error: "That link isn't complete." }; }
    const host = u.hostname.toLowerCase().replace(/^www\./, ''); if (u.protocol !== 'https:' || u.username || u.password || u.port) return { error: 'Use a plain https link.' };
    if (!['github.com', 'skills.sh'].includes(host)) return { error: 'Links can be from github.com or skills.sh. Download anything else yourself and import the folder.' };
    let bits; try { bits = u.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { return { error: "I can't read that link." }; }
    parts = bits.slice(0, 2);
    if (host === 'skills.sh') skill = skill || bits[2] || null; else if (['tree', 'blob'].includes(bits[2])) { ref = bits[3] || null; dir = bits.slice(4).join('/').replace(/(?:^|\/)SKILL\.md$/i, ''); }
  } else { const bits = t.split('/'); parts = bits.slice(0, 2); if (bits.length > 3) return { error: 'Use owner/repo, owner/repo/skill, or a GitHub link.' }; skill = skill || bits[2] || null; }
  const owner = parts[0]; const repo = (parts[1] || '').replace(/\.git$/, '');
  if (!NAME.test(owner || '') || !NAME.test(repo)) return { error: 'Use owner/repo, owner/repo/skill, a GitHub link, or a folder.' };
  if (ref && !/^[\w][\w./-]{0,200}$/.test(ref) || (ref && ref.includes('..')) || dir.split('/').includes('..') || (skill && !NAME.test(skill))) return { error: "I can't read that link." };
  return { kind: 'github', owner, repo, branch: ref, dir, skill, ref: `${owner}/${repo}${skill ? `/${skill}` : dir ? `/${dir}` : ''}` };
}

const git = (args, { cwd, timeout = 90000, encoding = 'utf8', env = {} } = {}) => new Promise((resolve, reject) => {
  execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'protocol.ext.allow=never', '-c', 'core.fsmonitor=false', ...args], {
    cwd, timeout, encoding, maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL',
    env: { PATH: process.env.PATH, HOME: '/nonexistent', LANG: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', GIT_LFS_SKIP_SMUDGE: '1', ...Object.fromEntries(['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'SSL_CERT_FILE', 'GIT_SSL_CAINFO'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])), ...env },
  }, (err, out, errOut) => (err ? reject(new Error(err.killed ? 'It took too long.' : String(errOut || err.message).trim().split('\n').pop().slice(0, 300))) : resolve(out)));
});
const sizeOf = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => { const p = path.join(dir, e.name); try { return n + (e.isDirectory() ? sizeOf(p) : fs.statSync(p).size); } catch { return n; } }, 0);

// Fetch the repository and list its skills: { commit, url, license, skills: [{ path, name, description, error? }] }.
async function fetchRepo(src, dir, { base = 'https://github.com' } = {}) {
  const url = `${base}/${src.owner}/${src.repo}`; fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let big = false; const watch = setInterval(() => { try { if (sizeOf(dir) > MAX_REPO_MB * 1024 * 1024) { big = true; fs.rmSync(dir, { recursive: true, force: true }); } } catch { /* being written */ } }, 1000);
  try {
    await git(['init', '-q', '--bare', dir]);
    await git(['-C', dir, 'fetch', '-q', '--depth', '1', '--no-tags', '--no-recurse-submodules', url, src.branch || 'HEAD']);
    const commit = (await git(['-C', dir, 'rev-parse', 'FETCH_HEAD^{commit}'])).trim(); const tree = await listTree(dir, commit);
    let roots = tree.filter((f) => /(?:^|\/)SKILL\.md$/.test(f.path)).map((f) => f.path.replace(/\/?SKILL\.md$/, ''));
    if (src.dir) roots = roots.filter((r) => r === src.dir || r.startsWith(`${src.dir}/`));
    const skills = [];
    for (const r of roots.slice(0, MAX_LISTED)) { try { const md = S.parse(await git(['-C', dir, 'cat-file', 'blob', `${commit}:${r ? `${r}/` : ''}SKILL.md`])); skills.push({ path: r, name: String(md.meta.name || path.posix.basename(r) || src.repo).slice(0, 100), description: String(md.meta.description || '').replace(/\s+/g, ' ').slice(0, 300) }); } catch { /* unreadable: left out */ } }
    const wanted = src.skill ? skills.filter((s) => s.name === src.skill || path.posix.basename(s.path) === src.skill) : skills;
    if (!wanted.length) throw new Error(src.skill ? `There is no skill "${src.skill}" in ${src.owner}/${src.repo}.` : 'There is no SKILL.md in it.');
    const lic = tree.find((f) => /^(?:LICEN[CS]E|COPYING)(?:\.\w+)?$/i.test(f.path)); const license = lic ? licenseName(await git(['-C', dir, 'cat-file', 'blob', lic.oid])) : null;
    return { commit, url, license, skills: wanted };
  } catch (e) { if (big) throw new Error(`The repository is bigger than ${MAX_REPO_MB} MB. Download the folder you want yourself, and import that.`); fs.rmSync(dir, { recursive: true, force: true }); throw e; } finally { clearInterval(watch); }
}
async function listTree(dir, commit, sub = '') {
  const out = await git(['-C', dir, 'ls-tree', '-r', '-l', '-z', '--full-tree', commit, ...(sub ? ['--', `${sub}/`] : [])]);
  return out.split('\0').filter(Boolean).map((l) => { const m = /^(\d+) (\w+) ([0-9a-f]+)\s+(-|\d+)\t([\s\S]*)$/.exec(l); return { mode: m[1], type: m[2], oid: m[3], size: Number(m[4]) || 0, path: m[5] }; });
}
// One skill's files, as data. A skill at the top of a repository takes SKILL.md and the usual folders, not the project.
async function readSkill(dir, commit, sub) {
  let list = await listTree(dir, commit, sub); const strip = sub ? `${sub}/` : '';
  if (!sub) list = list.filter((f) => /^(?:SKILL\.md|LICEN[CS]E[^/]*)$|^(?:scripts|references|assets|agents)\//.test(f.path));
  const odd = list.find((f) => f.type !== 'blob' || f.mode === '120000'); if (odd) throw new Error(`"${odd.path}" is a link or another repository. Those aren't allowed in a skill.`);
  if (list.length > 100 || list.reduce((n, f) => n + f.size, 0) > 1024 * 1024) throw new Error('A skill can have at most 100 files and 1024 KB.');
  const files = []; for (const f of list) files.push({ path: f.path.slice(strip.length), data: (await git(['-C', dir, 'cat-file', 'blob', f.oid], { encoding: 'buffer' })).toString('base64') });
  const c = S.check(files); if (c.error) throw new Error(c.error); return files;
}
const licenseName = (t) => (/Apache License/i.test(t) ? 'Apache-2.0' : /\bMIT License\b|Permission is hereby granted, free of charge/i.test(t) ? 'MIT' : /Mozilla Public License/i.test(t) ? 'MPL-2.0' : /GNU (?:AFFERO )?GENERAL PUBLIC/i.test(t) ? 'GPL' : /Redistribution and use in source and binary/i.test(t) ? 'BSD' : 'a license Keelfleet does not recognise');
module.exports = { parseRef, fetchRepo, readSkill, licenseName };
