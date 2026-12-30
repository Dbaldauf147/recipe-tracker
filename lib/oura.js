// Oura Ring integration for the api/oura/* serverless functions: OAuth, token
// storage, and pulling Oura API v2 data into Prep Day.
//
//   users/{uid}/private/oura      tokens. Only the server uses them.
//   users/{uid}/ouraDaily/{YYYY}  { daily: { 'YYYY-MM-DD': rollup } }
//   users/{uid}/ouraWorkouts/{YYYY}  workouts with heart rate, see ouraRollup.js
//   users/{uid}.ouraConnected     what the sync cron queries on
//   ouraStates/{state}            in-flight sign-ins, ten minutes each
//
// History is one document per YEAR, unlike Whoop's single map. Firestore caps a
// document at 40,000 index entries as well as 1MB, and each number here costs
// two, so a single map would stop accepting writes after about three years.
//
// Required env: OURA_CLIENT_ID, OURA_CLIENT_SECRET, OURA_REDIRECT_URI
// (https://prep-day.com/api/oura/callback), FIREBASE_SERVICE_ACCOUNT.

import { randomUUID } from 'node:crypto';
import { db, httpError } from './whoop.js';
import {
  rollupOuraDaily, normalizeOuraWorkouts, groupByYear, shiftDay, summarizeHeartRate,
  encodeStoredWorkout, decodeStoredWorkout, isSettled,
} from '../src/utils/ouraRollup.js';

export { db, verifyCaller, httpError } from './whoop.js';

const AUTH_URL = 'https://cloud.ouraring.com/oauth/authorize';
const TOKEN_URL = 'https://api.ouraring.com/oauth/token';
const REVOKE_URL = 'https://api.ouraring.com/oauth/revoke';
const API_BASE = 'https://api.ouraring.com/v2/usercollection';
// `daily` covers sleep, readiness and activity.
// Anyone who connected before `heartrate` was added has to connect again for it.
const SCOPES = ['daily', 'workout', 'heartrate'];

const STATE_TTL_MS = 10 * 60 * 1000;
export const STATE_COOKIE = 'oura_state';

function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw httpError(503, `Oura isn't set up on the server yet (${name} is missing)`);
  return v;
}
export const redirectUri = () => requireEnv('OURA_REDIRECT_URI');

// ── OAuth ────────────────────────────────────────────────────────────────

// `origin` is where to send the browser afterwards. prep-day.com and
// www.prep-day.com both serve the app but hold separate sign-ins, so returning
// to the wrong one would look like being logged out.
export async function beginAuth(uid, origin) {
  const state = randomUUID().replace(/-/g, '');
  const url = new URL(AUTH_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', requireEnv('OURA_CLIENT_ID'));
  url.searchParams.set('redirect_uri', redirectUri());
  url.searchParams.set('scope', SCOPES.join(' '));
  url.searchParams.set('state', state);
  await db.collection('ouraStates').doc(state).set({ uid, origin, exp: Date.now() + STATE_TTL_MS });
  return { state, url: url.toString() };
}

// Single use: gone once read, whether or not the sign-in then succeeds.
export async function consumeState(state) {
  if (!/^[0-9a-f]{32}$/.test(state || '')) return null;
  const ref = db.collection('ouraStates').doc(state);
  const snap = await ref.get();
  if (!snap.exists) return null;
  await ref.delete();
  const data = snap.data();
  return data.exp > Date.now() ? data : null;
}

async function postToken(body) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...body,
      client_id: requireEnv('OURA_CLIENT_ID'),
      client_secret: requireEnv('OURA_CLIENT_SECRET'),
    }).toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    const err = httpError(502, `Oura sign-in error ${res.status}: ${json.error || 'unknown'}`);
    err.oauthError = json.error;
    throw err;
  }
  return json;
}

export function exchangeCode(code) {
  return postToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() });
}

// ── Tokens ───────────────────────────────────────────────────────────────

const userRef = (uid) => db.collection('users').doc(uid);
const tokenRef = (uid) => userRef(uid).collection('private').doc('oura');

const tokenFields = (tok) => ({
  accessToken: tok.access_token,
  refreshToken: tok.refresh_token || null,
  expiresAt: Date.now() + (tok.expires_in || 3600) * 1000,
  refreshLockUntil: 0,
  updatedAt: Date.now(),
});

export async function saveTokens(uid, tok) {
  await tokenRef(uid).set(tokenFields(tok));
  await userRef(uid).set({ ouraConnected: true }, { merge: true });
}

