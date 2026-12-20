// Chat history per agent: the newest events in memory, and every event appended to a private file
// (<logs>/<agentId>.chat.jsonl, mode 0600) so the chat survives restarts. An update to an event (a permission
// that was answered) is appended with the same id; reading the file keeps the newest copy of each.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEEP = 500; // events kept per agent
const MAX_FILE = 2 * 1024 * 1024; // the file is rewritten from memory past this size (P6)

function createChatLog(dir, { keep = KEEP, maxFile = MAX_FILE, now = Date.now } = {}) {
  const cache = new Map(); // agentId -> events, oldest first
  // P01: what is kept is at most half of maxFile, so after a rewrite there is room for as much again before the next one.
  const sizes = new Map(); const room = maxFile / 2; const weigh = (e) => Buffer.byteLength(JSON.stringify(e)) + 1;
  const trim = (list) => { let n = 0; let i = list.length; while (i > 0 && list.length - i < keep) { n += weigh(list[i - 1]); if (n > room && i < list.length) break; i--; } if (i > 0) list.splice(0, i); return list; }; // the newest one always stays
  const file = (agentId) => path.join(dir, `${agentId}.chat.jsonl`);
  const safeId = (agentId) => /^[a-f0-9]+$/.test(String(agentId));

  function load(agentId) {
    if (cache.has(agentId)) return cache.get(agentId);
    const list = [];
    if (safeId(agentId)) {
      let text = '';
      try { text = fs.readFileSync(file(agentId), 'utf8'); } catch { /* no history yet */ }
      sizes.set(agentId, Buffer.byteLength(text));
      const byId = new Map();
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let e; try { e = JSON.parse(line); } catch { continue; } // a torn last line after a crash
        if (!e || !e.id) continue;
        if (byId.has(e.id)) list[byId.get(e.id)] = e; else { byId.set(e.id, list.length); list.push(e); }
      }
    }
    const kept = trim(list);
    cache.set(agentId, kept);
    return kept;
  }
  function write(agentId, e) {
    if (!safeId(agentId)) return;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const line = `${JSON.stringify(e)}\n`;
      let size = (sizes.get(agentId) || 0) + Buffer.byteLength(line);
      if (size > maxFile) {
        const all = trim(cache.get(agentId)).map((x) => JSON.stringify(x)).join('\n') + '\n';
        fs.rmSync(`${file(agentId)}.tmp`, { force: true }); // left by a crash: it would keep its old permissions
        fs.writeFileSync(`${file(agentId)}.tmp`, all, { mode: 0o600 }); fs.renameSync(`${file(agentId)}.tmp`, file(agentId)); // a crash leaves one whole file
        size = Buffer.byteLength(all);
      } else fs.appendFileSync(file(agentId), line, { mode: 0o600 });
      sizes.set(agentId, size);
    } catch { /* a full disk must not stop the server; the chat still works from memory */ }
  }
  return {
    get: (agentId) => load(agentId).slice(),
    append(agentId, event) {
      const list = load(agentId);
      const e = { id: crypto.randomBytes(5).toString('hex'), at: now(), ...event };
      list.push(e);
      if (list.length > keep) list.splice(0, list.length - keep);
      write(agentId, e);
      return e;
    },
    update(agentId, eventId, patch) {
      const list = load(agentId);
      const i = list.findIndex((x) => x.id === eventId);
      if (i < 0) return null;
      list[i] = { ...list[i], ...patch };
      write(agentId, list[i]);
      return list[i];
    },
    forget(agentId) {
      cache.delete(agentId); sizes.delete(agentId);
      if (safeId(agentId)) for (const f of [file(agentId), `${file(agentId)}.tmp`]) fs.rmSync(f, { force: true });
    },
  };
}

module.exports = { createChatLog, KEEP };
