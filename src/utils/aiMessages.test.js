/* global process */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMessage, toGeminiRequest, geminiReplyText, aiConfigured, GEMINI_FALLBACK_MODEL } from '../../lib/aiMessages.js';
import { anthropicFailure } from '../../lib/aiErrors.js';
import { translateRecipeToEnglish } from '../../lib/translateRecipe.js';

const CREDIT_BODY = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } });
const json = (status, payload) => new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), { status });
const geminiOk = text => json(200, { candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }, { text }] } }] });
const BODY = {
  model: 'claude-haiku-4-5-20251001',
  max_tokens: 100,
  system: 'Answer in JSON.',
  messages: [
    { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'What is this?' }] },
    { role: 'assistant', content: 'A label.' },
    { role: 'user', content: 'And the calories?' },
  ],
};

// Records every request and answers from the handlers by host.
function fakeFetch({ claude, gemini }) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null, headers: init?.headers });
    if (url.includes('anthropic.com')) return typeof claude === 'function' ? claude() : claude;
    if (url.includes('generativelanguage')) return typeof gemini === 'function' ? gemini() : gemini;
    throw new Error('unexpected ' + url);
  };
  fn.calls = calls;
  return fn;
}

let saved;
beforeEach(() => {
  saved = { a: process.env.ANTHROPIC_API_KEY, g: process.env.GEMINI_API_KEY };
  process.env.ANTHROPIC_API_KEY = 'a-key';
  process.env.GEMINI_API_KEY = 'g-key';
});
afterEach(() => {
  for (const [k, v] of [['ANTHROPIC_API_KEY', saved.a], ['GEMINI_API_KEY', saved.g]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('Claude answering is passed straight through, Gemini untouched', async () => {
  const f = fakeFetch({ claude: json(200, { content: [{ type: 'text', text: 'from claude' }] }), gemini: geminiOk('nope') });
  const r = await createMessage(BODY, { fetchImpl: f });
  assert.equal((await r.json()).content[0].text, 'from claude');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].headers['x-api-key'], 'a-key');
  assert.equal(f.calls[0].body.model, BODY.model);
});

test('out of Claude credit → Gemini answers in Claude\'s shape', async () => {
  const f = fakeFetch({ claude: json(400, CREDIT_BODY), gemini: geminiOk('{"calories": 120}') });
  const r = await createMessage(BODY, { fetchImpl: f });
  assert.equal(r.ok, true);
  const data = await r.json();
  assert.equal(data.content[0].text, '{"calories": 120}', 'thought parts are dropped');
  assert.equal(data.provider, 'gemini');
  assert.equal(data.model, GEMINI_FALLBACK_MODEL);
  assert.match(f.calls[1].url, new RegExp(`${GEMINI_FALLBACK_MODEL}:generateContent\\?key=g-key`));
});

test('Claude overloaded or unreachable also falls back', async () => {
  for (const claude of [json(529, '{}'), json(500, '{}'), () => { throw new Error('ECONNRESET'); }]) {
    const r = await createMessage(BODY, { fetchImpl: fakeFetch({ claude, gemini: geminiOk('ok') }) });
    assert.equal((await r.json()).content[0].text, 'ok');
  }
});

test('both down → Claude\'s own error comes back, so the credits message still shows', async () => {
  const r = await createMessage(BODY, { fetchImpl: fakeFetch({ claude: json(400, CREDIT_BODY), gemini: json(429, '{"error":"quota"}') }) });
  assert.equal(r.status, 400);
  const fail = anthropicFailure(r.status, await r.text());
  assert.equal(fail.body.code, 'ai_credits_exhausted');
});

test('an empty Gemini answer counts as a failure', async () => {
  const empty = json(200, { candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }] });
  const r = await createMessage(BODY, { fetchImpl: fakeFetch({ claude: json(400, CREDIT_BODY), gemini: empty }) });
  assert.equal(r.status, 400);
});

test('Claude throwing with Gemini down rethrows, like the plain fetch did', async () => {
  const f = fakeFetch({ claude: () => { throw new Error('ECONNRESET'); }, gemini: json(500, '{}') });
  await assert.rejects(createMessage(BODY, { fetchImpl: f }), /ECONNRESET/);
});

test('no Anthropic key → straight to Gemini; no keys → 503 and not configured', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const f = fakeFetch({ claude: json(200, {}), gemini: geminiOk('gemini only') });
  assert.equal((await (await createMessage(BODY, { fetchImpl: f })).json()).content[0].text, 'gemini only');
  assert.equal(f.calls.length, 1);
  assert.equal(aiConfigured(), true);
  delete process.env.GEMINI_API_KEY;
  assert.equal(aiConfigured(), false);
  const r = await createMessage(BODY, { fetchImpl: fakeFetch({}) });
  assert.equal(r.status, 503);
  assert.equal(r.ok, false);
});

test('the request is converted for Gemini: system, images, roles, output room', async () => {
  const g = await toGeminiRequest(BODY);
  assert.deepEqual(g.systemInstruction, { parts: [{ text: 'Answer in JSON.' }] });
  assert.deepEqual(g.contents.map(c => c.role), ['user', 'model', 'user']);
  assert.deepEqual(g.contents[0].parts[0], { inline_data: { mime_type: 'image/png', data: 'AAAA' } });
  assert.deepEqual(g.contents[0].parts[1], { text: 'What is this?' });
  assert.equal(g.generationConfig.maxOutputTokens, 4096, 'a 100-token Claude budget is not enough for Gemini');
  assert.equal((await toGeminiRequest({ ...BODY, max_tokens: 8000 })).generationConfig.maxOutputTokens, 16000);
  const sys = await toGeminiRequest({ messages: [{ role: 'user', content: 'hi' }], system: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }] });
  assert.equal(sys.systemInstruction.parts[0].text, 'A\n\nB');
  assert.equal((await toGeminiRequest({ messages: [{ role: 'user', content: 'hi' }] })).systemInstruction, undefined);
});

test('a URL image is fetched and sent inline', async () => {
  const f = async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
  const g = await toGeminiRequest({ messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://x/y.jpg' } }] }] }, { fetchImpl: f });
  assert.deepEqual(g.contents[0].parts[0], { inline_data: { mime_type: 'image/jpeg', data: 'AQID' } });
});

test('geminiReplyText joins answer parts and skips thoughts', () => {
  assert.equal(geminiReplyText({ candidates: [{ content: { parts: [{ text: 'a', thought: true }, { text: 'b' }, { text: 'c' }] } }] }), 'bc');
  assert.equal(geminiReplyText({}), '');
});

test('recipe translation works end to end through the Gemini fallback', async () => {
  const recipe = { title: 'Tortilla', ingredients: [{ quantity: '4', measurement: '', ingredient: 'huevos' }], instructions: 'Bate los huevos.' };
  const reply = '```json\n{"title":"Spanish Omelette","description":"","ingredients":[{"quantity":"4","measurement":"","ingredient":"eggs"}],"instructions":"Beat the eggs."}\n```';
  const out = await translateRecipeToEnglish(recipe, { fetchImpl: fakeFetch({ claude: json(400, CREDIT_BODY), gemini: geminiOk(reply) }) });
  assert.equal(out.title, 'Spanish Omelette');
  assert.equal(out.ingredients[0].ingredient, 'eggs');
  assert.equal(out.translatedFrom, 'es');
});
