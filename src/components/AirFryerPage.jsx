import { useCallback, useEffect, useMemo, useState } from 'react';
import GUIDE, {
  AIR_FRYER_CATEGORIES, AIR_FRYER_RULES, airFryerKey, toCelsius,
} from '../data/airFryerGuide.js';
import {
  loadField, saveField,
  createAirFryerShareLink, getAirFryerShareToken, revokeAirFryerShareLink,
} from '../utils/firestoreSync';
import { indexRecipesByGuide, indexExtrasByGuide, rankIngredientsForGuide, bestIngredientForGuide, mergeAirFryerGuide, cookLegs, recentShoppingLists, hasMidCookStop, splitMinutes, normalizeRounds } from '../utils/airFryerRecipes';
import { findTopSince, findTopSnack, buildIngredientEatenMap } from '../utils/pantryAutoAdd';
import { lastShoppingListExtras } from '../utils/shoppingHistory';
import { loadIngredients, ingredientRowByName } from '../utils/ingredientsStore';
import { ingredientMatchScore } from '../utils/ingredientMatch';
import { defaultUnitWeight } from '../utils/unitWeights';
import { getIngredientTags, getTagInfo } from '../utils/ingredientTags';
import styles from './AirFryerPage.module.css';

// Your own rows live in the user doc under this field. Only YOUR entries are
// stored — the built-in table ships in the bundle, so the field stays tiny and
// the page still works with no network at all.
const FIELD = 'airFryerNotes';
const CACHE_KEY = 'sunday-air-fryer-notes';

// Which ingredient-database row each guide row is really about, as
// { [lowercased guide name]: 'db ingredient name' }.
//
// Kept in its OWN field rather than on the guide rows, because saving anything
// onto a built-in row is what turns it into an override — and a link isn't a
// disagreement with the built-in time, it's a fact about your pantry. Storing it
// here means linking "Salmon fillet" doesn't brand the row "edited" or offer to
// reset a time you never changed.
const LINKS_FIELD = 'airFryerLinks';
const LINKS_CACHE = 'sunday-air-fryer-links';

// Guide rows you've hidden, as an array of lowercased names.
//
// HIDDEN, not deleted, for anything built in: the table ships in the bundle, so
// there is nothing to delete — a "delete" would silently come back on the next
// release. Your own rows are genuinely deleted from the editor. Kept in its own
// field for the same reason links are: hiding a row isn't a disagreement with
// its time, and shouldn't brand it "edited".
const HIDDEN_FIELD = 'airFryerHidden';
const HIDDEN_CACHE = 'sunday-air-fryer-hidden';

// The spices you use on each row, as { [lowercased guide name]: ['paprika', …] }.
//
// Its own field for the same reason links and hides have one: how you season
// chicken isn't a disagreement with the guide's 375°F, so tagging it must not
// brand the row "edited" or offer to reset a time you never touched.
const SPICES_FIELD = 'airFryerSpices';
const SPICES_CACHE = 'sunday-air-fryer-spices';

// The oils and sauces you cook each row in, same shape as spices:
// { [lowercased guide name]: ['olive oil', 'buffalo sauce', ...] }.
//
// A separate field from spices rather than more entries in the same list: what
// you brush ON before it goes in and what you toss it IN when it comes out are
// different answers, and a column that mixed them would read as one smear of
// text. Own field for the same reason spices has one - a sauce isn't a
// disagreement with the guide's 375 degrees, so it mustn't brand the row
// "edited".
const OILS_FIELD = 'airFryerOils';
const OILS_CACHE = 'sunday-air-fryer-oils';

// The two free-text tag columns, which differ only in their wording.
const TAG_KINDS = {
  spices: {
    label: 'Spices',
    placeholder: 'paprika, garlic powder, cayenne',
    addFirst: '+ Add a spice',
  },
  oils: {
    label: 'Oils / sauces',
    placeholder: 'olive oil, soy sauce, buffalo',
    addFirst: '+ Add an oil or sauce',
  },
};

// A note on each end of a row's time range, as
// { [lowercased guide name]: { low: 'still soft', high: 'extra crispy' } }.
//
// Own field, same reason as spices: a note about how 18 vs 22 minutes turns out
// isn't a change to the guide's time, so it mustn't brand the row "edited".
const TIME_NOTES_FIELD = 'airFryerTimeNotes';
const TIME_NOTES_CACHE = 'sunday-air-fryer-time-notes';

// The shopping-list archive ("Reset Shopping List" appends to it) and how far
// back the top group looks.
const PLAN_HISTORY_KEY = 'sunday-plan-history';
const RECENT_LIST_DAYS = 14;

const BLANK = { name: '', cat: 'Vegetables', tempF: '', min: '', max: '', doneF: '', stop: '', note: '', pause: false, rounds: null };

// What "Stop mid-cook: Yes" writes when there's no stop text to keep.
const DEFAULT_STOP = 'Flip halfway';

/** Rounds as the editor's input strings: 7.5 → "7.5", 0 → "". */
function roundsDraft(split) {
  const f = (n) => (n ? String(n) : '');
  return {
    firstMin: f(split.firstMin), firstMax: f(split.firstMax),
    secondMin: f(split.secondMin), secondMax: f(split.secondMax),
  };
}

/** The total the two rounds add up to, as input strings for Min / Max. */
function roundsTotal(rounds) {
  const r = normalizeRounds(rounds);
  if (!r) return null;
  return { min: String(r.firstMin + r.secondMin), max: String(r.firstMax + r.secondMax) };
}

function sameRounds(a, b) {
  return !!a && !!b && a.firstMin === b.firstMin && a.firstMax === b.firstMax
    && a.secondMin === b.secondMin && a.secondMax === b.secondMax;
}

function readTimeNotesCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(TIME_NOTES_CACHE) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function readCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}

function readLinksCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(LINKS_CACHE) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

/** Trimmed, de-duplicated (case-insensitively), empties dropped. */
function normalizeTags(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : String(list || '').split(',')) {
    const v = String(raw || '').trim();
    const lc = v.toLowerCase();
    if (!v || seen.has(lc)) continue;
    seen.add(lc);
    out.push(v);
  }
  return out;
}

/**
 * A cached tag map (spices, oils/sauces) as { rowKey: [tag, ...] }.
 *
 * Coerces to arrays of non-empty strings: a hand-edited cache (or an older
 * shape) must not put a bare string where the row expects a list.
 */
function readTagMapCache(cacheKey) {
  try {
    const raw = JSON.parse(localStorage.getItem(cacheKey) || '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      const list = normalizeTags(v);
      if (list.length > 0) out[k] = list;
    }
    return out;
  } catch { return {}; }
}

function readHiddenCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(HIDDEN_CACHE) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}

/**
 * The facts a linked ingredient brings with it.
 *
 * Only what's worth knowing with food in your hand — how much a piece weighs,
 * how long it keeps, where it lives. The macros are a click away on the
 * ingredients page and would drown this out.
 */
function ingredientFacts(row) {
  if (!row) return [];
  const facts = [];
  const uw = defaultUnitWeight(row);
  if (uw?.grams > 0) facts.push(`${Math.round(uw.grams)} g per ${uw.unit}`);
  else if (Number(row.grams) > 0 && row.measurement) facts.push(`${row.grams} g per ${row.measurement}`);

  const min = Number(row.minShelf) || 0;
  const max = Number(row.maxShelf) || 0;
  if (min || max) {
    const span = min && max && min !== max ? `${min}–${max}` : String(max || min);
    facts.push(`keeps ${span} day${span === '1' ? '' : 's'}${row.storage ? ` in the ${String(row.storage).toLowerCase()}` : ''}`);
  } else if (row.storage) {
    facts.push(String(row.storage));
  }

  if (row.grocerySection) facts.push(String(row.grocerySection));
  if (row.store) facts.push(`buy at ${row.store}`);
  return facts;
}

