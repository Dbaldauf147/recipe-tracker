/* global process, Buffer */
// One way for every api/ route to ask an AI model for a reply: Claude first,
// Gemini when Claude can't answer.
//
// Why: in Dec 2026 the Anthropic account ran out of credit and every AI
// feature (recipe generation, photo import, nutrition estimates, …) stopped at
// once. Gemini is already wired up for video reading (lib/videoRecipe.js), so
// it is the fallback here too.
//
// createMessage() takes the same body the routes used to POST to Anthropic's
// /v1/messages and resolves to a fetch Response, so a route changes one line:
//
//   const response = await createMessage({ model, max_tokens, system, messages });
//   if (!response.ok) { … }                        // unchanged
//   const text = (await response.json()).content?.[0]?.text;   // unchanged
//
// - Claude answers → its own Response, untouched.
// - Claude fails (any non-2xx, a network error, or no ANTHROPIC_API_KEY) and
//   Gemini answers → a 200 Response in Claude's shape, with provider: 'gemini'.
// - Both fail → Claude's original failure, unread, so lib/aiErrors.js can still
//   recognise "credit balance is too low" and the routes report it as before.
//   With no Claude response to return, a 503 in Anthropic's error shape.

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

// Same model as lib/videoRecipe.js and api/extract-restaurant.js. It reads
// images as well as text, which the photo routes need.
export const GEMINI_FALLBACK_MODEL = 'gemini-3.6-flash';

/** True when at least one AI provider has a key, so a route can run. */
export function aiConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY);
}

function textOfSystem(system) {
  if (!system) return '';
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) return system.map(b => (typeof b === 'string' ? b : b?.text || '')).filter(Boolean).join('\n\n');
  return '';
}

async function geminiPart(block, fetchImpl) {
  if (typeof block === 'string') return { text: block };
  if (!block || typeof block !== 'object') return null;
  if (block.type === 'text') return block.text ? { text: block.text } : null;
  if ((block.type === 'image' || block.type === 'document') && block.source) {
    const src = block.source;
    if (src.type === 'base64') return { inline_data: { mime_type: src.media_type, data: src.data } };
    if (src.type === 'url' && src.url) {
      // Gemini takes media inline; fetch a URL source and send its bytes.
      try {
        const r = await fetchImpl(src.url);
        if (!r.ok) return null;
        const mime = (r.headers.get('content-type') || '').split(';')[0] || (block.type === 'document' ? 'application/pdf' : 'image/jpeg');
        return { inline_data: { mime_type: mime, data: Buffer.from(await r.arrayBuffer()).toString('base64') } };
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Converts an Anthropic Messages request body to a Gemini generateContent
 * body: system → systemInstruction, assistant → model, images and PDFs →
 * inline_data.
 */
export async function toGeminiRequest(body, { fetchImpl = fetch } = {}) {
  const contents = [];
  for (const msg of body.messages || []) {
    const blocks = typeof msg.content === 'string' ? [msg.content] : (msg.content || []);
    const parts = (await Promise.all(blocks.map(b => geminiPart(b, fetchImpl)))).filter(Boolean);
    if (parts.length) contents.push({ role: msg.role === 'assistant' ? 'model' : 'user', parts });
  }
  const request = {
    contents,
    // Gemini's thinking spends from the same output budget, and some routes
    // ask Claude for as little as 100 tokens: give it room so a short answer
    // isn't cut to nothing. Unused tokens cost nothing.
    generationConfig: { maxOutputTokens: Math.max(4096, (Number(body.max_tokens) || 0) * 2) },
  };
  const system = textOfSystem(body.system);
  if (system) request.systemInstruction = { parts: [{ text: system }] };
  return request;
}

/** The answer text of a Gemini reply, without any thought parts. */
export function geminiReplyText(data) {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts.filter(p => !p.thought).map(p => p.text || '').join('');
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

async function askGemini(body, { fetchImpl, signal }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { text: '', error: 'GEMINI_API_KEY not set' };
  try {
    const r = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_FALLBACK_MODEL}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(await toGeminiRequest(body, { fetchImpl })),
      },
    );
    if (!r.ok) return { text: '', error: `gemini ${r.status} ${(await r.text()).slice(0, 200)}` };
    const text = geminiReplyText(await r.json());
    // An empty answer (blocked, or cut off) is no answer: keep Claude's error.
    return text ? { text, error: '' } : { text: '', error: 'gemini returned no text' };
  } catch (err) {
    return { text: '', error: `gemini ${err?.name === 'AbortError' ? 'timed out' : err?.message || err}` };
  }
}

/**
 * Ask Claude, falling back to Gemini. `body` is an Anthropic Messages request
 * body. Resolves to a Response (see the top of this file). Throws only when
 * Claude's request threw and Gemini couldn't answer either — the same failure
 * the plain fetch it replaces had.
 */
export async function createMessage(body, { fetchImpl = fetch, signal } = {}) {
  let claudeResponse = null;
  let claudeError = null;
  const anthropicKey = process.env.ANTHROPIC_API_KEY;

  if (anthropicKey) {
    try {
      claudeResponse = await fetchImpl(ANTHROPIC_URL, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
      });
      if (claudeResponse.ok) return claudeResponse;
    } catch (err) {
      claudeError = err;
    }
  }

  const gemini = await askGemini(body, { fetchImpl, signal });
  const claudeWhy = claudeResponse
    ? `Claude ${claudeResponse.status}`
    : claudeError ? `Claude threw: ${claudeError.message || claudeError}` : 'no ANTHROPIC_API_KEY';

  if (gemini.text) {
    console.warn(`AI fallback: ${claudeWhy}; answered by Gemini (${GEMINI_FALLBACK_MODEL}).`);
    return jsonResponse(200, {
      type: 'message',
      role: 'assistant',
      model: GEMINI_FALLBACK_MODEL,
      provider: 'gemini',
      content: [{ type: 'text', text: gemini.text }],
      stop_reason: 'end_turn',
    });
  }

  // Loud on purpose: both providers failing is exactly what was invisible before.
  console.error(`AI unavailable: ${claudeWhy}; Gemini fallback failed: ${gemini.error}`);
  if (claudeResponse) return claudeResponse;
  if (claudeError) throw claudeError;
  return jsonResponse(503, {
    type: 'error',
    error: { type: 'api_error', message: `No AI provider could answer (${gemini.error}).` },
  });
}
