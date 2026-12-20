// Q15: the server's files need each other in circles, and the dashboard's share their names, so a forgotten import shows only when
// its line runs. This finds it at once: every name a file uses is declared, every import exists, and no git work is called bare.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const ROOT = path.join(__dirname, '..'); const parse = (src) => acorn.parse(src, { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true, locations: true });
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'); const libs = fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`);
const NODE = [...Object.getOwnPropertyNames(globalThis), 'require', 'module', 'exports', '__dirname', '__filename', 'arguments'];
const PAGE = 'window document location history localStorage sessionStorage matchMedia innerWidth innerHeight alert confirm prompt Element Node Notification ResizeObserver Terminal FitAddon CSS requestAnimationFrame KeelRank KeelChat KeelChatMd KeelCrew KeelCrewUI'.split(' ');
const kids = (n) => Object.entries(n).filter(([k]) => k !== 'type' && k !== 'loc').flatMap(([, v]) => v).filter((x) => x && typeof x.type === 'string');
function names(p) { // what a pattern declares
  if (!p) return []; if (p.type === 'Identifier') return [p.name]; if (p.type === 'ObjectPattern') return p.properties.flatMap((x) => names(x.value || x.argument)); if (p.type === 'ArrayPattern') return p.elements.flatMap(names);
  return p.type === 'AssignmentPattern' ? names(p.left) : p.type === 'RestElement' ? names(p.argument) : [];
}
const declared = (n) => (n && n.type === 'VariableDeclaration' ? n.declarations.flatMap((d) => names(d.id)) : n && /^(Function|Class)Declaration$/.test(n.type) && n.id ? [n.id.name] : []);
function scope(n) {
  const body = n.type === 'SwitchStatement' ? n.cases.flatMap((c) => c.consequent) : Array.isArray(n.body) ? n.body : [];
  return new Set([...body.flatMap(declared), ...(n.params || []).flatMap(names), ...(n.id && /Expression$/.test(n.type) ? [n.id.name] : []), ...declared(n.init), ...declared(n.left), ...(n.type === 'CatchClause' ? names(n.param) : [])]);
}
// The names used in this code that nothing declares.
function unknown(ast, known) {
  const out = []; const all = new Set(known);
  (function walk(n, scopes, parent) {
    if (n.type === 'Identifier') { if (!all.has(n.name) && !scopes.some((s) => s.has(n.name))) out.push(`${n.name} (line ${n.loc.start.line})`); return; }
    const inner = /^(Program|BlockStatement|StaticBlock|SwitchStatement|CatchClause|For\w*Statement|Function\w+|ArrowFunctionExpression|ClassExpression)$/.test(n.type) ? [...scopes, scope(n)] : scopes;
    for (const k of kids(n)) {
      if (n.type === 'MemberExpression' && k === n.property && !n.computed) continue;
      if (/^(Property|MethodDefinition|PropertyDefinition)$/.test(n.type) && k === n.key && !n.computed && n.value !== k) continue;
      if (/^(Labeled|Break|Continue)Statement$/.test(n.type) && k === n.label) continue;
      walk(k, inner, n);
    }
  }(ast, []));
  return out;
}

test('Q15: every name is declared where it is used, in the server, the programs and the page', () => {
  for (const f of ['server.js', ...libs, ...fs.readdirSync(path.join(ROOT, 'bin')).filter((x) => /^#!.*node/.test(read(`bin/${x}`))).map((x) => `bin/${x}`)]) assert.deepEqual(unknown(parse(read(f)), [...NODE, ...PAGE, 'self']), [], f);
  const page = fs.readdirSync(path.join(ROOT, 'public')).filter((f) => /^app.*\.js$/.test(f)).map((f) => read(`public/${f}`)).join('\n'); assert.deepEqual(unknown(parse(page), [...NODE, ...PAGE]), []);
  assert.deepEqual(unknown(parse('const { a } = require("./x"); function f() { a(); inTurn(1); return { b: 1, c }; }'), NODE), ['inTurn (line 1)', 'c (line 1)'], 'and the check itself works');
});
test('Q15: what a file imports from another is there', () => {
  // The server's own files start things when they load, so those are read; the others are loaded.
  const exported = {}; const exportsOf = (f) => exported[f] || (exported[f] = !/server-/.test(f) ? new Set(Object.keys(require(path.join(ROOT, f)))) : new Set(parse(read(f)).body.map((n) => n.expression).filter((e) => e && e.type === 'AssignmentExpression' && e.left.type === 'MemberExpression' && e.left.object.name === 'module' && e.right.type === 'ObjectExpression').flatMap((e) => e.right.properties.map((p) => p.key.name)))); let n = 0;
  for (const f of ['server.js', ...libs]) for (const d of parse(read(f)).body.filter((x) => x.type === 'VariableDeclaration').flatMap((x) => x.declarations)) {
    const i = d.init; if (d.id.type !== 'ObjectPattern' || !i || i.type !== 'CallExpression' || i.callee.name !== 'require' || !/^\.\.?\//.test(i.arguments[0].value || '')) continue;
    const to = path.posix.join(path.posix.dirname(f), i.arguments[0].value).replace(/(\.js)?$/, '.js'); for (const p of d.id.properties) { n++; assert.ok(exportsOf(to).has(p.key.name), `${f} imports ${p.key.name} from ${to}, which doesn't export it`); }
  }
  assert.ok(n > 500, `${n} imports`);
});
test('P8: git work is never called bare: that does nothing, and is always true', () => {
  const made = new Set(); const files = ['server.js', ...libs].map((f) => [f, parse(read(f))]); const each = (n, fn, parent) => { fn(n, parent); for (const k of kids(n)) each(k, fn, n); };
  for (const [, ast] of files) each(ast, (n) => { if (n.type === 'FunctionDeclaration' && n.generator) made.add(n.id.name); }); assert.ok(made.size > 10, [...made].join());
  for (const [f, ast] of files) each(ast, (n, parent) => {
    if (n.type !== 'CallExpression' || !made.has(n.callee.name || (n.callee.property && n.callee.object.name === 'G' && n.callee.property.name))) return;
    const ok = parent.type === 'YieldExpression' && parent.delegate || (parent.type === 'CallExpression' && parent.arguments.includes(n) && /^(now|later|runs?|work|pinned)$/i.test(parent.callee.name || (parent.callee.property || {}).name || '')) || (parent.type === 'ArrowFunctionExpression' && parent.body === n);
    assert.ok(ok, `${f}:${n.loc.start.line} calls ${n.callee.name || n.callee.property.name} bare`);
  });
});
