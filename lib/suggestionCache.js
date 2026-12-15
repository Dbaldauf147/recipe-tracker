// Firestore cache for /api/suggest-improvements.
//
// Chef's Suggestions costs one Anthropic call per tap, and the same recipe gets
// the same advice every time it's opened. The result is cached under a hash of
// exactly what goes into the prompt, so editing the recipe (title, ingredients,
// steps, cuisine) naturally misses the cache and asks again. "Refresh" on the
// client sends `refresh: true` to skip the cache and overwrite the entry.
//
// Written with the Admin SDK (aiCache/*), so it needs no firestore.rules change;
// clients never read the collection directly. Every cache failure is swallowed:
// a broken cache must cost an API call, never the feature.

import { createHash } from 'node:crypto';

export const CACHE_COLLECTION = 'aiCache';
export const CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

/** Stable cache key for the prompt inputs. Whitespace/case-insensitive. */
export function suggestionCacheKey({ title, ingredients, instructions, cuisine } = {}) {
  const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const payload = JSON.stringify({
    t: norm(title),
    i: (ingredients || []).map(i => norm(`${i?.quantity ?? ''} ${i?.measurement ?? ''} ${i?.ingredient ?? ''}`)),
    s: norm(String(instructions ?? '').slice(0, 500)), // the prompt only sees the first 500 chars
    c: norm(cuisine),
  });
  return 'suggest-' + createHash('sha256').update(payload).digest('hex').slice(0, 40);
}

// The cache is an optimisation: never let it hold a request up for long.
const CACHE_TIMEOUT_MS = 1500;
function withTimeout(promise) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('cache timeout')), CACHE_TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timer));
}

export async function readCachedSuggestions(db, key, now = Date.now()) {
  try {
    const snap = await withTimeout(db.collection(CACHE_COLLECTION).doc(key).get());
    if (!snap.exists) return null;
    const d = snap.data();
    if (!d?.result || !(d.createdAt > now - CACHE_TTL_MS)) return null;
    return d.result;
  } catch (err) {
    console.error('suggestion cache read failed:', err.message);
    return null;
  }
}

export async function writeCachedSuggestions(db, key, result, now = Date.now()) {
  try {
    await withTimeout(db.collection(CACHE_COLLECTION).doc(key).set({ kind: 'suggest-improvements', result, createdAt: now }));
  } catch (err) {
    console.error('suggestion cache write failed:', err.message);
  }
}