export async function disconnect(uid) {
  const snap = await tokenRef(uid).get();
  const token = snap.exists && snap.data().accessToken;
  if (token) {
    // Best effort: the tokens are forgotten here either way.
    await fetch(`${REVOKE_URL}?access_token=${encodeURIComponent(token)}`, {
      method: 'POST', signal: AbortSignal.timeout(10000),
    }).catch(() => {});
  }
  await forgetTokens(uid);
}

async function forgetTokens(uid) {
  await tokenRef(uid).delete();
  await userRef(uid).set({ ouraConnected: false }, { merge: true });
}

// A usable access token, or null when the user has to connect (again).
//
// Oura refresh tokens are SINGLE USE. The cron and an open page can both find
// the token expired at once; if both refreshed, the loser would present a spent
// token and the connection would be dropped. So one caller takes a short lease
// in a transaction and the others wait for its result.
export async function getAccessToken(uid, { waitMs = 1000 } = {}) {
  const ref = tokenRef(uid);
  for (let attempt = 0; attempt < 20; attempt++) {
    const step = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return { token: null };
      const t = snap.data();
      if (t.expiresAt > Date.now() + 120 * 1000) return { token: t.accessToken };
      if (!t.refreshToken) return { expired: true };
      if (t.refreshLockUntil > Date.now()) return { wait: true };
      tx.update(ref, { refreshLockUntil: Date.now() + 30 * 1000 });
      return { refresh: t.refreshToken };
    });

    if (step.wait) {
      await new Promise(r => setTimeout(r, waitMs));
      continue;
    }
    if (step.expired) {
      await forgetTokens(uid);
      return null;
    }
    if (!step.refresh) return step.token;

    let fresh;
    try {
      fresh = await postToken({ grant_type: 'refresh_token', refresh_token: step.refresh });
    } catch (err) {
      // Only invalid_grant means the connection itself is dead. An outage or a
      // misconfigured secret must not disconnect anybody.
      if (err.oauthError === 'invalid_grant') {
        await forgetTokens(uid);
        return null;
      }
      await ref.update({ refreshLockUntil: 0 }).catch(() => {});
      throw err;
    }
    // update, not set: if the user disconnected meanwhile, this must fail
    // rather than bring the connection back.
    await ref.update({ ...tokenFields(fresh), refreshToken: fresh.refresh_token || step.refresh });
    return fresh.access_token;
  }
  throw httpError(503, 'Oura is busy, try again in a moment');
}

// ── Data ─────────────────────────────────────────────────────────────────

const MAX_PAGES = 50;

async function fetchCollection(token, name, startDay, endDay) {
  const records = [];
  let next = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${API_BASE}/${name}`);
    url.searchParams.set('start_date', startDay);
    url.searchParams.set('end_date', endDay);
    if (next) url.searchParams.set('next_token', next);
    const res = await fetch(url, {
      signal: AbortSignal.timeout(25000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      // Workouts are a separate tick box on Oura's consent screen, and the
      // only optional thing here.
      if (res.status === 403 && name === 'workout') return [];
      if (res.status === 401) throw httpError(502, 'Oura rejected the connection. Disconnect and connect again.');
      if (res.status === 403) throw httpError(502, 'Oura refused access to your daily data. Check your Oura membership, and that you allowed daily data when connecting.');
      if (res.status === 429) throw httpError(503, 'Oura is rate limiting requests, try again in a few minutes');
      throw httpError(502, `Oura ${name} error ${res.status}`);
    }
    const json = await res.json();
    records.push(...(json.data || []));
    next = json.next_token;
    if (!next) return records;
  }
  throw httpError(502, `Oura ${name} returned too many pages`);
}

const MAX_WORKOUT_MS = 24 * 60 * 60 * 1000;

async function fetchHeartRate(token, start, end) {
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!(to > from) || to - from > MAX_WORKOUT_MS) return [];
  const records = [];
  let next = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${API_BASE}/heartrate`);
    url.searchParams.set('start_datetime', new Date(from).toISOString());
    url.searchParams.set('end_datetime', new Date(to).toISOString());
    if (next) url.searchParams.set('next_token', next);
    const res = await fetch(url, {
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw Object.assign(new Error(`Oura heartrate error ${res.status}`), { status: res.status });
    const json = await res.json();
    records.push(...(json.data || []));
    next = json.next_token;
    if (!next) break;
  }
  return records;
}

