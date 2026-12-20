// Model per agent. Keelfleet never stores API keys: each model runs through an agent CLI that signs in on
// its own (Claude Code, Codex, Gemini CLI) or reads keys from your shell environment (OpenCode, for
// any other provider). Keelfleet only passes the model name on the CLI's command line.
// Shared by the browser (served as /models.js, window.KeelfleetModels) and the server and tests (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetModels = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // Suggestions only: any model name the CLI accepts can be typed in.
  const PROVIDERS = [
    { key: 'anthropic', label: 'Anthropic', engine: 'claude', models: ['opus', 'sonnet', 'haiku'], auth: 'Uses your Claude Code sign-in.' },
    { key: 'openai', label: 'OpenAI', engine: 'codex', models: ['gpt-5-codex', 'gpt-5', 'o3'], auth: 'Uses your Codex sign-in.' },
    { key: 'google', label: 'Google', engine: 'gemini', models: ['gemini-2.5-pro', 'gemini-2.5-flash'], auth: 'Uses your Gemini CLI sign-in.' },
    { key: 'cohere', label: 'Cohere', engine: 'opencode', models: ['cohere/command-a-03-2025', 'cohere/command-r-plus'], auth: 'OpenCode reads COHERE_API_KEY from your shell (add the name in Team settings), or run `opencode auth login`.' },
    { key: 'aleph-alpha', label: 'Aleph Alpha', engine: 'opencode', models: ['aleph-alpha/pharia-1-llm-7b-control'], auth: 'Add Aleph Alpha as a provider in your OpenCode config; OpenCode holds the key.' },
    { key: 'huggingface', label: 'Hugging Face', engine: 'opencode', models: ['huggingface/Qwen/Qwen3-Coder-480B-A35B-Instruct', 'huggingface/meta-llama/Llama-3.3-70B-Instruct'], auth: 'OpenCode reads HF_TOKEN from your shell (add the name in Team settings), or run `opencode auth login`.' },
  ];
  // Letters, digits and . _ - / : @ only, so a model name can never change the command it is put in.
  const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/:@]{0,119}$/;
  const cleanModel = (m) => String(m == null ? '' : m).trim();
  // '' = the CLI's own default. Returns an error message, or null when fine.
  function checkModel(model) {
    const m = cleanModel(model);
    if (!m) return null;
    return MODEL_RE.test(m) ? null : 'A model name can only contain letters, digits and . _ - / : @ (up to 120 characters).';
  }
  const providersFor = (engine) => PROVIDERS.filter((p) => p.engine === engine);
  const providerOf = (key) => PROVIDERS.find((p) => p.key === key) || null;
  // Which provider a model belongs to on an engine (for display); null when unknown.
  function guessProvider(engine, model) {
    const m = cleanModel(model).toLowerCase();
    const list = providersFor(engine);
    if (!m) return list[0] || null;
    return list.find((p) => p.models.some((x) => x.toLowerCase() === m) || m.startsWith(`${p.key}/`)) || list[0] || null;
  }
  // The short text an agent card shows, e.g. "sonnet" or "Default model".
  const modelLabel = (model) => cleanModel(model) || 'Default model';

  // ---------- model and effort by role (E3, E4) ----------
  // Work that decides gets the top model; building, testing and ordinary reviews a middle one; small mechanical work the
  // small one. Aliases, so they follow the newest model of each kind. Codex and OpenCode have no such aliases:
  // they keep their CLI's own model unless you pick one, or set "roleModels" for them in engines.json.
  const ROLE_MODELS = { claude: { top: 'opus', mid: 'sonnet', small: 'haiku' }, gemini: { top: 'pro', mid: 'flash', small: 'flash-lite' } };
  const CLI_DEFAULT = 'default'; // an agent's model setting that means: the CLI's own, whatever the role
  // A code reviewer reads most work on the middle model, and the top one only where it pays (F3): high-risk work, and a
  // second look after a FAIL. step: 'hard' says which of the two this is.
  // The Captain plans, slices and decides on the top model; routine coordination (step: 'routine') runs on the middle one (H3).
  const tierOf = (a, step = null) => (a.roleKey === 'reviewer' && a.level !== 'manager' ? (step === 'hard' ? 'top' : 'mid') : step === 'routine' && a.roleKey === 'manager' ? 'mid' : a.level === 'manager' || ['manager', 'product'].includes(a.roleKey) ? 'top' : a.level === 'junior' || a.roleKey === 'junior' ? 'small' : 'mid');
  // The model an agent runs on, and who chose it: 'you', 'role' or 'cli' ('' = the CLI decides).
  function modelFor(a, roleModels = ROLE_MODELS[a.engine], step = null) {
    const m = cleanModel(a.model);
    if (m && m !== CLI_DEFAULT) return { model: m, from: 'you' };
    const r = !m && roleModels && cleanModel(roleModels[tierOf(a, step)]);
    return r && !checkModel(r) ? { model: r, from: 'role' } : { model: '', from: 'cli' };
  }
  // Which of two models costs less to ask: 0 small, 1 middle, 2 top (and any Keelfleet doesn't know).
  const costRank = (model) => (/haiku|flash-lite|\bmini\b|-mini|nano/i.test(model || '') ? 0 : /sonnet|flash/i.test(model || '') ? 1 : 2);
  // The model that answers a permission request for an agent: its own, but never a dearer one than its engine's
  // middle model (unless you picked that model for it yourself).
  function askModelFor(a, roleModels = ROLE_MODELS[a.engine]) {
    const own = modelFor(a, roleModels); const mid = roleModels && cleanModel(roleModels.mid);
    return own.from !== 'you' && mid && !checkModel(mid) && costRank(own.model) > costRank(mid) ? mid : own.model;
  }
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  const checkEffort = (e) => (!e || e === CLI_DEFAULT || EFFORTS.includes(e) ? null : `Effort must be one of: ${EFFORTS.join(', ')}.`);
  // How hard it thinks: the task's own setting first (the Captain raises it for a hard one), then yours, then the role's.
  function effortFor(a, task = null, step = null) {
    if (task && EFFORTS.includes(task.effort)) return { effort: task.effort, from: 'task' };
    if (a.effort === CLI_DEFAULT) return { effort: '', from: 'cli' };
    if (EFFORTS.includes(a.effort)) return { effort: a.effort, from: 'you' };
    const r = step === 'routine' && a.roleKey === 'manager' ? 'medium' : a.level === 'manager' || ['manager', 'product', 'reviewer'].includes(a.roleKey) ? 'high' : ['developer', 'qa', 'junior'].includes(a.roleKey) || a.level === 'junior' ? 'low' : 'medium';
    return { effort: r, from: 'role' };
  }

  return { PROVIDERS, MODEL_RE, checkModel, cleanModel, providersFor, providerOf, guessProvider, modelLabel, ROLE_MODELS, CLI_DEFAULT, tierOf, modelFor, costRank, askModelFor, EFFORTS, checkEffort, effortFor };
}));
