// Risk-based review routing. When a task is finished, Keelfleet looks at what changed on the agent's
// branch and gives the task a risk level, which decides who reviews it:
//   low    small docs-only change                               → approved automatically
//   medium anything else that is not high, including tests     → one reviewer
//   large  nothing risky in it, but a lot of it                 → the Captain, then the human, like high
//   high   auth, deletions, config, dependencies, security code → the Captain, then the human
// `hard` says the content itself is risky (H2): only that puts the Critic on its top model, never the size.
// Keelfleet never runs an agent's code to rate it: tests an agent wrote are code, so changing them is
// reviewed by someone (H5). Everything here is plain data in, plain data out, so it is easy to test.

const { LEVELS } = require('./roles');

// "Small" (may be low risk) and "large" (always high risk), in changed lines and files.
const SMALL = { lines: 200, files: 10 };
const LARGE = { lines: 500, files: 25 };

const base = (p) => String(p).split('/').pop();
const segments = (p) => String(p).toLowerCase().split('/').slice(0, -1);
// Words in a path: "src/authMiddleware.js" → src, auth, middleware, js
const words = (p) => String(p).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

const DEPS = /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|requirements[^/]*\.txt|constraints\.txt|pipfile(\.lock)?|poetry\.lock|pyproject\.toml|setup\.py|setup\.cfg|uv\.lock|go\.mod|go\.sum|cargo\.toml|cargo\.lock|gemfile(\.lock)?|[^/]*\.gemspec|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.lockfile|podfile(\.lock)?|package\.(swift|resolved)|mix\.(exs|lock)|[^/]*\.csproj|packages\.config|vcpkg\.json)$/i;
const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs', 'e2e', 'cypress', 'playwright', 'test-harness']);
const TEST_FILE = /(\.(test|spec|e2e)\.[a-z0-9]+$|_test\.(go|py|rb|exs)$|^test_[^/]*\.py$|Tests?\.(java|kt|cs|swift)$)/i;
const DOC_DIRS = new Set(['docs', 'doc', 'documentation']);
const DOC_ASSET = /\.(html?|css|svg|png|jpe?g|gif|webp|avif|ico|bmp|pdf)$/i; // in a docs folder, pages, styles and images are documentation too
const DOC_FILE = /(\.(md|mdx|markdown|rst|adoc|txt)$|^(license|licence|changelog|authors|contributors|contributing|notice|readme)(\.[a-z]+)?$)/i;
const CONFIG_DIRS = new Set(['config', 'configs', 'conf', 'settings', '.github', '.circleci', '.gitlab', '.husky', '.vscode', '.claude', 'deploy', 'deployment', 'infra', 'k8s', 'kubernetes', 'terraform', 'ansible', 'charts']);
const CONFIG_FILE = /(^\.env(\..*)?$|^\.[^/]*rc(\.[a-z]+)?$|^\.(gitignore|gitattributes|dockerignore|npmignore|editorconfig|nvmrc|node-version|tool-versions)$|\.(ya?ml|toml|ini|conf|cfg|properties|tf|tfvars|hcl)$|^(dockerfile|containerfile)(\..*)?$|^docker-compose[^/]*$|^(makefile|procfile|vercel\.json|netlify\.toml|nginx\.conf)$|^(ts|js)config[^/]*\.json$|^settings[^/]*\.json$|\.config\.[cm]?[jt]s$)/i;
const AUTH_WORDS = new Set(['auth', 'authn', 'authz', 'authentication', 'authorization', 'authorize', 'login', 'logout', 'signin', 'signup', 'password', 'passwords', 'passwd', 'oauth', 'oauth2', 'oidc', 'jwt', 'session', 'sessions', 'token', 'tokens', 'credential', 'credentials', 'secret', 'secrets', 'permission', 'permissions', 'acl', 'rbac', 'crypto', 'sso', 'saml', 'csrf', 'cors', 'security', 'keychain']);
// Added lines that delete data or history.
const DESTRUCTIVE = /\brm\s+-[a-z]*(rf|fr)|\b(DROP|TRUNCATE)\s+(TABLE|DATABASE|SCHEMA|INDEX|COLUMN)\b|\bDELETE\s+FROM\b|\bALTER\s+TABLE\b.*\bDROP\b|\.(rmSync|rmdirSync|unlinkSync|rm|rmdir|unlink|deleteMany|drop|dropTable|dropDatabase)\s*\(|shutil\.rmtree|os\.(remove|unlink|rmdir)\s*\(|os\.RemoveAll\(|FileUtils\.rm_rf|git\s+(push\s+[^\n]*--force|reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D)/i;

// Added lines where a mistake is a security hole: running programs or text as code, secrets and signatures, what a page
// may load or who may call it, pages built from raw text, and checks that are switched off.
const SECURITY = /\b(child_process|execSync|execFile(Sync)?|spawnSync|createHmac|createCipheriv|createDecipheriv|timingSafeEqual|bcrypt|argon2|scrypt(Sync)?|pbkdf2(Sync)?|rejectUnauthorized|dangerouslySetInnerHTML|insertAdjacentHTML|Content-Security-Policy|Access-Control-Allow-\w+|Set-Cookie)\b|\beval\s*\(|\bnew Function\s*\(|\.innerHTML\s*[+]?=|\bos\.(system|popen)\s*\(|\bsubprocess\.|\bpickle\.loads?\s*\(|shell\s*=\s*True|\bverify\s*=\s*False/i;
// Config that can't change what the app does: it counts for who approves, not for how hard the review is.
const HARMLESS_CONFIG = /^\.(gitignore|gitattributes|editorconfig|nvmrc|node-version|tool-versions)$/;

// Where a probe script may find what reading misses (I2): auth, deleting data, security, and turning text into money or rows.
// For money and CSV only the code that does it counts, not every file that calls it.
const MONEY_WORDS = new Set(['money', 'currency', 'payment', 'payments', 'billing', 'invoice', 'invoices', 'pricing', 'checkout']);
const DEFINES = String.raw`\b(?:function\*?|const|let|var|def|func|fn|class)\s+`;
const MONEY = new RegExp(`${DEFINES}\\w*(?:(?:parse|to|from|format|round|convert)_?(?:amount|money|price|currency|cents)|(?:amount|money|price|currency)_?(?:from|to|parse))`, 'i');
const CSV = new RegExp(`${DEFINES}\\w*(?:(?:parse|to|from|read|write|import|export|split)_?csv|csv_?(?:parse|from|to|import|export|reader|writer))`, 'i');
function probeAreas(kinds) {
  const run = kinds.filter((f) => ['code', 'config'].includes(f.kind) && f.status !== 'D'); const out = [];
  const add = (area, hit) => { const files = run.filter(hit).map((f) => f.path); if (files.length) out.push({ area, files: files.slice(0, 50) }); };
  add('auth', (f) => touchesAuth(f.path)); add('deleting data', (f) => f.addedText && DESTRUCTIVE.test(f.addedText)); add('security', (f) => f.addedText && SECURITY.test(f.addedText) && !touchesAuth(f.path));
  add('money', (f) => f.kind === 'code' && (words(f.path).some((w) => MONEY_WORDS.has(w)) || (f.addedText && MONEY.test(f.addedText)))); add('CSV', (f) => f.kind === 'code' && (words(f.path).includes('csv') || (f.addedText && CSV.test(f.addedText))));
  return out;
}

// What kind of file this is. First match wins.
function kindOf(p) {
  const b = base(p); const segs = segments(p);
  if (DEPS.test(b)) return 'deps';
  if (TEST_FILE.test(b) || segs.some((s) => TEST_DIRS.has(s))) return 'test';
  // L1: only text and images are documentation; code that lives in a docs/ folder (conf.py, build.js) is code.
  if (DOC_FILE.test(b) || (segs.some((s) => DOC_DIRS.has(s)) && DOC_ASSET.test(b))) return 'doc';
  if (segs.some((s) => CONFIG_DIRS.has(s)) || CONFIG_FILE.test(b)) return 'config';
  return 'code';
}
const touchesAuth = (p) => words(p).some((w) => AUTH_WORDS.has(w));

const list = (paths, n = 3) => paths.slice(0, n).join(', ') + (paths.length > n ? ` +${paths.length - n} more` : '');

// change: null when Keelfleet can't see what changed; otherwise
//   { files: [{ path, status ('A','M','D','R'…), added, deleted, addedText? }] }
// opts.junior: a junior's work is always reviewed, so it is never low.
// Returns { level, reasons: [short phrases], lines, files }, with hard: true when its content is risky, and
// areas: [{ area, files }] where probe scripts may pay (I2).
function assess(change, { junior = false } = {}) {
  if (!change) return { level: 'high', hard: true, reasons: ["Keelfleet couldn't see what changed"], lines: 0, files: 0, areas: [{ area: 'a change Keelfleet could not see', files: [] }] };
  const files = change.files || [];
  const lines = files.reduce((n, f) => n + (f.added || 0) + (f.deleted || 0), 0);
  const out = { lines, files: files.length };
  if (!files.length) return { ...out, level: 'medium', reasons: ['no file changes found'] };

  const kinds = files.map((f) => ({ ...f, kind: kindOf(f.path) }));
  const areas = probeAreas(kinds); if (areas.length) out.areas = areas;
  const high = []; let hard = false; const risky = (text) => { high.push(text); hard = true; };
  const runtime = kinds.filter((f) => f.kind === 'code' || f.kind === 'config');
  const auth = runtime.filter((f) => touchesAuth(f.path)).map((f) => f.path);
  if (auth.length) risky(`touches auth (${list(auth)})`);
  const deleted = kinds.filter((f) => f.status === 'D').map((f) => f.path);
  if (deleted.length) high.push(`deletes ${deleted.length === 1 ? 'a file' : `${deleted.length} files`} (${list(deleted)})`);
  const destructive = runtime.filter((f) => f.addedText && DESTRUCTIVE.test(f.addedText)).map((f) => f.path);
  if (destructive.length) risky(`adds code that deletes data (${list(destructive)})`);
  const security = runtime.filter((f) => f.addedText && SECURITY.test(f.addedText) && !auth.includes(f.path)).map((f) => f.path);
  if (security.length) risky(`security-sensitive code (${list(security)})`);
  const config = kinds.filter((f) => f.kind === 'config').map((f) => f.path);
  if (config.length) (config.every((c) => HARMLESS_CONFIG.test(base(c))) ? (x) => high.push(x) : risky)(`changes config (${list(config)})`);
  const deps = kinds.filter((f) => f.kind === 'deps').map((f) => f.path);
  if (deps.length) risky(`changes dependencies (${list(deps)})`);
  const large = lines > LARGE.lines || files.length > LARGE.files ? [`large change (${lines} lines, ${files.length} files)`] : [];
  if (high.length) return { ...out, level: 'high', reasons: [...high, ...large], ...(hard ? { hard } : {}) };
  if (large.length) return { ...out, level: 'large', reasons: large };

  const docsOnly = kinds.every((f) => f.kind === 'doc');
  const docsOrTests = kinds.every((f) => f.kind === 'doc' || f.kind === 'test');
  const small = lines <= SMALL.lines && files.length <= SMALL.files;
  const what = docsOnly ? 'docs only' : docsOrTests ? 'docs and tests only' : 'code change';
  const size = `${lines} line${lines === 1 ? '' : 's'}`;
  if (!docsOrTests) return { ...out, level: 'medium', reasons: [what, size] };
  if (!docsOnly) return { ...out, level: 'medium', reasons: [what, 'test changes are code, so someone reviews them'] };
  if (!small) return { ...out, level: 'medium', reasons: [what, `not small (${size}, ${files.length} files)`] };
  if (junior) return { ...out, level: 'medium', reasons: [what, 'junior work is always reviewed'] };
  return { ...out, level: 'low', reasons: [what, size] };
}

// Who reviews, for any team size. team: [{ id, name, level, roleKey }] (the author may be in it).
// Returns { stages: [...], reviewerId }. Stages: 'reviewer' (one named reviewer), 'manager' (the Captain),
// 'human'. No stages means approved automatically.
function routeFor(level, author, team, builtBy = []) {
  const others = team.filter((x) => x.id !== (author && author.id) && !builtBy.includes(x.id)); // nobody reviews what they helped build
  if (level === 'low') return { stages: [], reviewerId: null };
  if (level === 'high' || level === 'large') {
    const captain = captainOf(others);
    return { stages: captain ? ['manager', 'human'] : ['human'], reviewerId: null };
  }
  // One reviewer: a tech lead first, then a code reviewer, then the Captain; with nobody else, the human.
  const can = others.filter((x) => LEVELS[x.level] && LEVELS[x.level].canApprove);
  const pick = can.find((x) => x.level === 'lead' && x.roleKey !== 'reviewer') || can.find((x) => x.level === 'lead') || captainOf(can);
  return pick ? { stages: ['reviewer'], reviewerId: pick.id } : { stages: ['human'], reviewerId: null };
}
// The Captain: the engineering manager if there is one, else any manager-level teammate.
const captainOf = (team) => team.find((x) => x.level === 'manager' && x.roleKey === 'manager') || team.find((x) => x.level === 'manager') || null;

// I1: a design or skeleton gets one reviewer, who reads the contract and who owns what: the Critic, else whoever a
// medium change would go to. can(x): able to look at it now.
function designRoute(author, team, can = () => true) {
  const critic = team.find((x) => x.roleKey === 'reviewer' && x.id !== author.id && can(x));
  return critic ? { stages: ['reviewer'], reviewerId: critic.id } : routeFor('medium', author, team);
}

// Who else looks at a finished task (E10): the Critic and QA only for high-risk or large work, or when it failed or was
// sent back before. Anything else gets the one review its route names. team may include the author.
// H8: the finished whole always gets QA's short pass over the app. I1: a design gets one light review and nothing else.
const needsFullPass = (task, level) => level === 'high' || level === 'large' || !!(task && (task.failed || task.reopenedAt));
const extraReviewers = (task, level, team) => (task.design ? [] : team).filter((x) => x.id !== task.agentId && x.id !== task.reviewerId && !(task.builtBy || []).includes(x.id)
  && ((x.roleKey === 'reviewer' && needsFullPass(task, level)) || (x.roleKey === 'qa' && (task.integration || needsFullPass(task, level)))));
// "high risk", "large change"
const levelText = (level) => (level === 'large' ? 'large change' : `${level} risk`);

module.exports = { levelText, needsFullPass, extraReviewers, assess, probeAreas, designRoute, routeFor, captainOf, kindOf, touchesAuth, SMALL, LARGE };
