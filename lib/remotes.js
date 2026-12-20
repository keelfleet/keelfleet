// Git remotes: which ones a project has, and the web page that opens a pull (or merge) request for a pushed
// branch on GitHub, GitLab or Bitbucket. Credentials in a remote URL are never shown or returned.
// Pure functions, unit-tested in test/remotes.test.js.

// Remove "user:password@" from URLs in any text (git prints the remote URL in its errors).
const redact = (text) => String(text || '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1');

// `git remote -v` output → [{ name, url }] (the fetch URL, credentials removed), in order.
function parseRemotes(out) {
  const seen = new Map();
  for (const line of String(out || '').split('\n')) {
    const m = /^(\S+)\s+(\S.*?)\s+\((fetch|push)\)(?: \[[^\]]*\])?$/.exec(line.trim());
    if (m && (!seen.has(m[1]) || m[3] === 'fetch')) seen.set(m[1], redact(m[2]));
  }
  return [...seen].map(([name, url]) => ({ name, url }));
}

// The web host and repository path of a remote URL, or null for a local path or an unknown shape.
function webRepo(url) {
  const u = redact(url).trim();
  let host, repo;
  let m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::(\d+))?\/(.+)$/i.exec(u);
  if (m) { host = m[1]; repo = m[3]; if (/^https?:/i.test(u) && m[2]) host += `:${m[2]}`; }
  else if ((m = /^(?:[\w.-]+@)?([\w.-]+\.[\w.-]+):(?!\/)(.+)$/.exec(u))) { host = m[1]; repo = m[2]; } // git@github.com:owner/repo.git
  else return null;
  repo = repo.replace(/\.git\/?$/, '').replace(/\/+$/, '');
  if (!repo || !repo.includes('/')) return null;
  if (/^ssh\.github\.com$/i.test(host)) host = 'github.com';
  if (/^altssh\.gitlab\.com$/i.test(host)) host = 'gitlab.com';
  return { host: host.toLowerCase(), repo };
}

const seg = (b) => String(b).split('/').map(encodeURIComponent).join('/');
// The page that opens a pull request from `branch` into `base`, or null when the host isn't one we know.
function compareUrl(url, base, branch) {
  const w = webRepo(url); if (!w || !branch) return null;
  const root = `https://${w.host}/${w.repo}`;
  if (/(^|\.)github\./.test(w.host)) return `${root}/compare/${base ? `${seg(base)}...` : ''}${seg(branch)}?expand=1`;
  if (/(^|\.)gitlab\./.test(w.host)) return `${root}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}${base ? `&merge_request%5Btarget_branch%5D=${encodeURIComponent(base)}` : ''}`;
  if (/(^|\.)bitbucket\./.test(w.host)) return `${root}/pull-requests/new?source=${encodeURIComponent(branch)}${base ? `&dest=${encodeURIComponent(base)}` : ''}`;
  return null;
}

module.exports = { redact, parseRemotes, webRepo, compareUrl };