/** "18–22 min", or "18 min" when there's no range worth showing. */
function formatTime(row) {
  const min = Number(row.min) || 0;
  const max = Number(row.max) || 0;
  if (!min && !max) return '—';
  if (!max || max === min) return `${min} min`;
  return `${min}–${max} min`;
}

/**
 * The ends of a row's time range that can carry a note: low and high for a
 * real range, just one ('low') when the time is a single number, none when the
 * row has no time.
 */
function timeEnds(row) {
  const min = Number(row?.min) || 0;
  const max = Number(row?.max) || 0;
  if (!min && !max) return [];
  if (!max || !min || max === min) return [{ end: 'low', minutes: min || max }];
  return [{ end: 'low', minutes: min }, { end: 'high', minutes: max }];
}

// Written by the Shopping List page; read here so both agree on what's on the
// list without this page owning any of it.
const EXTRAS_FIELD = 'shopExtras';
const EXTRAS_CACHE_KEY = 'sunday-shop-extras';
function readListCache(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function readExtrasCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(EXTRAS_CACHE_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

/** "This week" (on the list you're shopping from) or "Last week" (on a trip
 *  saved in the last two weeks). Filled vs outlined so the two read apart at a
 *  glance down the column. */
function WeekTag({ week }) {
  if (week === 'this') return <span className={styles.weekTagThis}>This week</span>;
  if (week === 'last') return <span className={styles.weekTagLast}>Last week</span>;
  return null;
}

export function AirFryerPage({ onClose, user, recipes = [], weeklyRecipeIds = [] }) {
  const uid = user?.uid;
  // Seeded from localStorage so the page paints instantly on a phone — the
  // whole point of a homescreen shortcut is that it's up before you've put the
  // food down. Firestore reconciles a moment later.
  const [mine, setMine] = useState(readCache);
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('');
  const [editing, setEditing] = useState(null);
  const [showRules, setShowRules] = useState(false);
  const [links, setLinks] = useState(readLinksCache);
  // Spices and oils/sauces per row, plus which tag input is open. One draft
  // between the two columns, because only one row's popup is ever on screen and
  // two live boxes would mean two places for a half-typed tag to strand itself.
  const [spices, setSpices] = useState(() => readTagMapCache(SPICES_CACHE));
  const [oils, setOils] = useState(() => readTagMapCache(OILS_CACHE));
  const [tagging, setTagging] = useState(null); // { kind, key } | null
  const [tagDraft, setTagDraft] = useState('');
  // The guide row currently being linked, and the search text for its picker.
  const [linking, setLinking] = useState(null);
  const [linkQuery, setLinkQuery] = useState('');
  const [hidden, setHidden] = useState(readHiddenCache);
  // Hidden rows are out of the list until you ask for them. Not persisted —
  // "show me what I hid" is a thing you do once to undo a mistake, not a mode
  // you want the page to still be in tomorrow morning.
  const [showHidden, setShowHidden] = useState(false);
  // The shopping list's manual side. Seeded from the same localStorage key the
  // Shopping List page writes, so a snack added a minute ago is already flagged
  // when this page paints; Firestore reconciles behind it like everything else.
  const [extras, setExtras] = useState(readExtrasCache);
  // The pantry lists the shopping page auto-adds this week's snack and fruit
  // from. Cached-first for the same reason as everything else here.
  const [pantrySnacks, setPantrySnacks] = useState(() => readListCache('sunday-pantry-snacks'));
  const [pantryFruit, setPantryFruit] = useState(() => readListCache('sunday-pantry-fruit'));
  const [planHistory, setPlanHistory] = useState(() => readListCache(PLAN_HISTORY_KEY));
  const [timeNotes, setTimeNotes] = useState(readTimeNotesCache);
  // The public link to this table: the token once it exists, whether the panel
  // is open, and whether the url is on the clipboard. Not cached in
  // localStorage — it's a once-a-year action, and a stale "link is on" read
  // from a device that revoked it elsewhere would be a lie about who can see
  // your food.
  const [shareToken, setShareToken] = useState('');
  const [sharePanel, setSharePanel] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    getAirFryerShareToken(uid)
      .then(t => { if (!cancelled) setShareToken(t); })
      .catch(() => { /* the button just reads "Share" until it's pressed */ });
    return () => { cancelled = true; };
  }, [uid]);

  const shareUrl = shareToken ? `${window.location.origin}/air-fryer/${shareToken}` : '';

  // Opening the panel is what creates the link, the first time. No separate
  // "publish" — the link serves the live table, so there is never a version of
  // it to push.
  const openShare = useCallback(async () => {
    setSharePanel(true);
    setShareError('');
    if (shareToken || !uid || shareBusy) return;
    setShareBusy(true);
    try {
      const t = await createAirFryerShareLink(uid, user?.displayName || '');
      setShareToken(t);
    } catch (err) {
      console.error('air fryer share link:', err);
      setShareError('Couldn’t create the link. Check your connection and try again.');
    } finally {
      setShareBusy(false);
    }
  }, [uid, user?.displayName, shareToken, shareBusy]);

  const copyShare = useCallback(async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked (http, old browser, permissions): the url is in a
      // selectable box right there, so say what to do rather than fail silently.
      setShareError('Copying isn’t allowed here — select the link and copy it.');
    }
  }, [shareUrl]);

  const stopShare = useCallback(async () => {
    if (!uid || shareBusy) return;
    if (!window.confirm('Turn off the link? Anyone you sent it to will stop seeing your table. Sharing again makes a new link — the old one stays dead.')) return;
    setShareBusy(true);
    setShareError('');
    try {
      await revokeAirFryerShareLink(uid);
      setShareToken('');
      setSharePanel(false);
    } catch (err) {
      console.error('air fryer revoke:', err);
      setShareError('Couldn’t turn the link off. Try again.');
    } finally {
      setShareBusy(false);
    }
  }, [uid, shareBusy]);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    loadField(uid, 'planHistory')
      .then(remote => { if (!cancelled && Array.isArray(remote)) setPlanHistory(remote); })
      .catch(() => { /* cached copy stands */ });
    loadField(uid, TIME_NOTES_FIELD)
      .then(remote => {
        if (cancelled || !remote || typeof remote !== 'object' || Array.isArray(remote)) return;
        setTimeNotes(remote);
        try { localStorage.setItem(TIME_NOTES_CACHE, JSON.stringify(remote)); } catch { /* quota */ }
      })
      .catch(() => { /* offline — the cached copy stands */ });
    return () => { cancelled = true; };
  }, [uid]);

  /**
   * Set the note on one end ('low' | 'high') of a row's time range. A row with
   * both notes empty DELETES its key, same as an emptied spice list.
   */
  const setTimeNote = useCallback((key, end, text) => {
    setTimeNotes(prev => {
      const value = String(text || '').trim();
      const cur = prev[key] || {};
      if ((cur[end] || '') === value) return prev;
      const entry = { ...cur, [end]: value };
      if (!entry[end]) delete entry[end];
      const next = { ...prev };
      if (entry.low || entry.high) next[key] = entry;
      else delete next[key];
      try { localStorage.setItem(TIME_NOTES_CACHE, JSON.stringify(next)); } catch { /* quota */ }
      if (uid) {
        saveField(uid, TIME_NOTES_FIELD, next).catch(err => {
          console.error('[air fryer] time note save failed', err);
        });
      }
      return next;
    });
  }, [uid]);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    loadField(uid, FIELD)
      .then(remote => {
        if (cancelled || !Array.isArray(remote)) return;
        setMine(remote);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(remote)); } catch { /* quota */ }
      })
      .catch(() => { /* offline — the cached copy stands */ });
    return () => { cancelled = true; };
  }, [uid]);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    loadField(uid, LINKS_FIELD)
      .then(remote => {
        if (cancelled || !remote || typeof remote !== 'object' || Array.isArray(remote)) return;
        setLinks(remote);
        try { localStorage.setItem(LINKS_CACHE, JSON.stringify(remote)); } catch { /* quota */ }
      })
      .catch(() => { /* offline — the cached copy stands */ });
    return () => { cancelled = true; };
  }, [uid]);

  // Both tag maps, pulled the same way.
  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    const pull = (field, cache, set) => loadField(uid, field)
      .then(remote => {
        if (cancelled || !remote || typeof remote !== 'object' || Array.isArray(remote)) return;
        const clean = {};
        for (const [k, v] of Object.entries(remote)) {
          const list = normalizeTags(v);
          if (list.length > 0) clean[k] = list;
        }
        set(clean);
        try { localStorage.setItem(cache, JSON.stringify(clean)); } catch { /* quota */ }
      })
      .catch(() => { /* offline — the cached copy stands */ });
    pull(SPICES_FIELD, SPICES_CACHE, setSpices);
    pull(OILS_FIELD, OILS_CACHE, setOils);
    return () => { cancelled = true; };
  }, [uid]);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    loadField(uid, HIDDEN_FIELD)
      .then(remote => {
        if (cancelled || !Array.isArray(remote)) return;
        setHidden(remote);
        try { localStorage.setItem(HIDDEN_CACHE, JSON.stringify(remote)); } catch { /* quota */ }
      })
      .catch(() => { /* offline — the cached copy stands */ });
    return () => { cancelled = true; };
  }, [uid]);

  // Shopping list extras (snacks, staples, anything hand-added). Read-only
  // here — this page flags what's on the list, it never edits it.
  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    loadField(uid, EXTRAS_FIELD)
      .then(remote => {
        if (cancelled || !Array.isArray(remote)) return;
        setExtras(remote);
      })
      .catch(() => { /* offline — the cached copy stands */ });
    loadField(uid, 'pantrySnacks')
      .then(remote => { if (!cancelled && Array.isArray(remote)) setPantrySnacks(remote); })
      .catch(() => { /* cached copy stands */ });
    loadField(uid, 'pantryFruit')
      .then(remote => { if (!cancelled && Array.isArray(remote)) setPantryFruit(remote); })
      .catch(() => { /* cached copy stands */ });
    return () => { cancelled = true; };
  }, [uid]);

  /** Hide a guide row, or bring it back. */
  const setRowHidden = useCallback((key, isHidden) => {
    setHidden(prev => {
      const next = isHidden
        ? (prev.includes(key) ? prev : [...prev, key])
        : prev.filter(k => k !== key);
      try { localStorage.setItem(HIDDEN_CACHE, JSON.stringify(next)); } catch { /* quota */ }
      if (uid) {
        saveField(uid, HIDDEN_FIELD, next).catch(err => {
          console.error('[air fryer] hidden save failed', err);
        });
      }
      return next;
    });
  }, [uid]);

  /**
   * Replace a row's list for one tag column ('spices' | 'oils'). An empty list
   * DELETES the key rather than storing [], so an emptied row is
   * indistinguishable from one never tagged — otherwise the field slowly fills
   * with empty arrays for every row you tried.
   */
  const setRowTags = useCallback((kind, key, list) => {
    const store = kind === 'oils'
      ? { field: OILS_FIELD, cache: OILS_CACHE, set: setOils }
      : { field: SPICES_FIELD, cache: SPICES_CACHE, set: setSpices };
    store.set(prev => {
      const clean = normalizeTags(list);
      const next = { ...prev };
      if (clean.length > 0) next[key] = clean;
      else delete next[key];
      try { localStorage.setItem(store.cache, JSON.stringify(next)); } catch { /* quota */ }
      if (uid) {
        saveField(uid, store.field, next).catch(err => {
          console.error(`[air fryer] ${kind} save failed`, err);
        });
      }
      return next;
    });
  }, [uid]);

  /** Point a guide row at a database ingredient, or pass null to unlink it. */
  const setLink = useCallback((key, ingredientName) => {
    setLinks(prev => {
      const next = { ...prev };
      if (ingredientName) next[key] = ingredientName;
      else delete next[key];
      try { localStorage.setItem(LINKS_CACHE, JSON.stringify(next)); } catch { /* quota */ }
      if (uid) {
        saveField(uid, LINKS_FIELD, next).catch(err => {
          console.error('[air fryer] link save failed', err);
        });
      }
      return next;
    });
    setLinking(null);
    setLinkQuery('');
  }, [uid]);

  // Every name in the ingredient database, for the link picker. Read once —
  // the DB is a localStorage blob shared across the app, not a live query.
  const dbNames = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const row of (loadIngredients() || [])) {
      const name = (row?.ingredient || '').trim();
      const k = name.toLowerCase();
      if (!name || seen.has(k)) continue;
      seen.add(k);
      out.push(name);
    }
    return out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, []);

  const persist = useCallback((next) => {
    setMine(next);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(next)); } catch { /* quota */ }
    if (uid) {
      saveField(uid, FIELD, next).catch(err => {
        console.error('[air fryer] save failed', err);
        alert('Couldn\'t save that to the cloud — it\'s on this device, but check your connection.');
      });
    }
  }, [uid]);

  // One list: the built-in table with your edits layered on top. An entry whose
  // name matches a built-in REPLACES it rather than sitting next to it — a
  // duplicate row with a different time is worse than no row at all, because
  // now you have to remember which one you trusted.
  // Hiding is applied further down (this page can reveal hidden rows), so the
  // merge is asked for the unfiltered set here.
  const rows = useMemo(() => mergeAirFryerGuide(GUIDE, mine, []), [mine]);

  // This week's plan, for the "this week" flag in a row's recipe list.
  const weekIds = useMemo(() => new Set(weeklyRecipeIds || []), [weeklyRecipeIds]);
  // What the top group is built from: the current list plus every shopping
  // trip saved in the last two weeks.
  const recentLists = useMemo(
    () => recentShoppingLists(planHistory, localDateKey(), RECENT_LIST_DAYS),
    [planHistory],
  );
  const recentIds = useMemo(
    () => new Set([...(weeklyRecipeIds || []), ...recentLists.recipeIds]),
    [weeklyRecipeIds, recentLists],
  );

  // The row whose picker is open, so the picker can predict from its name.
  const linkingRow = useMemo(
    () => (linking ? rows.find(r => airFryerKey(r.name) === linking) : null),
    [linking, rows],
  );

  // Picker results, in two groups.
  //
  // Typing searches your whole database by the same scorer every other
  // ingredient picker uses, so the ordering is one you already have a feel for.
  // With the box EMPTY it now leads with what this row probably is, instead of
  // the first 30 names alphabetically — the old behaviour meant reading
  // "Chicken breast (boneless)" and typing "chick" to tell the app something it
  // could already work out. The rest of the database still follows, so a
  // suggestion you disagree with costs nothing.
  const linkResults = useMemo(() => {
    const q = linkQuery.trim();
    if (q) {
      const hits = dbNames
        .map(name => ({ name, score: ingredientMatchScore(name, q) }))
        .filter(r => r.score < 5)
        .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .slice(0, 30)
        .map(r => r.name);
      return { suggested: [], rest: hits };
    }
    const suggested = linkingRow
      ? rankIngredientsForGuide(linkingRow.name, dbNames).slice(0, 6).map(r => r.name)
      : [];
    const seen = new Set(suggested.map(n => n.toLowerCase()));
    return { suggested, rest: dbNames.filter(n => !seen.has(n.toLowerCase())).slice(0, 30) };
  }, [dbNames, linkQuery, linkingRow]);

  // Which of your recipes each row turns up in, and which of those are on this
  // week's plan. Keyed by the row's lowercased name — the same key the list
  // renders with, so a lookup is direct.
  const recipeIndex = useMemo(
    () => indexRecipesByGuide(rows, recipes, recentIds, links),
    [rows, recipes, recentIds, links],
  );
  const weekCountFor = useCallback(
    (row) => recipeIndex[airFryerKey(row.name)]?.weekRecipes.length || 0,
    [recipeIndex],
  );
  // Items on the list that belong to no recipe — snacks, staples, anything
  // hand-added. Without these the group claimed to be "this week's shopping
  // list" while only ever looking at recipes.
  //
  // The list you actually shop from isn't just `shopExtras`: the Shopping List
  // page also auto-adds ONE snack and ONE fruit each week — whichever has gone
  // longest un-eaten — and those are computed at render, never persisted. They
  // are, in practice, exactly the snacks "added for this week", so leaving them
  // out would flag the staples and miss the thing that prompted this.
  // findTopSince is imported rather than reimplemented so the two pages can't
  // disagree about which snack that is.
  const getRecipeById = useCallback(
    (id) => (recipes || []).find(r => r?.id === id) || null,
    [recipes],
  );
  // Split by WHICH list: the one you're shopping from now ("This week") and the
  // trips saved by Reset Shopping List in the last two weeks ("Last week").
  const currentListItems = useMemo(() => {
    const list = [...(extras || [])];
    const eatenMap = buildIngredientEatenMap(getRecipeById);
    const has = (ing) => list.some(e => airFryerKey(e?.ingredient || '') === airFryerKey(ing || ''));
    // Same skip as the Shopping List: nothing from last week's list.
    const skip = lastShoppingListExtras(planHistory, localDateKey());
    const topSnack = findTopSnack(pantrySnacks, eatenMap, new Date(), skip);
    const topFruit = findTopSince(pantryFruit, eatenMap, new Date(), skip);
    if (topSnack?.ingredient && !has(topSnack.ingredient)) list.push({ ...topSnack, source: 'auto-snack' });
    if (topFruit?.ingredient && !has(topFruit.ingredient)) list.push({ ...topFruit, source: 'auto-fruit' });
    return list;
  }, [extras, pantrySnacks, pantryFruit, getRecipeById, planHistory]);
  // Hand-added items from the saved trips.
  const pastListItems = useMemo(
    () => recentLists.extras.map(name => ({ ingredient: name, source: 'history' })),
    [recentLists],
  );
  const currentExtrasIndex = useMemo(() => indexExtrasByGuide(rows, currentListItems, links), [rows, currentListItems, links]);
  const pastExtrasIndex = useMemo(() => indexExtrasByGuide(rows, pastListItems, links), [rows, pastListItems, links]);
  // This week's recipes only, so a row can tell "on the list now" from "on a
  // trip you already shopped". The recipe index above covers both weeks.
  const thisWeekRecipeIndex = useMemo(
    () => indexRecipesByGuide(rows, recipes, weekIds, links),
    [rows, recipes, weekIds, links],
  );
  // 'this' | 'last' | null. This week wins when it's on both.
  const listWeekFor = useCallback((row) => {
    const key = airFryerKey(row.name);
    if ((thisWeekRecipeIndex[key]?.weekRecipes.length || 0) > 0 || (currentExtrasIndex[key] || []).length > 0) return 'this';
    if (weekCountFor(row) > 0 || (pastExtrasIndex[key] || []).length > 0) return 'last';
    return null;
  }, [thisWeekRecipeIndex, currentExtrasIndex, pastExtrasIndex, weekCountFor]);
  const onListFor = useCallback((row) => listWeekFor(row) !== null, [listWeekFor]);

  const hiddenSet = useMemo(() => new Set(hidden), [hidden]);

  // Search hits either NAME. A mapped row shows yours, so searching the guide's
  // wording has to keep finding it — and now that your name is the one on
  // screen, searching that has to find it too.
  const rowMatchesQuery = useCallback((r, q) => {
    if (!q) return true;
    if (r.name.toLowerCase().includes(q)) return true;
    if ((r.note || '').toLowerCase().includes(q)) return true;
    // So "no flip" and "shake" find the rows that say so, now that the answer
    // is its own field rather than a phrase somewhere in the note.
    if ((r.stop || '').toLowerCase().includes(q)) return true;
    return (links[airFryerKey(r.name)] || '').toLowerCase().includes(q);
  }, [links]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter(r => showHidden || !hiddenSet.has(airFryerKey(r.name)))
      .filter(r => (!cat || r.cat === cat) && rowMatchesQuery(r, q))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [rows, query, cat, hiddenSet, showHidden, rowMatchesQuery]);

  // Counted against the FULL row set, not the filtered one, so the "N hidden"
  // chip doesn't change every time you type in the search box.
  const hiddenCount = useMemo(
    () => rows.filter(r => hiddenSet.has(airFryerKey(r.name))).length,
    [rows, hiddenSet],
  );

  // Anything whose ingredient is on this week's plan floats to the top — that's
  // the food actually in the house. Both halves keep the alphabetical order
  // `visible` already put them in.
  const weekRows = useMemo(() => visible.filter(onListFor), [visible, onListFor]);
  const restRows = useMemo(() => visible.filter(r => !onListFor(r)), [visible, onListFor]);

  // Categories that survive the current search, so tapping one never lands you
  // on an empty list.
  const liveCats = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = new Set(rows.filter(r => rowMatchesQuery(r, q)).map(r => r.cat));
    return AIR_FRYER_CATEGORIES.filter(c => hit.has(c));
  }, [rows, query, rowMatchesQuery]);

  const startEdit = useCallback((row) => {
    setEditing(row
      ? {
        ...BLANK, ...row, tempF: row.tempF ?? '', min: row.min ?? '', max: row.max ?? '', doneF: row.doneF ?? '', stop: row.stop ?? '', original: row.name,
        pause: hasMidCookStop(row.stop),
        rounds: hasMidCookStop(row.stop) ? roundsDraft(splitMinutes(row)) : null,
      }
      : { ...BLANK });
  }, []);

  // The row the popup is showing (null while adding a new one).
  const editingRow = useMemo(
    () => (editing?.original ? rows.find(r => airFryerKey(r.name) === airFryerKey(editing.original)) || null : null),
    [editing, rows],
  );

  // The draft as a stored entry, so it can be compared with the row and saved.
  const draftEntry = useMemo(() => {
    if (!editing) return null;
    let stop = String(editing.stop || '').trim();
    let min = Number(editing.min) || 0;
    let max = Number(editing.max) || 0;
    let rounds = null;
    if (editing.pause) {
      if (!hasMidCookStop(stop)) stop = DEFAULT_STOP;
      rounds = normalizeRounds(editing.rounds);
      if (rounds) {
        // The total IS the two rounds, so they can't disagree.
        min = rounds.firstMin + rounds.secondMin;
        max = rounds.firstMax + rounds.secondMax;
        // Rounds that are just what the stop would split into anyway aren't
        // stored — opening a row and saving it untouched mustn't pin its split.
        if (sameRounds(rounds, splitMinutes({ stop, min, max }))) rounds = null;
      }
    }
    const entry = {
      name: editing.name.trim(),
      cat: editing.cat,
      tempF: Number(editing.tempF) || 0,
      min,
      max,
      stop,
      note: String(editing.note || '').trim(),
    };
    if (rounds) entry.rounds = rounds;
    // Absent, not zero: a 0 here would render as a real "0°F" reading.
    if (Number(editing.doneF)) entry.doneF = Number(editing.doneF);
    return entry;
  }, [editing]);

  // Whether the popup's fields differ from the row. Opening a built-in to read
  // its recipes and closing it must not save an identical copy — that would
  // brand the row "edited" for no reason.
  const draftDirty = useMemo(() => {
    if (!draftEntry) return false;
    if (!editingRow) return true;
    const r = editingRow;
    const ownRounds = draftEntry.rounds || null;
    const rowRounds = normalizeRounds(r.rounds);
    return draftEntry.name !== r.name
      || draftEntry.cat !== r.cat
      || draftEntry.tempF !== (Number(r.tempF) || 0)
      || draftEntry.min !== (Number(r.min) || 0)
      || (draftEntry.max || draftEntry.min) !== (Number(r.max) || Number(r.min) || 0)
      || (draftEntry.doneF || 0) !== (Number(r.doneF) || 0)
      || draftEntry.stop !== String(r.stop || '').trim()
      || draftEntry.note !== String(r.note || '').trim()
      || ((ownRounds || rowRounds) ? !sameRounds(ownRounds, rowRounds) : false);
  }, [draftEntry, editingRow]);

  const saveEdit = useCallback(() => {
    if (!draftDirty) { setEditing(null); return; }
    const entry = draftEntry;
    if (!entry.name) { alert('Give it a name.'); return; }
    const key = airFryerKey(entry.name);
    const oldKey = airFryerKey(editing.original || entry.name);
    const next = mine.filter(r => airFryerKey(r.name) !== key && airFryerKey(r.name) !== oldKey);
    persist([...next, entry]);
    setEditing(null);
  }, [draftDirty, draftEntry, editing, mine, persist]);

  const closePopup = useCallback(() => {
    if (draftDirty && editing?.original && !window.confirm('Discard your changes to the temp and time?')) return;
    setEditing(null);
  }, [draftDirty, editing]);

  // Escape closes the popup, the same as its Close button.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e) => { if (e.key === 'Escape') closePopup(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, closePopup]);

  // Removing an edited built-in restores the original rather than deleting the
  // row — you're undoing your change, not throwing the reference away.
  const removeMine = useCallback((row) => {
    const isEdit = row.source === 'edited';
    const msg = isEdit
      ? `Reset "${row.name}" back to the built-in time?`
      : `Delete "${row.name}"?`;
    if (!window.confirm(msg)) return;
    persist(mine.filter(r => airFryerKey(r.name) !== airFryerKey(row.name)));
    setEditing(null);
  }, [mine, persist]);

  /**
   * The remove control that sits on the row itself.
   *
   * Your own rows delete for real. A built-in can only be hidden — it ships in
   * the bundle, so a delete would quietly come back on the next release. Only
   * the real delete asks first: hiding is one tap to undo, deleting isn't.
   */
  const killRow = useCallback((row) => {
    const key = airFryerKey(row.name);
    if (row.source === 'mine') {
      if (!window.confirm(`Delete "${row.name}"?`)) return;
      persist(mine.filter(r => airFryerKey(r.name) !== key));
      return;
    }
    setRowHidden(key, !hiddenSet.has(key));
  }, [mine, persist, setRowHidden, hiddenSet]);

  // The column headings. Rendered above each list so the row really reads as a
  // table — without them the mapping column is just text floating mid-row.
  const tableHead = (
    <div className={styles.tableHead}>
      <span className={styles.headName}>Ingredient</span>
      <span className={styles.headSpice}>Spices</span>
      <span className={styles.headOils}>Oils / sauces</span>
      {/* One heading per cell on desktop, so every grid line in the rows runs
          up through the heading too; the phone stacks the cook under the temp
          and gets the single combined label back. */}
      <span className={styles.headNums}>
        <span className={styles.headNumsLabel}>Temp · time · action · time</span>
        <span className={styles.headNumsParts}>
          <span className={styles.headTemp}>Temp</span>
          <span className={styles.headLeg}>Time</span>
          <span className={styles.headAction}>Action</span>
          <span className={styles.headLeg}>Time</span>
        </span>
      </span>
      <span className={styles.headNotes}>Time notes</span>
      <span className={styles.headKill} aria-hidden="true" />
    </div>
  );

  // One row of the guide. Shared by the two groups below so the "this week"
  // list and the rest can't drift into looking like different things.
  const renderRow = (row) => {
    const key = airFryerKey(row.name);
    const listWeek = listWeekFor(row);
    const isHidden = hiddenSet.has(key);
    const mapped = links[key];
    const rowSpices = spices[key] || [];
    const rowOils = oils[key] || [];
    const ends = timeEnds(row);
    const rowTimeNotes = ends
      .filter(e => timeNotes[key]?.[e.end])
      .map(e => `${e.minutes} min: ${timeNotes[key][e.end]}`)
      .join(' · ');
    const ownRow = row.source === 'mine';
    const legs = cookLegs(row);
    return (
      <li
        key={key}
        className={`${styles.row} ${isHidden ? styles.rowHidden : ''} ${listWeek === 'this' ? styles.rowThisWeek : listWeek === 'last' ? styles.rowLastWeek : ''}`}
      >
        <div className={styles.rowTop}>
        <button
          className={styles.rowMain}
          onClick={() => startEdit(row)}
          aria-haspopup="dialog"
        >
          <span className={styles.rowName}>
            {/* Your name for the thing, once you've said what it is. The guide
                calls it "Chicken breast (boneless)"; if your pantry calls it
                "Chicken cutlets" then that's what this list should say, because
                that's the name you'll be looking for. The guide's own wording
                doesn't disappear — it moves to the column on the right. */}
            {mapped || row.name}
            {row.source === 'mine' && <span className={styles.tag}>yours</span>}
            {row.source === 'edited' && <span className={styles.tag}>edited</span>}
            {isHidden && <span className={styles.tagHidden}>hidden</span>}
            {/* Which shopping list it's on. No recipe count — the recipes are
                in the popup, and a number on every row was noise. */}
            <WeekTag week={listWeek} />
          </span>
          {/* How you season this one. Read-only in the list and editable in the
              row detail, because an input can't live inside the row's button —
              same constraint the ✕ works around. Empty reads as an invitation
              rather than a dash, so an untagged column doesn't look broken. */}
          <span
            className={rowSpices.length > 0 ? styles.rowSpice : styles.rowSpiceEmpty}
            title={rowSpices.length > 0 ? rowSpices.join(', ') : 'No spices tagged — open the row to add some'}
          >
            {rowSpices.length > 0 ? rowSpices.join(', ') : '+ Spices'}
          </span>
          {/* What it cooks in, or gets tossed in after: olive oil, a spray, the
              buffalo sauce. Its own column beside the spices rather than more
              chips in that one — the fat and the seasoning are separate
              decisions, and you scan for them separately with the tray in your
              hand. Read-only here, edited in the same popup, for the same
              reason as spices: an input can't live inside the row's button. */}
          <span
            className={rowOils.length > 0 ? styles.rowOil : styles.rowOilEmpty}
            title={rowOils.length > 0 ? rowOils.join(', ') : 'No oils or sauces tagged — open the row to add some'}
          >
            {rowOils.length > 0 ? rowOils.join(', ') : '+ Oils'}
          </span>
        </button>
        {/* Temp and time are the answer — big, on one line, readable at arm's
            length with your hands full. Tapping them opens the same popup as
            the name: one place for everything about this row, with the temp
            and time fields at the top.

            Its own button, beside the row button rather than inside it: a
            button inside a button is invalid. */}
        <button
          className={styles.rowNumsBtn}
          onClick={() => startEdit(row)}
          aria-haspopup="dialog"
          title={`Open ${mapped || row.name}`}
        >
          <span className={styles.temp}>{row.tempF}°F</span>
          {/* The cook read left to right the way you do it: ten minutes, flip,
              another fifteen. The action sits between its two stretches of
              time because that's where it happens, and "No flip" is a real
              answer — a row that wants to be left alone shows one unbroken
              leg and a dash, rather than a blank that reads as "nothing to
              do" against the standing rule at the top of the page.

              `legs` is display:contents on desktop, so these three are direct
              children of the flex row and line up as real columns; on a phone
              it becomes a flex line of its own. */}
          <span className={styles.legs}>
            <span className={styles.legTime}>{legs.first || '—'}</span>
            <span className={styles.legAction}>{legs.action}</span>
            <span className={styles.legTime}>{legs.second || '—'}</span>
          </span>
        </button>
        {/* The low/high time notes, at the far right of the table: read-only
            here, opening the same popup to edit. Its own button beside the
            others (a button can't nest in a button). Hidden on narrow
            screens, where the temp and time need the room. */}
        <button
          className={rowTimeNotes ? styles.rowNotes : styles.rowNotesEmpty}
          onClick={() => startEdit(row)}
          aria-haspopup="dialog"
          title={rowTimeNotes || 'No time notes — open the row to add them'}
        >
          {rowTimeNotes || '+ Notes'}
        </button>
        {/* Its own column, outside the row button — removing something you can
            see shouldn't cost you a tap into the detail first. (It also can't
            live inside that button: a button inside a button is invalid, and
            the click would toggle the row open on its way through.) */}
        <button
          className={styles.rowKill}
          onClick={() => killRow(row)}
          title={ownRow ? `Delete ${row.name}` : isHidden ? `Unhide ${row.name}` : `Hide ${row.name}`}
          aria-label={ownRow ? `Delete ${row.name}` : isHidden ? `Unhide ${row.name}` : `Hide ${row.name}`}
        >
          {isHidden ? '↩' : '✕'}
        </button>
        </div>
      </li>
    );
  };

  // A note beside each end of the time range: "18 min — still soft",
  // "22 min — extra crispy". Saved on blur (and Enter), so a stray click that
  // collapses the row doesn't lose what you typed. Keyed on the stored value so
  // a note arriving from the cloud replaces a stale box.
  const renderTimeNotes = (key, row) => {
    const ends = timeEnds(row);
    if (ends.length === 0) return null;
    const notes = timeNotes[key] || {};
    return (
      <div className={styles.timeNotes}>
        {ends.map(e => (
          <label key={e.end} className={styles.timeNoteRow}>
            <span className={styles.timeNoteLabel}>
              {ends.length > 1 ? (e.end === 'low' ? 'Low' : 'High') : 'Time'}
              <strong className={styles.timeNoteMin}>{e.minutes} min</strong>
            </span>
            <input
              key={`${e.end}:${notes[e.end] || ''}`}
              className={styles.timeNoteInput}
              defaultValue={notes[e.end] || ''}
              placeholder={e.end === 'low' && ends.length > 1 ? 'e.g. still a little soft' : e.end === 'high' ? 'e.g. extra crispy' : 'e.g. how it turns out'}
              maxLength={120}
              onBlur={ev => setTimeNote(key, e.end, ev.target.value)}
              onKeyDown={ev => {
                if (ev.key === 'Enter') { ev.preventDefault(); ev.currentTarget.blur(); }
              }}
            />
          </label>
        ))}
      </div>
    );
  };

  // One tag column's editor for one row ('spices' | 'oils'): the chips, and the
  // box for adding another. Both columns share this — they differ only in their
  // wording, and two copies would drift the day one of them grew a feature.
  //
  // Free text rather than a fixed list — the point is YOUR rub and YOUR sauce
  // for YOUR chicken, and a curated dropdown would be wrong the first time you
  // wanted "Cajun blend", "the green jar" or "the good olive oil". Commas
  // split, so pasting a whole rub in one go works.
  const renderTags = (kind, key) => {
    const meta = TAG_KINDS[kind];
    const list = (kind === 'oils' ? oils : spices)[key] || [];
    const adding = tagging?.kind === kind && tagging?.key === key;
    const commit = () => {
      const parts = tagDraft.split(',').map(x => x.trim()).filter(Boolean);
      if (parts.length > 0) setRowTags(kind, key, [...list, ...parts]);
      setTagDraft('');
      setTagging(null);
    };
    return (
      <div className={styles.spiceBlock}>
        <div className={styles.spiceHead}>
          <span className={styles.spiceLabel}>{meta.label}</span>
          {list.map(sp => (
            <span key={sp} className={styles.spiceChip}>
              {sp}
              <button
                className={styles.spiceChipKill}
                onClick={() => setRowTags(kind, key, list.filter(x => x !== sp))}
                title={`Remove ${sp}`}
                aria-label={`Remove ${sp}`}
              >×</button>
            </span>
          ))}
          {!adding && (
            <button
              className={styles.spiceAddBtn}
              onClick={() => { setTagging({ kind, key }); setTagDraft(''); }}
            >
              {list.length > 0 ? '+ Add' : meta.addFirst}
            </button>
          )}
        </div>
        {adding && (
          <div className={styles.spiceAddRow}>
            <input
              className={styles.spiceInput}
              autoFocus
              value={tagDraft}
              placeholder={meta.placeholder}
              onChange={e => setTagDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); commit(); }
                else if (e.key === 'Escape') { e.preventDefault(); setTagDraft(''); setTagging(null); }
              }}
              // Committing on blur too: the row detail collapses the moment you
              // click the row again, and losing what you just typed to a stray
              // click is the kind of thing you only notice a week later.
              onBlur={commit}
            />
            <button className={styles.spiceSaveBtn} onMouseDown={e => e.preventDefault()} onClick={commit}>Add</button>
          </div>
        )}
      </div>
    );
  };

  // The ingredient-database link for one row: what it points at, what that
  // brings with it, and the picker for changing it.
  const renderLink = (key, row) => {
    const linked = links[key];
    const dbRow = linked ? ingredientRowByName(linked) : null;
    const facts = ingredientFacts(dbRow);
    const tags = linked ? (getIngredientTags(linked) || []) : [];
    const picking = linking === key;
    // Only computed for an unlinked row — once it's linked there's nothing to
    // suggest, and this walks the whole database.
    const suggestion = linked ? '' : bestIngredientForGuide(row?.name, dbNames);

    return (
      <div className={styles.linkBlock}>
        {linked ? (
          <>
            <div className={styles.linkHead}>
              <span className={styles.linkLabel}>Ingredient</span>
              <span className={styles.linkName}>{linked}</span>
              <button className={styles.linkAction} onClick={() => { setLinking(picking ? null : key); setLinkQuery(''); }}>
                {picking ? 'Cancel' : 'Change'}
              </button>
              <button className={styles.linkAction} onClick={() => setLink(key, null)}>Unlink</button>
            </div>
            {/* A link to a name the database doesn't have is worth saying out
                loud — the row looks linked but inherits nothing. */}
            {!dbRow && <div className={styles.linkMissing}>Not in your ingredient database.</div>}
            {facts.length > 0 && <div className={styles.linkFacts}>{facts.join(' · ')}</div>}
            {tags.length > 0 && (
              <div className={styles.linkTags}>
                {tags.map(t => {
                  const info = getTagInfo(t);
                  return <span key={t} className={styles.linkTag}>{info?.label || t}</span>;
                })}
              </div>
            )}
          </>
        ) : (
          <>
            {/* The obvious answer as one tap, when there IS an obvious one —
                exact, or one name starting the other. Named on the button
                rather than hidden behind "accept", so you're agreeing to a
                specific ingredient and not to the machine's confidence. */}
            {suggestion && (
              <button className={styles.linkSuggestBtn} onClick={() => setLink(key, suggestion)}>
                Link to “{suggestion}”
              </button>
            )}
            <button
              className={styles.linkAddBtn}
              onClick={() => { setLinking(picking ? null : key); setLinkQuery(''); }}
            >
              {picking ? 'Cancel' : suggestion ? 'Pick a different one' : '+ Link an ingredient'}
            </button>
          </>
        )}

        {picking && (
          <div className={styles.picker}>
            <input
              className={styles.pickerSearch}
              value={linkQuery}
              onChange={e => setLinkQuery(e.target.value)}
              placeholder="Search your ingredients…"
              type="search"
              autoComplete="off"
              autoFocus
            />
            {linkResults.suggested.length === 0 && linkResults.rest.length === 0 ? (
              <div className={styles.pickerEmpty}>
                {dbNames.length === 0
                  ? 'Your ingredient database hasn’t loaded on this device yet.'
                  : `Nothing matching “${linkQuery}”.`}
              </div>
            ) : (
              <>
                {linkResults.suggested.length > 0 && (
                  <>
                    <div className={styles.pickerGroup}>Suggested for this row</div>
                    <ul className={styles.pickerList}>
                      {linkResults.suggested.map(name => (
                        <li key={`s-${name}`}>
                          <button className={styles.pickerItem} onClick={() => setLink(key, name)}>{name}</button>
                        </li>
                      ))}
                    </ul>
                    <div className={styles.pickerGroup}>All your ingredients</div>
                  </>
                )}
                <ul className={styles.pickerList}>
                  {linkResults.rest.map(name => (
                    <li key={name}>
                      <button className={styles.pickerItem} onClick={() => setLink(key, name)}>{name}</button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  // The ONE popup for a row: its temp and time fields at the top, then the time
  // notes, your recipes, spices and the ingredient link. It used to be two
  // things — the name expanded the row inline, the numbers opened a separate
  // edit screen — so the same row had two different places to look.
  //
  // Spices, notes and the link save the moment you change them, as before. The
  // temp/time fields save with Save, because a half-typed "4" for 400°F must
  // not land in the table, and they only write when something actually changed.
  // "+ Add" opens the same popup with the fields alone.
  const renderPopup = () => {
    const row = editingRow;
    const key = row ? airFryerKey(row.name) : '';
    const found = row ? (recipeIndex[key] || { recipes: [], weekRecipes: [] }) : null;
    const listWeek = row ? listWeekFor(row) : null;
    const heading = row ? (links[key] || row.name) : 'Add your own';
    return (
      <div
        className={styles.popupOverlay}
        onMouseDown={e => { if (e.target === e.currentTarget) closePopup(); }}
      >
        <div className={styles.popup} role="dialog" aria-modal="true" aria-label={heading}>
          <div className={styles.popupHeader}>
            <div className={styles.popupTitleWrap}>
              <h3 className={styles.popupTitle}>{heading}</h3>
              {row && (
                <div className={styles.detailMeta}>
                  <span>{row.tempF}°F · {toCelsius(row.tempF)}°C</span>
                  <span>{formatTime(row)} total</span>
                  {/* The same split the row shows, so the two read alike. */}
                  {(() => {
                    const l = cookLegs(row);
                    return l.second ? <span>{l.first} · {l.action} · {l.second}</span> : null;
                  })()}
                  {!!row.doneF && <span className={styles.doneTemp}>Done at {row.doneF}°F internal</span>}
                  {row.source === 'mine' && <span className={styles.tag}>yours</span>}
                  {row.source === 'edited' && <span className={styles.tag}>edited</span>}
                  <WeekTag week={listWeek} />
                </div>
              )}
            </div>
            <button className={styles.backBtn} onClick={closePopup}>Close</button>
            <button className={styles.saveBtn} onClick={saveEdit} disabled={!!row && !draftDirty}>Save</button>
          </div>

          <div className={styles.popupBody}>
            {renderFields()}
            {row && renderTimeNotes(key, row)}
            {row && found.recipes.length > 0 && (
              <div className={styles.recipeMap}>
                <div className={styles.recipeMapHead}>Your recipes using this</div>
                <ul className={styles.recipeMapList}>
                  {found.recipes.map(r => (
                    <li key={r.id}>
                      {r.title}
                      {weekIds.has(r.id)
                        ? <span className={styles.weekFlag}>this week</span>
                        : recentIds.has(r.id) && <span className={styles.weekFlagLast}>last week</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {row && renderTags('spices', key)}
            {row && renderTags('oils', key)}
            {row && renderLink(key, row)}
            {/* Only where there's something of yours to undo. A built-in you
                haven't changed has nothing to reset or delete — the ✕ on the
                row hides it. */}
            {row && (row.source === 'mine' || row.source === 'edited') && (
              <button className={styles.dangerBtn} onClick={() => removeMine(row)}>
                {row.source === 'edited' ? 'Reset to the built-in time' : 'Delete this one'}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  // Turning the stop on splits the current total into rounds (halves, or what
  // the stop text says); turning it off keeps the total and drops the rounds.
  const setPause = (yes) => {
    if (yes === editing.pause) return;
    if (yes) {
      const stop = hasMidCookStop(editing.stop) ? editing.stop
        : hasMidCookStop(editingRow?.stop) ? editingRow.stop : DEFAULT_STOP;
      const rounds = roundsDraft(splitMinutes({ stop, min: editing.min, max: editing.max }));
      setEditing({ ...editing, pause: true, stop, rounds, ...(roundsTotal(rounds) || {}) });
    } else {
      // Back to what the row said if it never paused, so Yes → No on a
      // "No flip" row isn't an edit.
      const stop = editingRow && !hasMidCookStop(editingRow.stop) ? (editingRow.stop ?? '') : 'No flip';
      setEditing({ ...editing, pause: false, stop, rounds: null });
    }
  };

  const setRound = (field, value) => {
    const rounds = { ...(editing.rounds || {}), [field]: value };
    setEditing({ ...editing, rounds, ...(roundsTotal(rounds) || {}) });
  };

  // The temp/time/category fields, inside the popup.
  const renderFields = () => (
      <div className={styles.popupFields}>
        <label className={styles.label}>Ingredient</label>
        <input
          className={styles.input}
          value={editing.name}
          onChange={e => setEditing({ ...editing, name: e.target.value })}
          placeholder="Halloumi"
          autoFocus={!editing.original}
        />

        <label className={styles.label}>Category</label>
        <select
          className={styles.input}
          value={editing.cat}
          onChange={e => setEditing({ ...editing, cat: e.target.value })}
        >
          {AIR_FRYER_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
        </select>

        <div className={styles.editGrid}>
          <div>
            <label className={styles.label}>Temp °F</label>
            <input className={styles.input} type="number" inputMode="numeric" value={editing.tempF}
              onChange={e => setEditing({ ...editing, tempF: e.target.value })} placeholder="400" />
          </div>
          <div>
            <label className={styles.label}>Min</label>
            <input className={styles.input} type="number" inputMode="decimal" step="0.5" value={editing.min}
              readOnly={editing.pause} title={editing.pause ? 'The two rounds below add up to this' : undefined}
              onChange={e => setEditing({ ...editing, min: e.target.value })} placeholder="10" />
          </div>
          <div>
            <label className={styles.label}>Max</label>
            <input className={styles.input} type="number" inputMode="decimal" step="0.5" value={editing.max}
              readOnly={editing.pause} title={editing.pause ? 'The two rounds below add up to this' : undefined}
              onChange={e => setEditing({ ...editing, max: e.target.value })} placeholder="12" />
          </div>
          <div>
            <label className={styles.label}>Done °F</label>
            <input className={styles.input} type="number" inputMode="numeric" value={editing.doneF}
              onChange={e => setEditing({ ...editing, doneF: e.target.value })} placeholder="—" />
          </div>
        </div>

        {/* Yes / No first, because whether you stop at all is the question;
            what you do and when only matter once the answer is yes. */}
        <label className={styles.label} id="af-pause-label">Stop mid-cook?</label>
        <div className={styles.pauseToggle} role="radiogroup" aria-labelledby="af-pause-label">
          {[['Yes', true], ['No', false]].map(([label, yes]) => (
            <button
              key={label}
              type="button"
              role="radio"
              aria-checked={editing.pause === yes}
              className={`${styles.pauseBtn} ${editing.pause === yes ? styles.pauseBtnOn : ''}`}
              onClick={() => setPause(yes)}
            >{label}</button>
          ))}
        </div>

        {editing.pause && (
          <>
            {/* Short on purpose — it has to read at a glance from across the
                kitchen, in a column sized for about "Shake every 8 min". */}
            <label className={styles.label}>Stop to flip / shake</label>
            <input
              className={styles.input}
              value={editing.stop}
              onChange={e => setEditing({ ...editing, stop: e.target.value })}
              placeholder={DEFAULT_STOP}
              maxLength={18}
            />

            {/* The two rounds either side of the stop. Min / Max above are
                their sum, so the total and the split can't disagree. */}
            <div className={styles.roundsGrid}>
              {[['first', 'First round'], ['second', 'Second round']].map(([which, title]) => (
                <div key={which} className={styles.roundBox}>
                  <div className={styles.roundTitle}>{title}</div>
                  <div className={styles.roundInputs}>
                    <div>
                      <label className={styles.label}>Min</label>
                      <input className={styles.input} type="number" inputMode="decimal" step="0.5" min="0"
                        aria-label={`${title} min`}
                        value={editing.rounds?.[`${which}Min`] ?? ''}
                        onChange={e => setRound(`${which}Min`, e.target.value)} placeholder="5" />
                    </div>
                    <div>
                      <label className={styles.label}>Max</label>
                      <input className={styles.input} type="number" inputMode="decimal" step="0.5" min="0"
                        aria-label={`${title} max`}
                        value={editing.rounds?.[`${which}Max`] ?? ''}
                        onChange={e => setRound(`${which}Max`, e.target.value)} placeholder="6" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <label className={styles.label}>Note</label>
        <textarea
          className={styles.textarea}
          value={editing.note}
          onChange={e => setEditing({ ...editing, note: e.target.value })}
          placeholder="Shake halfway. Spray the breading."
          rows={3}
        />
      </div>
  );

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <button className={styles.backBtn} onClick={onClose}>← Back</button>
        <h2 className={styles.title}>Air fryer</h2>
        {/* One link, to this table, that needs no account. The state is on the
            button: "Link on" is how you find out from across the room that the
            table is public without having to open anything. */}
        <button
          className={shareToken ? styles.shareBtnOn : styles.shareBtn}
          onClick={() => (sharePanel ? setSharePanel(false) : openShare())}
          aria-expanded={sharePanel}
        >
          {shareToken ? 'Link on' : 'Share'}
        </button>
        <button className={styles.addBtn} onClick={() => startEdit(null)}>+ Add</button>
      </div>

      {sharePanel && (
        <div className={styles.sharePanel}>
          <div className={styles.shareTitle}>A link to this table — no login needed</div>
          <p className={styles.shareBlurb}>
            Whoever opens it sees this table as it is right now, including your
            spices, oils and time notes. Edit a row and the link updates itself —
            there’s nothing to re-send.
          </p>
          {shareUrl ? (
            <>
              <div className={styles.shareRow}>
                <input
                  className={styles.shareInput}
                  value={shareUrl}
                  readOnly
                  onFocus={e => e.target.select()}
                  aria-label="Public link to your air fryer table"
                />
                <button className={styles.shareCopy} onClick={copyShare}>
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className={styles.shareActions}>
                <a className={styles.shareOpen} href={shareUrl} target="_blank" rel="noreferrer">
                  Open it
                </a>
                <button className={styles.shareOff} onClick={stopShare} disabled={shareBusy}>
                  Turn the link off
                </button>
              </div>
            </>
          ) : (
            <div className={styles.shareBlurb}>{shareBusy ? 'Making the link…' : 'No link yet.'}</div>
          )}
          {shareError && <div className={styles.shareError}>{shareError}</div>}
        </div>
      )}

      <input
        className={styles.search}
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder="Search — salmon, wings, frozen fries…"
        type="search"
        autoComplete="off"
      />

      <div className={styles.chips}>
        <button
          className={`${styles.chip} ${!cat ? styles.chipOn : ''}`}
          onClick={() => setCat('')}
        >All</button>
        {liveCats.map(c => (
          <button
            key={c}
            className={`${styles.chip} ${cat === c ? styles.chipOn : ''}`}
            onClick={() => setCat(cat === c ? '' : c)}
          >{c}</button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div className={styles.empty}>
          {query.trim() ? (
            <>
              Nothing for “{query}”.
              <button className={styles.linkBtn} onClick={() => { startEdit({ ...BLANK, name: query.trim() }); }}>
                Add it
              </button>
            </>
          ) : (
            // Reachable now that rows can be hidden — an empty list with a
            // "Nothing for “”" message would just look broken.
            'Nothing here. Anything you hid can be brought back below.'
          )}
        </div>
      ) : (
        // Scrolls sideways when the window is narrower than the columns, so the
        // grid keeps its lines instead of cells piling onto each other.
        <div className={styles.tableScroll}>
          {/* The week's food first, under its own heading. Without the heading
              the reordering just looks like a broken alphabetical sort. */}
          {weekRows.length > 0 && (
            <>
              <div className={styles.groupHead}>
                In your shopping lists · this week &amp; last week
                <span className={styles.groupCount}>{weekRows.length}</span>
              </div>
              {tableHead}
              <ul className={styles.list}>{weekRows.map(renderRow)}</ul>
              {restRows.length > 0 && <div className={styles.groupHead}>Everything else</div>}
            </>
          )}
          {restRows.length > 0 && (
            <>
              {weekRows.length === 0 && tableHead}
              <ul className={styles.list}>{restRows.map(renderRow)}</ul>
            </>
          )}
        </div>
      )}

      {/* Hidden rows are recoverable, and visibly so. A hide you can't find
          your way back from is a delete with extra steps. */}
      {hiddenCount > 0 && (
        <button className={styles.hiddenChip} onClick={() => setShowHidden(v => !v)}>
          {showHidden
            ? `Hide the ${hiddenCount} hidden again`
            : `${hiddenCount} hidden · show`}
        </button>
      )}

      {/* The rules that apply to everything. Collapsed by default: you know them
          after the first week, and they'd otherwise push the search box down
          the screen every single time you open this. */}
      <button className={styles.rulesToggle} onClick={() => setShowRules(v => !v)}>
        {showRules ? 'Hide the basics' : 'The basics'}
      </button>
      {showRules && (
        <ul className={styles.rules}>
          {AIR_FRYER_RULES.map(r => <li key={r}>{r}</li>)}
        </ul>
      )}
      {editing && renderPopup()}
    </div>
  );
}