const HR_AT_ONCE = 5;
const HR_BUDGET_MS = 20 * 1000; // the callers are cut off at 60 seconds

// Adds `heartRate` to workouts and stores them. Only looks up the ones not
// already settled in the store, newest first, and stops when time runs out.
//
// Never throws over heart rate: `heartRateStatus` is ok, partial (more to look
// up, ask again), needsPermission or error. Call it after the other collections
// loaded, so a refusal can only be about heart rate.
export async function addWorkoutHeartRate(uid, token, workouts) {
  const list = workouts.filter(w => w.id && w.date);
  const col = userRef(uid).collection('ouraWorkouts');
  const stored = {};
  await Promise.all([...new Set(list.map(w => w.date.slice(0, 4)))].map(async (year) => {
    Object.assign(stored, (await col.doc(year).get()).data()?.workouts);
  }));

  const queue = list.filter(w => !isSettled(stored[w.id]))
    .sort((a, b) => (Date.parse(b.start) || 0) - (Date.parse(a.start) || 0));
  const deadline = Date.now() + HR_BUDGET_MS;
  const fresh = {};
  let heartRateStatus = 'ok';
  await Promise.all(Array.from({ length: HR_AT_ONCE }, async () => {
    while (queue.length && heartRateStatus === 'ok') {
      if (Date.now() > deadline) { heartRateStatus = 'partial'; return; }
      const w = queue.shift();
      try {
        const heartRate = summarizeHeartRate(await fetchHeartRate(token, w.start, w.end), w.start, w.end);
        (fresh[w.date.slice(0, 4)] ||= {})[w.id] = encodeStoredWorkout({ ...w, heartRate }, Date.now());
      } catch (err) {
        if (err.status === 401 || err.status === 403) heartRateStatus = 'needsPermission';
        else {
          if (heartRateStatus !== 'needsPermission') heartRateStatus = 'error';
          console.error('Oura workout heart rate failed:', err.message);
        }
      }
    }
  }));

  if (Object.keys(fresh).length) {
    const batch = db.batch();
    for (const [year, byId] of Object.entries(fresh)) {
      batch.set(col.doc(year), { workouts: byId, updatedAt: Date.now() }, { merge: true });
      Object.assign(stored, byId);
    }
    await batch.commit();
  }
  return {
    workouts: workouts.map(w => ({ ...w, heartRate: stored[w.id] ? decodeStoredWorkout(stored[w.id]).heartRate : null })),
    heartRateStatus,
  };
}

// One stretch of past workouts, for api/oura/backfill.js.
export async function backfillWorkouts(uid, token, startDay, lastDay) {
  const raw = await fetchCollection(token, 'workout', startDay, lastDay);
  return addWorkoutHeartRate(uid, token, normalizeOuraWorkouts(raw));
}

// Tomorrow in UTC. Oura leaves the end_date day itself out for some
// collections, so ending on today would lose last night.
export const endDay = () => shiftDay(new Date().toISOString().slice(0, 10), 1);

export async function fetchOuraRange(token, startDay, lastDay, { workouts = false } = {}) {
  const get = (name) => fetchCollection(token, name, startDay, lastDay);
  const [sleep, dailySleep, readiness, activity, workoutsRaw] = await Promise.all([
    get('sleep'), get('daily_sleep'), get('daily_readiness'), get('daily_activity'),
    workouts ? get('workout') : [],
  ]);
  return {
    daily: rollupOuraDaily({ sleep, dailySleep, readiness, activity }),
    workouts: normalizeOuraWorkouts(workoutsRaw),
  };
}

// Merges, so days outside this batch, and scores Oura didn't send this time,
// are kept.
export async function saveDaily(uid, daily) {
  const years = Object.entries(groupByYear(daily));
  if (years.length === 0) return;
  const batch = db.batch();
  for (const [year, days] of years) {
    batch.set(userRef(uid).collection('ouraDaily').doc(year), { daily: days, updatedAt: Date.now() }, { merge: true });
  }
  await batch.commit();
}

// Pull the last `days` days and store them. Null when not connected.
export async function syncRecent(uid, days, opts) {
  const token = await getAccessToken(uid);
  if (!token) return null;
  const end = endDay();
  const result = await fetchOuraRange(token, shiftDay(end, -days), end, opts);
  await saveDaily(uid, result.daily);
  if (opts?.heartRate) Object.assign(result, await addWorkoutHeartRate(uid, token, result.workouts));
  return result;
}
