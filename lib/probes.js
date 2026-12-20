// Probe scripts: the extra scripts the Critic and QA write in their scratch folder to attack a change (I2, docs/cost.md).
// Which ones a command runs, and how many a check may run. Pure: plain data in, plain data out.
const path = require('path');
const { parse } = require('./shellparse');

const RUNS = /^(node|nodejs|deno|bun|tsx|ts-node|python[\d.]*|ruby|perl|php|sh|bash|zsh)$/;
const CODE = /\.([mc]?[jt]s|py|rb|pl|php|sh)$/;
// A word with the variables that are known filled in; what isn't known stays as it is.
const fill = (text, env) => String(text).replace(/\$\{(\w+)\}|\$(\w+)/g, (m, a, b) => (Object.hasOwn(env, a || b) ? env[a || b] : m));

// The scripts in the scratch folder that a command runs: ["/…/tmp/qa/probe.mjs"]. ctx: { cwd, scratch, env }.
function probesIn(command, ctx) {
  const r = parse(command); if (!r.ok || !ctx.scratch) return [];
  const env = { ...ctx.env }; let here = ctx.cwd; const out = [];
  for (const c of r.commands) {
    if (!c.words.length) { for (const a of c.assigns) env[a.name] = fill(a.value.text, env); continue; }
    const words = c.words.map((w) => fill(w.text, env)); while (words.length > 1 && /^(rtk|proxy|test|time|env|nohup|command|timeout)$|^\d+[smh]?$/.test(words[0]) && !CODE.test(words[0])) words.shift();
    if (words[0] === 'cd' && words[1]) { here = path.resolve(here, words[1]); continue; }
    if (!RUNS.test(path.basename(words[0]))) continue;
    for (const w of words.slice(1)) {
      if (w.startsWith('-') || !CODE.test(w)) continue;
      const f = path.resolve(here, w); if (f.startsWith(ctx.scratch + path.sep) && !out.includes(f)) out.push(f);
      if (!words.includes('--test')) break; // the rest are the script's own arguments
    }
  }
  return out;
}
// Counts what a command runs towards a check. ask: { limit, ran: [file] }. Returns the scripts that are over the limit.
function count(ask, files) {
  ask.ran = ask.ran || []; for (const f of files) if (!ask.ran.includes(f)) ask.ran.push(f);
  return ask.limit == null ? [] : files.filter((f) => ask.ran.indexOf(f) >= ask.limit);
}
// J4: how often probes ran for a check: two runs, and a final one. A command counts once, however many scripts it runs.
// The CLI says what it is going to run, and then asks: the same command, counted the first time.
const MAX_RUNS = 3;
function countRun(ask, command, said) {
  if (!said && ask.said === command) { ask.said = undefined; return ask.runs; }
  ask.runs = (ask.runs || 0) + 1; ask.said = said ? command : undefined; return ask.runs;
}
function uncount(ask) { ask.runs = Math.max(0, (ask.runs || 1) - 1); ask.said = undefined; }
// A script in the scratch folder that a command edits in place (sed -i, perl -i), or null.
function patches(command, ctx) {
  const r = parse(command); if (!r.ok || !ctx.scratch) return null; const env = { ...ctx.env };
  for (const c of r.commands) {
    if (!c.words.length) { for (const a of c.assigns) env[a.name] = fill(a.value.text, env); continue; }
    const words = c.words.map((w) => fill(w.text, env)); if (!/^(g?sed|perl|ruby)$/.test(path.basename(words[0])) || !words.some((w) => /^-[a-zA-Z]*i/.test(w))) continue;
    const f = words.slice(1).find((w) => CODE.test(w) && path.resolve(ctx.cwd, w).startsWith(ctx.scratch + path.sep)); if (f) return path.resolve(ctx.cwd, f);
  }
  return null;
}
module.exports = { probesIn, count, countRun, uncount, patches, MAX_RUNS };
