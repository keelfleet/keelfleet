// Unit tests for model per agent (lib/models.js, and the model flag in lib/engines.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const M = require('../lib/models');
const E = require('../lib/engines');

test('model names: letters, digits and . _ - / : @ only, so they cannot change the command', () => {
  for (const ok of ['', 'sonnet', 'claude-sonnet-4-5', 'gpt-5-codex', 'gemini-2.5-pro', 'cohere/command-r-plus', 'huggingface/Qwen/Qwen3-Coder-480B-A35B-Instruct', 'model:latest', 'x@v1']) assert.equal(M.checkModel(ok), null, ok);
  for (const bad of ['a b', 'x;rm -rf /', '$(id)', '`id`', "o'neil", 'a|b', '-rf', 'x'.repeat(121), 'a\nb']) assert.ok(M.checkModel(bad), `refused: ${JSON.stringify(bad)}`);
  assert.equal(M.cleanModel('  opus '), 'opus');
  assert.equal(M.modelLabel(''), 'Default model'); assert.equal(M.modelLabel('haiku'), 'haiku');
});

test('providers: Anthropic, OpenAI, Cohere, Aleph Alpha and Hugging Face each map to an engine, with no key fields', () => {
  const keys = M.PROVIDERS.map((p) => p.key);
  for (const k of ['anthropic', 'openai', 'cohere', 'aleph-alpha', 'huggingface']) assert.ok(keys.includes(k), k);
  assert.deepEqual(M.providersFor('claude').map((p) => p.key), ['anthropic']);
  assert.deepEqual(M.providersFor('opencode').map((p) => p.key), ['cohere', 'aleph-alpha', 'huggingface']);
  for (const p of M.PROVIDERS) {
    assert.ok(p.models.length && p.models.every((m) => M.checkModel(m) === null), `${p.key} suggestions are valid model names`);
    assert.ok(!Object.keys(p).some((k) => k !== 'key' && /key|token|secret|password/i.test(k)), `${p.key} has no credential field`);
  }
  assert.equal(M.guessProvider('opencode', 'huggingface/meta-llama/Llama-3.3-70B-Instruct').key, 'huggingface');
  assert.equal(M.guessProvider('opencode', 'cohere/anything').key, 'cohere');
  assert.equal(M.guessProvider('codex', '').key, 'openai');
  assert.equal(M.guessProvider('shell', 'x'), null);
});

test('spawning passes the selected model with the engine\'s own flag, quoted', () => {
  const en = E.loadEngines('/nonexistent-dir');
  const cmd = (engine, model) => E.commandFor(en[engine], { resume: false, ctx: { keelfleetDir: '/p/.keelfleet', model } });
  assert.match(cmd('claude', 'opus'), / --model 'opus'$/);
  assert.match(cmd('gemini', 'gemini-2.5-flash'), /^gemini .* --model 'gemini-2.5-flash'$/);
  assert.equal(cmd('opencode', 'cohere/command-r-plus'), "opencode --model 'cohere/command-r-plus'");
  assert.doesNotMatch(cmd('claude', ''), /--model/, 'no model: the CLI default');
  assert.doesNotMatch(cmd('claude', 'x; rm -rf ~'), /--model|rm -rf/, 'an invalid name is never passed');
  assert.equal(E.commandFor(en.shell, { resume: false, ctx: { model: 'opus' } }), en.shell.start, 'engines without a model flag ignore it');
  assert.match(E.commandFor(en.claude, { resume: true, ctx: { keelfleetDir: '/p/.keelfleet', model: 'haiku' } }), /^claude --continue .* --model 'haiku'/, 'resume keeps the model');
});
