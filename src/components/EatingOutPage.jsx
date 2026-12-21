import React, { useState, useEffect, useMemo, useCallback, useRef, createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
import { doc, onSnapshot } from 'firebase/firestore';
import { MapContainer, TileLayer, Marker, Popup } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { db } from '../firebase';
import { findDuplicateSpots, duplicateReason, findExistingMatches } from '../utils/duplicateSpots';
import { saveOwnerRestaurants, saveOwnerEatingOutLists, saveField, loadField, subscribeRestaurants, subscribeSpotVisits } from '../utils/firestoreSync';
import {
  subItemGroupKey, sanitizeSubItemLists, addSubItem, removeSubItem, cleanSubScores,
  subScoreSummary, subItemRows, applySubScore, setSubItemLevels, levelLabel, LEVEL_COUNT,
} from '../utils/ratingSubItems';
import { visitStatsByPlace } from '../utils/spotVisits';
import { healthyByLongestSince } from '../utils/healthyPlaces';
import { recentPlaces } from '../utils/recentPlaces';
import { lastVisitDays, shortAgo, rowRatings } from '../utils/listRowSummary';
import { shouldSuggestVisited } from '../utils/visitedSuggestion';
import {
  isSteakhouse, guysNightPatch, guysNightSections,
  guysNightDates, addGuysNightDatePatch, removeGuysNightDatePatch, formatGuysNightDate,
  isGuysNightNext, guysNightNextChanges, guysNightAvailability, guysNightAvailabilityPatch,
} from '../utils/guysNight';
import {
  splitTsv,
  detectHasHeader,
  autoDetectMapping,
  applyMapping,
  partitionDuplicates,
  ratingLabelToStars,
  IMPORT_FIELDS,
} from '../utils/restaurantImport';
import { downloadRestaurantsCsv } from '../utils/restaurantExport';
import { spotCategories, withMergedCategories, mergeCategoryLists, groupSpotsByCategory } from '../utils/spotCategories';
import { categorizePatch } from '../utils/categorizePatch';
import { categoriesForBuckets } from '../utils/bucketCategorySuggestions';
import { frequencyExempt, frequencyOptionsFor, allowedFrequency } from '../utils/spotFrequency';
import { categorizeCompletion, inCategorizePopulation, isCategorized, categorizeGaps } from '../utils/categorizeCompletion';
import { locationsFromGeocode, mergeLocations } from '../utils/spotLocations';
import { readMapColors, writeMapColors } from '../utils/mapColors';
import { saveSpotForOwner, saveEatingOutOrder, subscribeSpotComments, addSpotComment, deleteSpotComment, subscribeSpotRatings, subscribeEatingOutRatings, setEatingOutRating, saveRatingSubItemLists, spotPhotoDocId, loadSpotImageAt, saveSpotImageAt, deleteSpotImageAt } from '../utils/firestoreSync';
// Canvas resize helper shared with the exercise-photo uploader — same ≤800px
// JPEG budget, so a spot photo can't push its doc near Firestore's 1 MB cap.
import { compressImage, rotateDataUrl } from '../utils/exerciseImages';
import { EatingOutFriendsPanel } from './EatingOutFriendsPanel';
import { isDrinkingSpot } from '../utils/drinkingSpots';
import styles from './EatingOutPage.module.css';

const VISITED_COLOR = '#10b981';
const WANT_COLOR = '#f59e0b';
// "Hold off" — somewhere you've decided to leave alone for now. Grey, so it
// recedes on the map next to the two live statuses.
const HOLD_COLOR = '#9ca3af';
const JOANNE_COLOR = '#ec4899';
// Default starting view for the map — Williamsburg, Brooklyn at a
// neighborhood-level zoom. Used regardless of geocoded points so the
// view feels personal instead of auto-fitting to outliers.
const DEFAULT_MAP_CENTER = [40.7081, -73.9571];
const DEFAULT_MAP_ZOOM = 13;

// Coerce lat/lng to a finite number. Older records (CSV imports, manual
// Firestore edits) sometimes stored coordinates as strings — accept both
// so the map and the geocode-candidate count agree on "has coords".
function coerceCoord(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (v == null || v === '') return NaN;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : NaN;
}
function hasValidCoords(r) {
  return Number.isFinite(coerceCoord(r?.lat)) && Number.isFinite(coerceCoord(r?.lng));
}

// Mirrors isGoogleMapsUrl in api/extract-restaurant.js — the importer's test for
// "this link IS a Google Maps place", covering google.<tld>/maps,
// maps.google.<tld> and both short forms.
const GOOGLE_MAPS_URL_RE = /(?:\/\/|\.)(?:google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i;

/**
 * Where "Google Maps" on a spot should send you.
 *
 * A spot imported FROM Google Maps already carries that link, and the place's
 * own page beats anything a search can reconstruct, so it wins outright.
 *
 * Failing that, search the NAME near the pin (`/search/<name>/@lat,lng,17z`)
 * rather than searching name + address blind: half these rows are bars and
 * taquerias whose names repeat across a city, and the coordinates are the one
 * thing that says which one you meant. Address search is for the rows with no
 * coordinates, and bare coordinates for the ones with no name worth searching.
 */
/**
 * A plain Google web search for the spot — its name plus where it is, so a
 * common name ("Sweetgreen", "The Bar") lands on the right place. Used by the
 * categorize prompt, where you're deciding what a place IS and want its menu,
 * reviews and photos, not just a pin.
 */
function googleSearchUrl(r) {
  const name = (r?.name || '').trim();
  if (!name) return null;
  const where = (r?.address || '').trim() || (r?.locations || []).find(Boolean) || '';
  return `https://www.google.com/search?q=${encodeURIComponent([name, where].filter(Boolean).join(' '))}`;
}

function googleMapsUrl(r) {
  const own = (r?.url || '').trim();
  if (own && GOOGLE_MAPS_URL_RE.test(own)) return own;
  const name = (r?.name || '').trim();
  const address = (r?.address || '').trim();
  const hasCoords = Number.isFinite(r?.lat) && Number.isFinite(r?.lng);
  if (name && hasCoords) {
    return `https://www.google.com/maps/search/${encodeURIComponent(name)}/@${r.lat},${r.lng},17z`;
  }
  const query = [name, address].filter(Boolean).join(', ');
  if (query) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  if (hasCoords) return `https://www.google.com/maps/search/?api=1&query=${r.lat},${r.lng}`;
  return null;
}

function makeMarkerIcon(color) {
  return L.divIcon({
    className: 'restaurant-marker',
    html: `<span style="display:block;width:18px;height:18px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.4);"></span>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    popupAnchor: [0, -10],
  });
}


// The ★ Next spot (isNextSpot) as a star rather than a dot: a different SHAPE,
// not just a different colour, so it reads among a map full of amber
// want-to-try dots without anyone having to tell two ambers apart. Larger than
// the dots and drawn on top of them (zIndexOffset on the Marker).
const NEXT_STAR_SIZE = 30;
const NEXT_STAR_PATH = 'M12 1.8l3.1 6.6 7.2.9-5.3 5 1.4 7.1L12 17.9l-6.4 3.5 1.4-7.1-5.3-5 7.2-.9z';
function makeNextIcon(color) {
  return L.divIcon({
    className: 'restaurant-marker restaurant-marker-next',
    html: `<svg width="${NEXT_STAR_SIZE}" height="${NEXT_STAR_SIZE}" viewBox="0 0 24 24" `
      + `style="display:block;overflow:visible;filter:drop-shadow(0 1px 2px rgba(0,0,0,0.45));">`
      + `<path d="${NEXT_STAR_PATH}" fill="${color}" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
    iconSize: [NEXT_STAR_SIZE, NEXT_STAR_SIZE],
    iconAnchor: [NEXT_STAR_SIZE / 2, NEXT_STAR_SIZE / 2],
    popupAnchor: [0, -NEXT_STAR_SIZE / 2],
  });
}

// ONE map category per spot, in marker priority: the ★ Next star first (it's
// the one decision on the map), then Joanne, then Hold off, then been-to
// (status visited OR a lastVisit), else want-to-try. The legend toggles these
// same categories, so what you switch off is exactly what you see disappear.
// ⚠️ MIRRORED on mobile (PrepDay eating-out RestaurantMap) — keep the order identical.
function mapCategoryOf(r) {
  if (isNextSpot(r)) return 'next';
  if (r?.takenJoanne) return 'joanne';
  if (r?.status === 'hold-off') return 'hold';
  if (hasBeenVisited(r)) return 'visited';
  return 'want';
}
// Map dot colours per category — the defaults; each viewer can recolour them
// from the legend (utils/mapColors.js, remembered in this browser). The ★ Next
// star defaults to the want-to-try amber: its SHAPE is what sets it apart.
const DEFAULT_MAP_COLORS = {
  want: WANT_COLOR, next: WANT_COLOR, visited: VISITED_COLOR, hold: HOLD_COLOR, joanne: JOANNE_COLOR,
};
// One Leaflet icon per category for a colour set. Built once per colour change
// (useMemo in the map), not per marker.
function markerIconsFor(colors) {
  return {
    next: makeNextIcon(colors.next),
    joanne: makeMarkerIcon(colors.joanne),
    hold: makeMarkerIcon(colors.hold),
    visited: makeMarkerIcon(colors.visited),
    want: makeMarkerIcon(colors.want),
  };
}

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'want-to-try', label: 'Want to try' },
  { key: 'visited', label: 'Visited' },
  { key: 'hold-off', label: 'Hold off' },
];

const STATUS_KEYS = ['want-to-try', 'visited', 'hold-off'];
// Neighborhoods listed in the filter panel before "Show all".
const NEIGHBORHOODS_SHOWN = 8;
// Anything unrecognised reads as Visited — the old two-way rule, kept so a
// spot written before Hold off existed still labels the way it always did.
export function statusLabel(status) {
  if (status === 'want-to-try') return 'Want to try';
  if (status === 'hold-off') return 'Hold off';
  return 'Visited';
}

// NEXT SPOT — the one you've decided on next, pinned to the top of the
// want-to-try list (`nextSpot: true` on the spot).
//
// Gated on the STATUS as well as the flag, on purpose: mark a spot Visited after
// you've been and it stops floating by itself, with no cleanup write needed to
// un-pin a place you've already eaten at. The stale flag is harmless — it means
// "this was next", and it comes back if you ever set the spot back to want-to-try.
export function isNextSpot(r) {
  return !!r?.nextSpot && r?.status === 'want-to-try';
}

// Higher-level buckets a spot can belong to. A spot can be in SEVERAL (a brewpub
// is Lunch/Dinner and Drinking), stored as `buckets: string[]`. This replaces the
// old single-valued `mealType`; see bucketsOf for the migration.
//
// The list is USER-EDITABLE (stored on users/{uid}.eatingOutBuckets, shared with
// mobile). DEFAULT_BUCKETS is the seed used until the user has saved their own.
const DEFAULT_BUCKETS = [
  { key: 'breakfast', label: 'Breakfast', icon: '🍳' },
  { key: 'lunch-dinner', label: 'Lunch / Dinner', icon: '🍽️' },
  { key: 'dessert', label: 'Dessert', icon: '🍰' },
  { key: 'drinking', label: 'Drinking', icon: '🍸' },
  { key: 'coffee', label: 'Coffee', icon: '☕' },
  { key: 'going-out', label: 'Going Out', icon: '🎉' },
];
// Module-level mirror of the active list, so the plain helpers below stay
// call-site-compatible. The page updates it via applyBucketConfig whenever the
// config loads or is edited — always from a snapshot/event callback (which is
// then followed by a state update to re-render), never during render itself.
let BUCKETS = DEFAULT_BUCKETS.slice();
const DRINK_HIDING_VIEWS = new Set(['list', 'recent', 'rankings', 'try-next', 'joanne', 'healthy']);
let BUCKET_KEYS = new Set(BUCKETS.map(b => b.key));
const bucketLabel = (key) => BUCKETS.find(b => b.key === key)?.label || '';

// Keep only well-formed {key,label,icon}; drop blanks and duplicate keys.
// `ratingCategories` is optional and only carried when it has usable rows —
// an absent one means "use the built-in set for this bucket".
function sanitizeBucketConfig(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const b of list) {
    if (!b || typeof b !== 'object') continue;
    const key = typeof b.key === 'string' ? b.key.trim() : '';
    const label = typeof b.label === 'string' ? b.label.trim() : '';
    if (!key || !label || seen.has(key)) continue;
    seen.add(key);
    const bucket = { key, label, icon: (typeof b.icon === 'string' && b.icon.trim()) ? b.icon.trim() : '🍴' };
    const cats = sanitizeRatingCategories(b.ratingCategories);
    if (cats.length) bucket.ratingCategories = cats;
    out.push(bucket);
  }
  return out;
}
// The effective list: a saved config, else the defaults.
function effectiveBucketConfig(list) {
  const clean = sanitizeBucketConfig(list);
  return clean.length ? clean : DEFAULT_BUCKETS.slice();
}
function applyBucketConfig(list) {
  BUCKETS = effectiveBucketConfig(list);
  BUCKET_KEYS = new Set(BUCKETS.map(b => b.key));
}
// Slugify a label into a stable, unique key. Frozen once assigned so later
// renames never orphan the spots already tagged with it.
function makeBucketKey(label, used) {
  let base = (label || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!base) base = 'bucket';
  let key = base;
  let n = 2;
  while (used.has(key)) key = `${base}-${n++}`;
  used.add(key);
  return key;
}

// A spot's buckets, migrating from the legacy single `mealType` when the array
// isn't there yet. The old 'other'/'all' values have no bucket equivalent, so
// those spots read as unsorted (empty) — findable via the Unsorted filter and
// reassignable in bulk.
function bucketsOf(r) {
  if (Array.isArray(r.buckets)) return r.buckets.filter(k => BUCKET_KEYS.has(k));
  if (r.mealType && BUCKET_KEYS.has(r.mealType)) return [r.mealType];
  return [];
}

const FREQUENCIES = [
  { key: 'regular', label: 'Regular' },
  { key: 'special', label: 'Special' },
  { key: 'retired', label: 'Retired' },
];

// How a spot tends to leave you, stored as `health` on the record.
//
// One optional tag, not a question every spot has to answer (2026-09-29: the
// "Unhealthy" option was dropped and health stopped counting toward filing).
// Untagged just means untagged.
const HEALTH_OPTIONS = [
  { key: 'healthy', label: 'Healthy', icon: '🥗' },
];

/**
 * A place you've been but never filed.
 *
 * Frequency is what the list is FOR — "somewhere we go a lot" is the question
 * you actually ask it — and a visited spot without one is invisible to the
 * regular/special views. Health is NOT required: "Healthy" is an optional tag
 * you add to some places, and an untagged place is just untagged (there is no
 * "Unhealthy" any more — see HEALTH_OPTIONS).
 *
 * Only visited spots: a want-to-try you've never been to has nothing to say
 * about how it leaves you or how often you'd go, so nagging about it would be
 * noise on the majority of the list.
 *
 * `retired` counts as filed — it's a deliberate answer to the frequency
 * question, just not one of the two positive ones.
 */
function hasBeenVisited(r) {
  return r?.status === 'visited' || !!r?.lastVisit;
}
/**
 * Filing the backlog, one place at a time.
 *
 * 213 of 218 visited spots arrived unfiled, and that is not a job anybody does
 * by opening 213 cards and finding the two fields on each. This asks the two
 * questions on their own, big enough to answer without reading, and moves on by
 * itself once both are answered.
 *
 * Every answer is saved the moment it's tapped rather than at the end: a
 * backlog this size gets done in several sittings, and losing a sitting's work
 * to a closed tab would mean it never gets done at all.
 */
function FileSpotsModal({ queue, onApply, onClose }) {
  const [i, setI] = useState(0);
  // Answers live here as well as on the record so the buttons stay lit while
  // the write is in flight — the underlying list updates a moment later.
  const [answers, setAnswers] = useState({});
  const spot = queue[i];
  if (!spot) return null;

  const current = answers[spot.id] || { health: healthOf(spot), frequency: spot.frequency || '' };
  const done = !!current.frequency;

  const answer = (patch) => {
    const next = { ...current, ...patch };
    setAnswers(a => ({ ...a, [spot.id]: next }));
    onApply(spot, patch);
    // Auto-advance on the frequency answer — the only required one. Tapping
    // the optional Healthy tag never advances, so it can be set either way round.
    if (patch.frequency && i < queue.length - 1) {
      setTimeout(() => setI(n => n + 1), 180);
    }
  };

  return (
    <div className={styles.fileBackdrop} onClick={onClose}>
      <div className={styles.fileCard} onClick={e => e.stopPropagation()}>
        <div className={styles.fileProgress}>
          {i + 1} of {queue.length}
          <button className={styles.fileClose} onClick={onClose}>Done for now</button>
        </div>
        <div className={styles.fileBar}>
          <div className={styles.fileBarFill} style={{ width: `${((i + 1) / queue.length) * 100}%` }} />
        </div>

        <h3 className={styles.fileName}>{spot.name}</h3>
        {(spot.cuisines?.length > 0 || spot.address) && (
          <p className={styles.fileMeta}>
            {[...(spot.cuisines || []), spot.address].filter(Boolean).join(' · ')}
          </p>
        )}

        <div className={styles.fileLabel}>How often?</div>
        <div className={styles.fileRow}>
          {FREQUENCIES.map(f => (
            <button
              key={f.key}
              className={`${styles.fileBtn} ${current.frequency === f.key ? styles.fileBtnOn : ''}`}
              onClick={() => answer({ frequency: f.key })}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className={styles.fileLabel}>Optional</div>
        <div className={styles.fileRow}>
          {HEALTH_OPTIONS.map(h => (
            <button
              key={h.key}
              className={`${styles.fileBtn} ${current.health === h.key ? styles.fileBtnOn : ''}`}
              onClick={() => answer({ health: current.health === h.key ? '' : h.key })}
            >
              <span className={styles.fileBtnIcon}>{h.icon}</span>{h.label}
            </button>
          ))}
        </div>

        <div className={styles.fileNav}>
          <button className={styles.fileNavBtn} disabled={i === 0} onClick={() => setI(n => n - 1)}>Back</button>
          <button className={styles.fileNavBtn} onClick={() => setI(n => Math.min(queue.length - 1, n + 1))}>
            {done ? 'Next' : 'Skip'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The banner. Null when there's nothing to say, so it costs no space. */
function unfiledNotice(unfiled, onFile) {
  if (!unfiled || unfiled.length === 0) return null;
  const names = unfiled.slice(0, 6).map(r => r.name).filter(Boolean);
  return (
    <div className={styles.unfiledBanner}>
      <strong>
        ⚠ {unfiled.length} visited {unfiled.length === 1 ? 'place has' : 'places have'} no frequency set
      </strong>
      {names.length > 0 && (
        <span className={styles.unfiledNames}>
          {names.join(', ')}{unfiled.length > names.length ? `, +${unfiled.length - names.length} more` : ''}
        </span>
      )}
      <span className={styles.unfiledWhy}>
        The regular/special views skip them until they're filed.
      </span>
      {onFile && (
        <button className={styles.unfiledBtn} onClick={() => onFile(unfiled)}>
          File {unfiled.length === 1 ? 'it' : `them (${unfiled.length})`} — one tap each
        </button>
      )}
    </div>
  );
}

function missingCategories(r) {
  if (!hasBeenVisited(r)) return [];
  const gaps = [];
  // Drinking / Going Out places have no frequency to file — utils/spotFrequency.
  if (!String(r?.frequency || '').trim() && !frequencyExempt(bucketsOf(r))) gaps.push('frequency');
  return gaps;
}

/**
 * A spot's health tag, migrating from the legacy `dietTags` array.
 *
 * `dietTags` is free text from the original spreadsheet import — a column
 * matching /healthy/i, holding things like "Healthy", "Unhealthy", "Workout".
 * It was written by the importer, carried by the exporter, and rendered
 * absolutely nowhere, so that judgement has been sitting in the data invisibly.
 * Reading it here means an existing library arrives already tagged instead of
 * asking you to redo work you did in the sheet.
 *
 * Same lazy migration as bucketsOf does for `mealType`: nothing is rewritten
 * until you edit a spot, at which point both fields are saved in step.
 *
 * "unhealthy" contains "healthy", so it is tested first and across the whole
 * array — otherwise a spot tagged both ways reads as healthy by luck of order.
 */
function healthOf(r) {
  // Only "healthy" is a tag now. A legacy "unhealthy" (field or dietTags)
  // reads as untagged rather than being deleted from the record.
  const v = String(r?.health || '').trim().toLowerCase();
  if (v === 'healthy') return 'healthy';
  if (v) return '';
  const tags = (Array.isArray(r?.dietTags) ? r.dietTags : []).map(t => String(t || '').toLowerCase());
  // "unhealthy" contains "healthy", so a spot tagged unhealthy is not healthy.
  if (tags.some(t => t.includes('unhealthy'))) return '';
  if (tags.some(t => t.includes('healthy'))) return 'healthy';
  return '';
}
function healthOption(key) {
  return HEALTH_OPTIONS.find(h => h.key === key) || null;
}

/**
 * `dietTags` with its health entry replaced to match the picker.
 *
 * Kept in sync the way `mealType` is kept in sync with `buckets`: the CSV
 * exporter and the importer both still speak dietTags, and anything else in
 * there (a "Workout" tag) is not ours to throw away.
 */
function syncDietTags(existing, health) {
  const kept = (Array.isArray(existing) ? existing : [])
    .filter(t => !String(t || '').trim().toLowerCase().includes('healthy'));
  const label = healthOption(health)?.label;
  const next = label ? [...kept, label] : kept;
  return next.length ? next : undefined;
}

// Whether a spot belongs to a bucket filter. 'unsorted' matches spots with no
// buckets; otherwise the bucket must be assigned, OR one of the spot's
// categories must contain the bucket's label (so a "coffee shops" category is
// still caught by the Coffee filter even on a spot that was never bucketed).
function restaurantMatchesBucket(r, bucketKey) {
  if (!bucketKey) return true;
  const buckets = bucketsOf(r);
  if (bucketKey === 'unsorted') return buckets.length === 0;
  if (buckets.includes(bucketKey)) return true;
  const term = bucketLabel(bucketKey).toLowerCase();
  return term ? spotCategories(r).some(c => c.toLowerCase().includes(term)) : false;
}

// Table view: column registry, defaults, and per-user width/visibility prefs.
const TABLE_COLUMNS = [
  { key: 'name', label: 'Name', width: 220, visible: true },
  { key: 'status', label: 'Status', width: 110, visible: true },
  { key: 'takenJoanne', label: 'Joanne', width: 70, visible: true },
  { key: 'rating', label: 'Rating', width: 120, visible: true },
  // The spot's one category list (stored as `cuisines`). The separate
  // 'categories' column went when the two lists merged; a saved pref for it is
  // simply ignored (columns are built from this registry, not from the prefs).
  { key: 'cuisines', label: 'Categories', width: 180, visible: true },
  { key: 'locations', label: 'Locations', width: 180, visible: true },
  { key: 'address', label: 'Address', width: 260, visible: true },
  { key: 'mealType', label: 'Buckets', width: 140, visible: true },
  { key: 'frequency', label: 'Frequency', width: 100, visible: true },
  { key: 'health', label: 'Health', width: 110, visible: true },
  { key: 'dish', label: 'What to order', width: 200, visible: true },
  { key: 'lastVisit', label: 'Last Visit', width: 120, visible: true },
  { key: 'notes', label: 'Notes', width: 320, visible: false },
  { key: 'url', label: 'URL', width: 240, visible: false },
];
const TABLE_PREFS_KEY = 'sunday-eating-out-table-prefs';

function loadTablePrefs() {
  try {
    const raw = localStorage.getItem(TABLE_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}
function saveTablePrefs(prefs) {
  try { localStorage.setItem(TABLE_PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

function cellValueFor(r, key) {
  switch (key) {
    case 'name': return r.name || '';
    case 'status': return statusLabel(r.status);
    case 'takenJoanne': return r.takenJoanne ? '✓' : r.joanneHoldOff ? 'Hold off' : '';
    case 'rating':
      if (r.rating != null) return '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating);
      return r.ratingLabel || '';
    case 'cuisines': return spotCategories(r).join(', ');
    case 'locations': return (r.locations || []).join(', ');
    case 'address': return r.address || '';
    case 'mealType': return bucketsOf(r).map(bucketLabel).filter(Boolean).join(', ');
    case 'frequency': return r.frequency
      ? r.frequency.charAt(0).toUpperCase() + r.frequency.slice(1)
      : '';
    case 'health': return healthOption(healthOf(r))?.label || '';
    case 'dish': return r.dish || '';
    case 'lastVisit': return r.lastVisit ? formatDate(r.lastVisit) : '';
    case 'notes': return r.notes || '';
    case 'url': return r.url || '';
    default: return '';
  }
}

function compareValues(a, b, key) {
  if (key === 'rating') {
    const av = typeof a.rating === 'number' ? a.rating : -1;
    const bv = typeof b.rating === 'number' ? b.rating : -1;
    return av - bv;
  }
  if (key === 'takenJoanne') {
    const j = r => (r.takenJoanne ? 2 : r.joanneHoldOff ? 1 : 0);
    return j(a) - j(b);
  }
  if (key === 'lastVisit') {
    const ad = a.lastVisit ? new Date(a.lastVisit).getTime() : 0;
    const bd = b.lastVisit ? new Date(b.lastVisit).getTime() : 0;
    return ad - bd;
  }
  return String(cellValueFor(a, key)).localeCompare(String(cellValueFor(b, key)), undefined, { sensitivity: 'base' });
}

function generateId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function haversineMiles(a, b) {
  if (!a || !b) return null;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const x = Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.asin(Math.sqrt(x));
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function StarRating({ value, onChange, size = 22 }) {
  const v = value ?? 0;
  return (
    <div className={styles.stars}>
      {[1, 2, 3, 4, 5].map(n => (
        <button
          key={n}
          type="button"
          className={styles.starBtn}
          onClick={() => onChange(value === n ? null : n)}
          aria-label={`${n} star${n > 1 ? 's' : ''}`}
          style={{ fontSize: size }}
        >
          <span className={n <= v ? styles.starFilled : styles.starEmpty}>
            {n <= v ? '★' : '☆'}
          </span>
        </button>
      ))}
      {value !== null && value !== undefined && (
        <button type="button" className={styles.starsClear} onClick={() => onChange(null)}>
          Clear
        </button>
      )}
    </div>
  );
}

function TagChips({ values, onChange, suggestions, placeholder }) {
  const [draft, setDraft] = useState('');
  const draftLower = draft.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!draftLower) return [];
    return suggestions
      .filter(s => s.toLowerCase().includes(draftLower) && !values.some(v => v.toLowerCase() === s.toLowerCase()))
      .slice(0, 6);
  }, [draftLower, suggestions, values]);

  function commit(value) {
    const cleaned = (value || '').trim();
    if (!cleaned) return;
    if (values.some(v => v.toLowerCase() === cleaned.toLowerCase())) {
      setDraft('');
      return;
    }
    onChange([...values, cleaned]);
    setDraft('');
  }

  return (
    <div className={styles.tagWrap}>
      <div className={styles.chipRow}>
        {values.map(v => (
          <span key={v} className={styles.chip}>
            {v}
            <button type="button" className={styles.chipRemove} onClick={() => onChange(values.filter(x => x !== v))} aria-label="Remove tag">
              ✕
            </button>
          </span>
        ))}
      </div>
      <input
        type="text"
        className={styles.input}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit(draft);
          }
        }}
        // Commit a typed-but-not-Entered tag when the field loses focus — e.g.
        // when the user types a category and clicks Save without pressing Enter.
        onBlur={() => commit(draft)}
        placeholder={placeholder}
      />
      {filtered.length > 0 && (
        <div className={styles.suggestionRow}>
          {filtered.map(s => (
            <button
              key={s}
              type="button"
              className={styles.suggestionChip}
              // preventDefault on mousedown stops the input's onBlur from firing
              // first and committing the partial draft alongside the suggestion.
              onMouseDown={e => e.preventDefault()}
              onClick={() => commit(s)}
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * "Suggested for ☕ Coffee:" — one-tap chips under a Category field, from the
 * categories your other spots in the chosen bucket(s) use most. `suggest` is
 * the page's (buckets, exclude, skipId) → [{ name, count }] lookup.
 */
function BucketCategorySuggestions({ buckets, values, onAdd, suggest, skipId }) {
  const list = suggest ? suggest(buckets, values, skipId) : [];
  if (!buckets || buckets.length === 0 || list.length === 0) return null;
  const labels = buckets
    .map(k => BUCKETS.find(b => b.key === k))
    .filter(Boolean)
    .map(b => `${b.icon} ${b.label}`);
  return (
    <div className={styles.bucketSuggest} data-testid="bucket-category-suggestions">
      <span className={styles.bucketSuggestLabel}>Suggested for {labels.join(' + ')}:</span>
      <div className={styles.suggestionRow}>
        {list.map(s => (
          <button
            key={s.name}
            type="button"
            className={styles.suggestionChip}
            title={`${s.count} ${s.count === 1 ? 'place' : 'places'} in this bucket`}
            onClick={() => onAdd(s.name)}
          >
            + {s.name}
          </button>
        ))}
      </div>
    </div>
  );
}

// Editor for the per-restaurant "meals" list (what you order here, with macros).
// Each meal: { id, name, calories, protein, carbs, fat, source: 'manual'|'ai' }.
// Used inside EditModal; the parent owns the `meals` array via value/onChange.
function MealsEditor({ value, onChange, restaurantName }) {
  const meals = value || [];
  const [name, setName] = useState('');
  const [cal, setCal] = useState('');
  const [protein, setProtein] = useState('');
  const [carbs, setCarbs] = useState('');
  const [fat, setFat] = useState('');
  const [usedAi, setUsedAi] = useState(false);
  const [estimating, setEstimating] = useState(false);

  async function handleEstimate() {
    const n = name.trim();
    if (!n) { alert('Type the meal name first.'); return; }
    setEstimating(true);
    try {
      const ctx = restaurantName?.trim() ? ` at ${restaurantName.trim()}` : '';
      const res = await fetch('/api/generate-recipe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: `Estimate the nutrition for this restaurant meal: "${n}"${ctx}. `
            + `Give a realistic estimate for a single serving as it would be served at a restaurant. `
            + `Return exactly 1 recipe object. Set the title to a clean name for the meal. Set servings to 1. `
            + `Include macrosPerServing with calories, protein, carbs, and fat.`,
          count: 1,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to estimate.');
      }
      const data = await res.json();
      const m = (data.recipes || [])[0]?.macrosPerServing || {};
      setCal(Math.round(m.calories) || '');
      setProtein(Math.round(m.protein) || '');
      setCarbs(Math.round(m.carbs) || '');
      setFat(Math.round(m.fat) || '');
      setUsedAi(true);
    } catch (err) {
      alert(`AI estimate failed: ${err.message || 'try again'}`);
    } finally {
      setEstimating(false);
    }
  }

  function addMeal() {
    const n = name.trim();
    if (!n) { alert('Meal needs a name.'); return; }
    onChange([
      ...meals,
      {
        id: generateId(),
        name: n,
        calories: Number(cal) || 0,
        protein: Number(protein) || 0,
        carbs: Number(carbs) || 0,
        fat: Number(fat) || 0,
        source: usedAi ? 'ai' : 'manual',
      },
    ]);
    setName(''); setCal(''); setProtein(''); setCarbs(''); setFat(''); setUsedAi(false);
  }

  // Manually editing a macro means it's no longer a pure AI estimate.
  const macroInput = (val, set) => (
    <input
      type="number"
      className={styles.input}
      value={val}
      onChange={e => { set(e.target.value); setUsedAi(false); }}
      style={{ width: 64, padding: '0.35rem 0.4rem' }}
      min="0"
    />
  );

  return (
    <div className={styles.mealsEditor}>
      {meals.length > 0 && (
        <div className={styles.mealsList}>
          {meals.map(m => (
            <div key={m.id} className={styles.mealRow}>
              <span className={styles.mealRowName}>
                {m.name}{m.source === 'ai' ? ' ✨' : ''}
              </span>
              <span className={styles.mealRowMacros}>
                {Math.round(m.calories) || 0} cal · {Math.round(m.protein) || 0}p · {Math.round(m.carbs) || 0}c · {Math.round(m.fat) || 0}f
              </span>
              <button
                type="button"
                className={styles.chipRemove}
                onClick={() => onChange(meals.filter(x => x.id !== m.id))}
                aria-label="Remove meal"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <input
        type="text"
        className={styles.input}
        value={name}
        onChange={e => setName(e.target.value)}
        placeholder="Meal name, e.g. Spinach & feta pizza"
      />
      <div className={styles.mealMacroRow}>
        <label className={styles.mealMacroField}><span>Cal</span>{macroInput(cal, setCal)}</label>
        <label className={styles.mealMacroField}><span>Protein</span>{macroInput(protein, setProtein)}</label>
        <label className={styles.mealMacroField}><span>Carbs</span>{macroInput(carbs, setCarbs)}</label>
        <label className={styles.mealMacroField}><span>Fat</span>{macroInput(fat, setFat)}</label>
      </div>
      <div className={styles.mealsEditorActions}>
        <button type="button" className={styles.secondaryBtn} onClick={handleEstimate} disabled={estimating || !name.trim()}>
          {estimating ? 'Estimating…' : '✨ AI estimate'}
        </button>
        <button type="button" className={styles.fetchBtn} onClick={addMeal} disabled={!name.trim()}>
          + Add meal
        </button>
      </div>
    </div>
  );
}

/** Photos one spot can hold. A ceiling on the gallery, not on the doc size —
 *  each picture is its own ≤800px JPEG document. */
const MAX_SPOT_PHOTOS = 6;

/**
 * The ordered photo doc ids for a spot.
 *
 * `photos` on the record is the index. Rows saved before this existed have no
 * such field and exactly one picture, under the doc id that IS the spot id —
 * so the fallback isn't a migration, it's the same answer written down.
 */
function spotPhotoIds(spot) {
  const listed = Array.isArray(spot?.photos) ? spot.photos.filter(id => typeof id === 'string' && id) : null;
  if (listed && listed.length) return listed;
  return spot?.id ? [String(spot.id)] : [];
}

/**
 * Photo block in the restaurant editor: a gallery of pictures, each of which
 * can be turned a quarter-turn or thrown away, plus upload.
 *
 * The COVER is whichever photo sits at doc id `{spotId}` — the id the single
 * photo has always used — so the list card, the map callout and every older
 * build keep finding a picture without knowing this gallery exists. Deleting
 * the cover therefore doesn't just drop a document: the next photo is copied
 * INTO the cover id and its own doc removed, so the invariant survives.
 *
 * `onIdsChange` hands the new index up to the form, which writes it to the spot
 * on save. Photos themselves are written immediately — they're big, and a
 * half-uploaded gallery that vanishes on Cancel would be worse than one that
 * persists — so a Cancel after adding a picture keeps the picture and loses
 * only its place in the order, which the fallback above then recovers.
 */
function SpotPhotoEditor({ ownerUid, spotId, fallbackUrl, ids, onIdsChange }) {
  // [{ id, url }] in display order, cover first.
  const [shots, setShots] = useState([]);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const key = ownerUid && spotId ? `${ownerUid}__${spotId}` : '';

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    Promise.all(ids.map(id => loadSpotImageAt(ownerUid, id).then(url => ({ id, url }))))
      .then(loaded => { if (!cancelled) setShots(loaded.filter(s => s.url)); });
    return () => { cancelled = true; };
    // `ids` is deliberately not a dependency: this loads what the spot had when
    // the modal opened, and every later change is applied to `shots` in place.
    // Re-running on our own writes would refetch every picture on each edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ownerUid]);

  /** The lowest doc id not currently taken — reuses the gaps deletes leave. */
  const nextFreeId = (taken) => {
    for (let i = 0; i < MAX_SPOT_PHOTOS; i++) {
      const id = spotPhotoDocId(spotId, i);
      if (!taken.has(id)) return id;
    }
    return null;
  };

  const handleFiles = async (fileList) => {
    const files = [...(fileList || [])];
    if (!files.length) return;
    setBusy(true);
    try {
      let current = shots;
      const room = MAX_SPOT_PHOTOS - current.length;
      if (files.length > room) {
        alert(`Room for ${room} more photo${room === 1 ? '' : 's'} on this place — the rest were skipped.`);
      }
      for (const file of files.slice(0, Math.max(0, room))) {
        const taken = new Set(current.map(s => s.id));
        const id = nextFreeId(taken);
        if (!id) break;
        const dataUrl = await compressImage(file);
        await saveSpotImageAt(ownerUid, id, dataUrl);
        current = [...current, { id, url: dataUrl }];
      }
      setShots(current);
      onIdsChange(current.map(s => s.id));
    } catch (err) {
      alert(`Couldn't save that photo — ${err?.message || 'try again'}`);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = ''; // let the same file be re-picked
    }
  };

  const handleRotate = async (id) => {
    const shot = shots.find(s => s.id === id);
    if (!shot) return;
    setBusy(true);
    try {
      const turned = await rotateDataUrl(shot.url, 1);
      await saveSpotImageAt(ownerUid, id, turned);
      setShots(prev => prev.map(s => (s.id === id ? { ...s, url: turned } : s)));
    } catch (err) {
      alert(`Couldn't turn that photo — ${err?.message || 'try again'}`);
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (id) => {
    if (!window.confirm('Remove this photo?')) return;
    setBusy(true);
    try {
      const remaining = shots.filter(s => s.id !== id);
      const coverId = spotPhotoDocId(spotId, 0);
      if (id === coverId && remaining.length > 0) {
        // Promote: the next picture moves into the cover id, and its old doc goes.
        const promoted = remaining[0];
        await saveSpotImageAt(ownerUid, coverId, promoted.url);
        await deleteSpotImageAt(ownerUid, promoted.id);
        const next = [{ id: coverId, url: promoted.url }, ...remaining.slice(1)];
        setShots(next);
        onIdsChange(next.map(s => s.id));
      } else {
        await deleteSpotImageAt(ownerUid, id);
        setShots(remaining);
        onIdsChange(remaining.map(s => s.id));
      }
    } catch (err) {
      alert(`Couldn't remove it — ${err?.message || 'try again'}`);
    } finally {
      setBusy(false);
    }
  };

  const full = shots.length >= MAX_SPOT_PHOTOS;
  return (
    <>
      <label className={styles.fieldLabel}>
        Photos {shots.length > 0 && <span className={styles.hintInline}>{shots.length} of {MAX_SPOT_PHOTOS}</span>}
      </label>
      {shots.length === 0 && !fallbackUrl && <p className={styles.hintText}>No photos yet.</p>}
      {shots.length === 0 && fallbackUrl && (
        <img src={fallbackUrl} alt="" className={styles.previewImg} />
      )}
      {shots.length > 0 && (
        <div className={styles.photoGrid}>
          {shots.map((s, i) => (
            <figure key={s.id} className={styles.photoTile}>
              <img src={s.url} alt="" className={styles.photoTileImg} />
              {i === 0 && <figcaption className={styles.photoCover}>Cover</figcaption>}
              <div className={styles.photoTileBtns}>
                <button
                  type="button"
                  className={styles.photoTileBtn}
                  disabled={busy}
                  title="Turn a quarter-turn clockwise"
                  onClick={() => handleRotate(s.id)}
                >
                  ⟳
                </button>
                <button
                  type="button"
                  className={styles.photoTileBtn}
                  disabled={busy}
                  title="Remove this photo"
                  onClick={() => handleRemove(s.id)}
                >
                  ✕
                </button>
              </div>
            </figure>
          ))}
        </div>
      )}
      {shots.length > 0 && fallbackUrl && (
        <p className={styles.hintText}>Your photos are showing instead of the one pulled from the link.</p>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={e => handleFiles(e.target.files)}
      />
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button
          type="button"
          className={styles.fetchBtn}
          disabled={busy || full}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? 'Saving…' : full ? `Max ${MAX_SPOT_PHOTOS} photos` : shots.length ? 'Add photos' : 'Upload photos'}
        </button>
      </div>
    </>
  );
}

// Shared comment thread for a spot, keyed by (ownerUid, spotId). Both the owner
// and anyone they've shared the list with can read + post (Firestore rules must
// permit the `eatingOutComments` collection).
function SpotComments({ ownerUid, spotId, user }) {
  const [comments, setComments] = useState([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!ownerUid || !spotId) return undefined;
    const unsub = subscribeSpotComments(ownerUid, spotId, setComments);
    return () => { if (unsub) unsub(); };
  }, [ownerUid, spotId]);

  const submit = async () => {
    const t = text.trim();
    if (!t || !user?.uid) return;
    setBusy(true);
    try {
      await addSpotComment(ownerUid, spotId, {
        authorUid: user.uid,
        authorUsername: user.displayName || '',
        text: t,
      });
      setText('');
    } catch (err) {
      alert(`Couldn't post comment — ${err?.message || 'try again'}.\n\nIf this keeps failing, the eatingOutComments Firestore rules may not be in place yet.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className={styles.fieldLabel}>Comments</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', marginBottom: '0.5rem' }}>
        {comments.length === 0 ? (
          <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>No comments yet — start the conversation.</p>
        ) : (
          comments.map(c => (
            <div key={c.id} style={{ display: 'flex', alignItems: 'baseline', gap: '0.4rem', fontSize: '0.88rem' }}>
              <strong style={{ whiteSpace: 'nowrap' }}>
                {c.authorUid === user?.uid ? 'You' : (c.authorUsername ? `@${c.authorUsername}` : 'Friend')}:
              </strong>
              <span style={{ flex: 1, wordBreak: 'break-word' }}>{c.text}</span>
              {c.authorUid === user?.uid && (
                <button
                  type="button"
                  onClick={() => deleteSpotComment(c.id)}
                  title="Delete"
                  style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--color-text-muted)' }}
                >
                  ✕
                </button>
              )}
            </div>
          ))
        )}
      </div>
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <input
          className={styles.input}
          style={{ flex: 1 }}
          type="text"
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && submit()}
          placeholder="Add a comment…"
        />
        <button type="button" className={styles.primaryBtn} onClick={submit} disabled={busy || !text.trim()}>
          Post
        </button>
      </div>
    </div>
  );
}

// Collaborative rating categories (1–5 each). `key` is the stored field inside
// a rating doc's `scores`, `label` the UI text.
//
// The set is PER BUCKET: rating a coffee shop on the same axes as a dinner
// spot never made sense. `food` stays the universal primary-quality axis and is
// RELABELLED per bucket rather than given a new key, so a spot recategorised
// from Lunch/Dinner to Coffee keeps the votes it already has. These four keys
// are frozen for that reason; bucket-specific extras get their own.
const BASE_RATING_CATEGORIES = [
  { key: 'food', label: 'Food & Drink Quality' },
  { key: 'service', label: 'Service' },
  { key: 'atmosphere', label: 'Atmosphere' },
  { key: 'price', label: 'Price' },
];
const SERVICE_ATMOSPHERE_PRICE = [
  { key: 'service', label: 'Service' },
  { key: 'atmosphere', label: 'Atmosphere' },
  { key: 'price', label: 'Price' },
];

// Built-in defaults for the stock buckets. A bucket's own saved
// `ratingCategories` wins over this; a custom bucket with neither falls back to
// BASE_RATING_CATEGORIES.
const DEFAULT_BUCKET_RATING_CATEGORIES = {
  breakfast: [
    { key: 'food', label: 'Food' },
    { key: 'coffee', label: 'Coffee' },
    ...SERVICE_ATMOSPHERE_PRICE,
  ],
  'lunch-dinner': [{ key: 'food', label: 'Food' }, ...SERVICE_ATMOSPHERE_PRICE],
  dessert: [{ key: 'food', label: 'Dessert' }, ...SERVICE_ATMOSPHERE_PRICE],
  drinking: [{ key: 'food', label: 'Drinks' }, ...SERVICE_ATMOSPHERE_PRICE],
  coffee: [{ key: 'food', label: 'Coffee' }, ...SERVICE_ATMOSPHERE_PRICE],
  // Music gets its own key rather than relabelling `food`: on a club, an old
  // "Food & Drink Quality" vote isn't a statement about the music, and
  // relabelling it would put words in the voter's mouth. It survives as a
  // preserved row instead (see ratingCategoriesForSpot).
  'going-out': [{ key: 'music', label: 'Music & Crowd' }, ...SERVICE_ATMOSPHERE_PRICE],
};

// Keep only well-formed {key,label} pairs, first key wins.
function sanitizeRatingCategories(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const c of list) {
    if (!c || typeof c !== 'object') continue;
    const key = typeof c.key === 'string' ? c.key.trim() : '';
    const label = typeof c.label === 'string' ? c.label.trim() : '';
    if (!key || !label || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label });
  }
  return out;
}

// Slug for a user-added category. NOT uniquified across buckets on purpose: two
// buckets that both add "Vibe" should share the key so the scores mean the same
// thing and aggregate together.
function makeRatingKey(label) {
  const base = (label || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return base || 'rating';
}

/** The categories one bucket rates on. */
function bucketRatingCategories(bucketKey) {
  const saved = sanitizeRatingCategories(BUCKETS.find(b => b.key === bucketKey)?.ratingCategories);
  if (saved.length) return saved;
  return DEFAULT_BUCKET_RATING_CATEGORIES[bucketKey] || BASE_RATING_CATEGORIES;
}

// Best-known label for a stored key, for scores whose category has since been
// removed or which came from a bucket this spot is no longer in.
function ratingLabelFor(key) {
  for (const b of BUCKETS) {
    const hit = sanitizeRatingCategories(b.ratingCategories).find(c => c.key === key);
    if (hit) return hit.label;
  }
  for (const list of Object.values(DEFAULT_BUCKET_RATING_CATEGORIES)) {
    const hit = list.find(c => c.key === key);
    if (hit) return hit.label;
  }
  const base = BASE_RATING_CATEGORIES.find(c => c.key === key);
  if (base) return base.label;
  return key.replace(/-/g, ' ').replace(/^./, ch => ch.toUpperCase());
}

/**
 * The rows to show for one spot: the union of its buckets' categories, in
 * bucket order, plus any key that already has a vote but isn't in that union.
 *
 * Two buckets can label the same key differently (Breakfast calls `food`
 * "Food", Coffee calls it "Coffee") — the spot's FIRST bucket wins, so the
 * table is deterministic rather than depending on doc arrival order. The
 * trailing preserved rows are why changing a spot's buckets never loses a
 * rating: it stops being asked for, but what was already given still shows.
 */
function ratingCategoriesForSpot(r, docs) {
  const keys = bucketsOf(r || {});
  const out = [];
  const seen = new Set();
  for (const k of keys) {
    for (const c of bucketRatingCategories(k)) {
      if (seen.has(c.key)) continue;
      seen.add(c.key);
      out.push(c);
    }
  }
  if (out.length === 0) {
    for (const c of BASE_RATING_CATEGORIES) { seen.add(c.key); out.push(c); }
  }
  for (const d of docs || []) {
    for (const [key, v] of Object.entries(d?.scores || {})) {
      if (seen.has(key) || !(typeof v === 'number' && v >= 1 && v <= 5)) continue;
      seen.add(key);
      out.push({ key, label: ratingLabelFor(key), preserved: true });
    }
  }
  return out;
}

// Fold a spot's rating docs into per-category averages, an overall average,
// and the voter count. Pure — safe to call in render.
//
// Deliberately key-AGNOSTIC: it averages whatever categories were actually
// scored rather than a fixed list, so the card badge is right no matter which
// bucket's categories a spot was rated on (and a category later removed from a
// bucket still counts toward the spot's overall).
function aggregateSpotRatings(docs) {
  const acc = {};
  let voterCount = 0;
  for (const d of docs || []) {
    const s = d.scores || {};
    let rated = false;
    for (const [key, v] of Object.entries(s)) {
      if (!(typeof v === 'number' && v >= 1 && v <= 5)) continue;
      if (!acc[key]) acc[key] = { sum: 0, count: 0 };
      acc[key].sum += v;
      acc[key].count++;
      rated = true;
    }
    if (rated) voterCount++;
  }
  const perCategory = {};
  const catAvgs = [];
  for (const [key, { sum, count }] of Object.entries(acc)) {
    const avg = count ? sum / count : null;
    perCategory[key] = { avg, count };
    if (avg != null) catAvgs.push(avg);
  }
  const overall = catAvgs.length ? catAvgs.reduce((a, b) => a + b, 0) / catAvgs.length : null;
  return { perCategory, overall, voterCount };
}

const RANKING_MEDAL = { 1: '🥇', 2: '🥈', 3: '🥉' };

/**
 * What the Rankings tab can rank by: Overall, plus every category that actually
 * has a vote among the spots in view.
 *
 * Built from the data rather than a fixed list because categories are per
 * bucket now — a coffee shop is rated on Coffee, a club on Music & Crowd — so
 * which axes are rankable depends on what's on screen. Order follows the
 * buckets' own category order (so Food/Service/Atmosphere/Price lead), with
 * anything left over alphabetically.
 */
function rankMetricsFor(spots, ratingsBySpot) {
  const voted = new Set();
  for (const r of spots) {
    for (const d of ratingsBySpot[`${r._ownerUid}__${r.id}`] || []) {
      for (const [key, v] of Object.entries(d?.scores || {})) {
        if (typeof v === 'number' && v >= 1 && v <= 5) voted.add(key);
      }
    }
  }
  const order = [];
  for (const b of BUCKETS) for (const c of bucketRatingCategories(b.key)) if (!order.includes(c.key)) order.push(c.key);
  for (const c of BASE_RATING_CATEGORIES) if (!order.includes(c.key)) order.push(c.key);
  const rank = k => { const i = order.indexOf(k); return i === -1 ? order.length : i; };
  const keys = [...voted].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return [
    { key: 'overall', label: 'Overall' },
    ...keys.map(k => ({ key: k, label: ratingLabelFor(k) })),
  ];
}

/**
 * Order spots by their collaborative rating for one metric — the group average
 * across everyone who rated, i.e. the same number the ★ badge on a card shows.
 *
 * Spots nobody has rated for that metric can't be placed, so they're returned
 * separately rather than sorted to the bottom as if they'd scored zero. Ties
 * break toward the better-evidenced score (more votes), then by name so the
 * order is stable rather than dependent on filter order.
 */
function rankSpotsByRating(spots, ratingsBySpot, metric) {
  const ranked = [];
  const unrated = [];
  for (const r of spots) {
    const agg = aggregateSpotRatings(ratingsBySpot[`${r._ownerUid}__${r.id}`] || []);
    const score = metric === 'overall' ? agg.overall : agg.perCategory[metric]?.avg ?? null;
    const votes = metric === 'overall' ? agg.voterCount : agg.perCategory[metric]?.count ?? 0;
    if (score == null) unrated.push(r);
    else ranked.push({ r, score, votes, agg });
  }
  ranked.sort((a, b) => (
    b.score - a.score
    || b.votes - a.votes
    || String(a.r.name || '').localeCompare(String(b.r.name || ''))
  ));
  return { ranked, unrated };
}

/** How many spots each cuisine shows before collapsing into a "+N more" line. */
const CUISINE_TOP_N = 3;

/**
 * The same ranking, cut by cuisine — "best Thai", "best pizza" — so the answer
 * doesn't need one filter-and-look per cuisine. ("Cuisine" here is the spot's
 * category list — the UI says "By category"; the old separate `categories`
 * list is merged in at read time, see utils/spotCategories.js.)
 *
 * A spot with several cuisines is ranked under EACH of them, which is the point:
 * a place tagged Italian + Pizza is a candidate for both questions. Cuisines are
 * folded case-insensitively keeping the first-seen casing, the same way the
 * cuisine suggestions elsewhere on the page are.
 *
 * Each group carries its unrated spots too, listed under the ranked ones, so a
 * category search shows every place in it rather than only the voted-on few.
 * Cuisines with nothing rated yet still get a group (sorted after the rated
 * ones), holding just those unrated rows. Spots with no cuisine at all come
 * back separately; they are not a cuisine called "Other".
 */
function rankSpotsByCuisine(spots, ratingsBySpot, metric, topN = CUISINE_TOP_N) {
  const byCuisine = new Map();
  const noCuisine = [];
  for (const r of spots) {
    const names = (r.cuisines || []).map(c => String(c || '').trim()).filter(Boolean);
    if (names.length === 0) { noCuisine.push(r); continue; }
    for (const name of names) {
      const key = name.toLowerCase();
      if (!byCuisine.has(key)) byCuisine.set(key, { label: name, spots: [] });
      byCuisine.get(key).spots.push(r);
    }
  }

  const groups = [];
  for (const { label, spots: list } of byCuisine.values()) {
    const { ranked, unrated } = rankSpotsByRating(list, ratingsBySpot, metric);
    unrated.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    groups.push({
      label,
      top: ranked.slice(0, topN),
      rankedCount: ranked.length,
      unrated,
      unratedCount: unrated.length,
      best: ranked.length ? ranked[0].score : null,
    });
  }
  // Best cuisine first. This is the Rankings tab, so the interesting read is
  // "what am I best supplied for", not an alphabetical directory — and the
  // group you are hunting for is findable either way at this list length.
  // Groups with nothing rated sort after every rated one.
  groups.sort((a, b) => (
    (a.best == null) - (b.best == null)
    || (b.best ?? 0) - (a.best ?? 0)
    || b.rankedCount - a.rankedCount
    || a.label.localeCompare(b.label)
  ));
  return { groups, noCuisine };
}

// ── Try Next, by cuisine ─────────────────────────────────────────────────────

/** How many spots each cuisine shows before collapsing into a "+N more" line. */
const TRY_NEXT_TOP_N = 3;

/**
 * A cuisine name that is really a BUCKET key that leaked into `cuisines`.
 *
 * Buckets used to be a single `mealType` field and a lot of older rows carry
 * their bucket in the cuisine list as well — "lunch-dinner" is on 95 want-to-try
 * spots here and "drinking" on 50, which is more than every real cuisine put
 * together. Left in, those two would head the list forever and bury the actual
 * answer, so they are dropped from the grouping only. Nothing is rewritten:
 * this is a display filter over data that other surfaces still read.
 */
/**
 * Bucket keys that ARE also a kind of place, and so are allowed to stand as a
 * cuisine. A café is a coffee place and a bar is a drinking place in the same
 * sense that a trattoria is Italian; "lunch-dinner" is a time of day and never
 * an answer to "what am I in the mood for". 83 rows carry `drinking` and 11
 * carry `coffee` — without this they can only ever read as "no cuisine set".
 */
const CUISINE_LIKE_BUCKETS = new Set(['coffee', 'drinking']);

function isBucketNameNotCuisine(name) {
  const key = String(name || '').trim().toLowerCase();
  return BUCKET_KEYS.has(key) && !CUISINE_LIKE_BUCKETS.has(key);
}

/**
 * How a cuisine is spelled on screen. The two bucket words that double as
 * cuisines are stored lowercase ('drinking'), so they borrow the bucket's own
 * label and read as "Drinking" beside "Italian" instead of shouting quietly.
 */
function cuisineDisplayName(name) {
  const key = String(name || '').trim().toLowerCase();
  if (CUISINE_LIKE_BUCKETS.has(key)) return bucketLabel(key) || name;
  return name;
}

/** Cuisine names on a spot, minus the leaked bucket keys. */
function realCuisines(r) {
  return (r.cuisines || [])
    .map(c => String(c || '').trim())
    .filter(Boolean)
    .filter(c => !isBucketNameNotCuisine(c));
}

/**
 * "What should I try next?", cut by cuisine.
 *
 * Only want-to-try spots are candidates — this is a shortlist, not a directory.
 * A spot tagged Italian + Pizza appears under BOTH, same as the Rankings view:
 * it is a candidate for either craving.
 *
 * Cuisines are ordered by how long it has been since you actually ATE that
 * cuisine, computed from the `lastVisit` dates on your VISITED spots (which is
 * why `allSpots` is passed in alongside the filtered `candidates` — the answer
 * must not change just because a filter is hiding the visited half). Never-tried
 * cuisines lead, because "you have never had this" is the strongest version of
 * the question this view is asking.
 *
 * Within a cuisine the pinned Next Spot leads, then whatever has sat on the list
 * longest by `createdAt`. Rows with no `createdAt` predate the field, so they
 * sort as the oldest of all — which is what they are.
 */
function tryNextByCuisine(candidates, allSpots, topN = TRY_NEXT_TOP_N) {
  const want = candidates.filter(r => r?.status === 'want-to-try');

  // Most recent visit per cuisine, over every visited spot regardless of filter.
  const lastHad = new Map();
  for (const r of allSpots || []) {
    if (!hasBeenVisited(r) || !r.lastVisit) continue;
    for (const name of realCuisines(r)) {
      const key = name.toLowerCase();
      const cur = lastHad.get(key);
      if (cur === undefined || r.lastVisit > cur) lastHad.set(key, r.lastVisit);
    }
  }

  const byCuisine = new Map();
  const noCuisine = [];
  for (const r of want) {
    const names = realCuisines(r);
    if (names.length === 0) { noCuisine.push(r); continue; }
    for (const name of names) {
      const key = name.toLowerCase();
      if (!byCuisine.has(key)) byCuisine.set(key, { key, label: cuisineDisplayName(name), spots: [] });
      byCuisine.get(key).spots.push(r);
    }
  }

  const groups = [...byCuisine.values()].map(g => ({
    ...g,
    lastHad: lastHad.get(g.key) || null,
    spots: g.spots.slice().sort((a, b) => (
      (isNextSpot(b) ? 1 : 0) - (isNextSpot(a) ? 1 : 0)
      || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      || String(a.name || '').localeCompare(String(b.name || ''))
    )),
  }));

  // Never tried first, then longest since. Within equally-stale cuisines the one
  // with more waiting is the more useful answer.
  groups.sort((a, b) => {
    if (!a.lastHad && !b.lastHad) return b.spots.length - a.spots.length || a.label.localeCompare(b.label);
    if (!a.lastHad) return -1;
    if (!b.lastHad) return 1;
    return a.lastHad.localeCompare(b.lastHad)
      || b.spots.length - a.spots.length
      || a.label.localeCompare(b.label);
  });

  noCuisine.sort((a, b) => (
    (isNextSpot(b) ? 1 : 0) - (isNextSpot(a) ? 1 : 0)
    || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
  ));
  return { groups, noCuisine, topN };
}

/** "7 months ago" / "never tried" — the age of a cuisine, in words. */
function lastHadLabel(iso, now = new Date()) {
  if (!iso) return 'never tried';
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return 'never tried';
  const days = Math.floor((now - then) / 86400000);
  if (days <= 0) return 'had today';
  if (days === 1) return 'had yesterday';
  if (days < 31) return `last had ${days} days ago`;
  const months = Math.round(days / 30.44);
  if (months < 24) return `last had ${months} month${months === 1 ? '' : 's'} ago`;
  return `last had ${Math.floor(months / 12)} years ago`;
}

// Small read-only star row (rounds to the nearest whole star) for aggregate
// display. The interactive input reuses <StarRating/>.
function StarsStatic({ value, size = 15 }) {
  const rounded = Math.round(value || 0);
  return (
    <span className={styles.stars} style={{ gap: 1 }}>
      {[1, 2, 3, 4, 5].map(n => (
        <span key={n} className={n <= rounded ? styles.starFilled : styles.starEmpty} style={{ fontSize: size }}>
          {n <= rounded ? '★' : '☆'}
        </span>
      ))}
    </span>
  );
}

// Mean of the categories someone actually scored, or null if they scored none.
// Matches how the group `overall` is derived in aggregateSpotRatings — over
// whatever keys are present, not a fixed list.
function overallOfScores(scores) {
  const vals = Object.values(scores || {})
    .filter(v => typeof v === 'number' && v >= 1 && v <= 5);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

// Collaborative ratings for one spot: a table of the categories ITS BUCKETS
// rate on, with YOUR stars (clickable) in the first column and one read-only
// column per person who's rated it, so you can see who gave what side by side.
// The group aggregate sits above it. Keyed by (ownerUid, spotId) like the
// comment thread; each collaborator writes only their own doc (deterministic id
// in setEatingOutRating).
/**
 * Which spots you've asked to see other people's ratings for, this visit.
 *
 * Page-level rather than per-popup because the CARD BADGE has to agree with the
 * popup: covering the average inside while printing "★ 4.0 · 2" on the card
 * behind it would only look like privacy. One set, keyed `owner__spot`, read by
 * both.
 *
 * Not persisted. Being un-anchored is a fresh question each visit, and a
 * remembered "always show" would quietly undo the whole thing. Revealing does
 * stick while you stay on the page — once you've seen a score, hiding it again
 * on the card is theatre.
 *
 * No provider (a stray render outside the page) reads as "revealed", so the
 * ratings degrade to how they behaved before this existed rather than to a
 * curtain nothing can lift.
 */
const RatingRevealContext = createContext(null);

// Drinking spots the current view greys out (see hideDrinks in the page), as
// `${ownerUid}__${id}` keys. A context rather than a flag on the spot object,
// so nothing can save the flag back to Firestore.
const DimmedSpotsContext = createContext(null);
const dimKey = r => `${r?._ownerUid || ''}__${r?.id}`;
function useDimClass() {
  const dimmed = useContext(DimmedSpotsContext);
  return r => (dimmed && r && dimmed.has(dimKey(r)) ? ` ${styles.cardDimmed}` : '');
}

function useRatingReveal(ownerUid, spotId) {
  const ctx = useContext(RatingRevealContext);
  const key = `${ownerUid}__${spotId}`;
  return {
    revealed: ctx ? ctx.isRevealed(key) : true,
    setRevealed: on => ctx?.setRevealed(key, on),
  };
}

// `status` + `onMarkVisited` are only passed by the editor, where the status
// can actually change: once you've scored a spot that is still "Want to try",
// it offers to move it to Visited (the friend's-spot sheet passes neither).
function SpotRatings({ ownerUid, spotId, spot, user, status, onMarkVisited }) {
  const [docs, setDocs] = useState([]);
  // Local copy of MY scores for instant feedback; re-synced from the live doc.
  const [myScores, setMyScores] = useState({});
  // Item-by-item ratings behind a category's stars (utils/ratingSubItems.js):
  // what I gave each sub-item here, my standard sub-item lists, and the
  // category whose pop-up is open.
  const [mySubScores, setMySubScores] = useState({});
  const [subItemLists, setSubItemLists] = useState({});
  const [openCategory, setOpenCategory] = useState(null);
  // Other people's scores stay behind a curtain until you ask for them — see
  // the note above the curtain itself, and RatingRevealContext for why the
  // answer is remembered by the page rather than by this component.
  const { revealed, setRevealed } = useRatingReveal(ownerUid, spotId);

  useEffect(() => {
    if (!ownerUid || !spotId) return undefined;
    const unsub = subscribeSpotRatings(ownerUid, spotId, setDocs);
    return () => { if (unsub) unsub(); };
  }, [ownerUid, spotId]);

  const myDoc = useMemo(() => docs.find(d => d.authorUid === user?.uid), [docs, user?.uid]);
  useEffect(() => {
    setMyScores(myDoc?.scores || {});
    setMySubScores(cleanSubScores(myDoc?.subScores));
  }, [myDoc]);

  // My standard sub-items are mine, not the list owner's: they live on my own
  // user document, so they follow me onto a list someone shared with me.
  useEffect(() => {
    const uid = user?.uid;
    if (!uid) return undefined;
    let cancelled = false;
    loadField(uid, 'eatingOutRatingSubItems')
      .then(v => { if (!cancelled) setSubItemLists(sanitizeSubItemLists(v)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [user?.uid]);

  const agg = useMemo(() => aggregateSpotRatings(docs), [docs]);
  const categories = useMemo(() => ratingCategoriesForSpot(spot, docs), [spot, docs]);
  const bucketNames = useMemo(
    () => bucketsOf(spot || {}).map(bucketLabel).filter(Boolean).join(' + '),
    [spot],
  );

  // Everyone but me who has actually scored something — one table column each.
  // Sorted by name so the columns don't reshuffle as docs stream in.
  const friends = useMemo(() => (
    docs
      .filter(d => d.authorUid !== user?.uid && overallOfScores(d.scores) != null)
      .sort((a, b) => String(a.authorUsername || '').localeCompare(String(b.authorUsername || '')))
  ), [docs, user?.uid]);

  // Nothing to hide until someone else has actually scored it, so a place only
  // you have rated shows exactly as it always did — no curtain over your own
  // numbers.
  const hasOthers = friends.length > 0;
  const hidden = hasOthers && !revealed;
  const shownFriends = hidden ? [] : friends;

  const saveError = err => {
    alert(`Couldn't save your rating — ${err?.message || 'try again'}.\n\nIf this keeps failing, the eatingOutRatings Firestore rules may not be in place yet.`);
  };

  // One sub-item's stars: re-derives its category, saves both together.
  const setSubItem = (categoryKey, subKey, value) => {
    const next = applySubScore(myScores, mySubScores, categoryKey, subKey, value);
    setMyScores(next.scores); // optimistic
    setMySubScores(next.subScores);
    setEatingOutRating(ownerUid, spotId, {
      authorUid: user.uid,
      authorUsername: user.displayName || '',
      scores: next.scores,
      subScores: next.subScores,
    }).catch(saveError);
  };

  const saveSubItemLists = next => {
    setSubItemLists(next); // optimistic
    saveRatingSubItemLists(user.uid, next).catch(err => {
      alert(`Couldn't save your list of items — ${err?.message || 'try again'}.`);
    });
  };

  const setCategory = (key, value) => {
    const next = { ...myScores, [key]: value };
    setMyScores(next); // optimistic
    setEatingOutRating(ownerUid, spotId, {
      authorUid: user.uid,
      authorUsername: user.displayName || '',
      scores: next,
    }).catch(err => {
      alert(`Couldn't save your rating — ${err?.message || 'try again'}.\n\nIf this keeps failing, the eatingOutRatings Firestore rules may not be in place yet.`);
    });
  };

  const fmt = n => (n == null ? '–' : n.toFixed(1));

  return (
    <div>
      <div className={styles.fieldLabel}>Ratings</div>

      {/* Everyone else's scores sit behind this until you ask for them. Rating
          a place right after seeing what someone else gave it isn't really your
          own rating, and the whole point of scoring the same spot separately is
          two independent opinions.

          The GROUP AVERAGE is behind the same curtain, not just the per-person
          columns, because with one other rater the average hands their score
          straight back: it's (yours + theirs) / 2, and you know yours. Covering
          the columns while leaving the number that undoes them on show would
          only look like privacy. */}
      {hidden ? (
        <button
          type="button"
          // The pulse is conditional even though `hidden` already implies
          // somebody else has rated — being explicit keeps the animation tied
          // to the fact it is claiming ("there is a rating behind this"), so a
          // future change to when the curtain shows cannot leave it pulsing
          // over nothing.
          className={`${styles.ratingCurtain}${friends.length > 0 ? ` ${styles.ratingCurtainWaiting}` : ''}`}
          onClick={() => setRevealed(true)}
          aria-expanded="false"
          title="Show the group average and everyone else's scores"
        >
          <span className={styles.ratingCurtainTitle}>Tap to reveal</span>
          <span className={styles.ratingCurtainSub}>
            {friends.length === 1
              ? '1 other person has rated this'
              : `${friends.length} other people have rated this`}
          </span>
        </button>
      ) : (
        <div className={styles.ratingSummary}>
          {agg.voterCount > 0 ? (
            <>
              <div className={styles.ratingOverall}>
                <StarsStatic value={agg.overall} size={18} />
                <span className={styles.ratingOverallNum}>{fmt(agg.overall)}</span>
                <span className={styles.ratingCount}>
                  {agg.voterCount} {agg.voterCount === 1 ? 'person' : 'people'}
                </span>
                {hasOthers && (
                  <button
                    type="button"
                    className={styles.ratingRehide}
                    onClick={() => setRevealed(false)}
                    title="Hide the group average and everyone else's scores again"
                  >Hide</button>
                )}
              </div>
              <div className={styles.ratingCats}>
                {categories.map(c => (
                  <span key={c.key} className={styles.ratingCatChip}>
                    {c.label.split(' ')[0]} <strong>{fmt(agg.perCategory[c.key]?.avg)}</strong>
                  </span>
                ))}
              </div>
            </>
          ) : (
            <p className={styles.ratingEmpty}>No ratings yet — be the first.</p>
          )}
        </div>
      )}

      {/* Category × person table. Your column is the input; friends are
          read-only. Scrolls sideways rather than squeezing the star columns
          once a few people have rated. */}
      <div className={styles.ratingTableWrap}>
        <table className={styles.ratingTable}>
          <thead>
            <tr>
              <th scope="col" className={styles.ratingTableCatHead}>Category</th>
              <th scope="col" className={styles.ratingTableYouHead}>You</th>
              {shownFriends.map(f => (
                <th key={f.id} scope="col" title={f.authorUsername ? `@${f.authorUsername}` : 'Friend'}>
                  {f.authorUsername ? `@${f.authorUsername}` : 'Friend'}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {categories.map(c => (
              <tr key={c.key}>
                <th
                  scope="row"
                  className={styles.ratingTableCat}
                  title={c.preserved ? 'Rated before this spot’s buckets changed — kept so the vote isn’t lost' : undefined}
                >
                  {/* The name opens the item-by-item pop-up for this category. */}
                  <button
                    type="button"
                    className={styles.ratingCatBtn}
                    onClick={() => setOpenCategory(c)}
                    aria-haspopup="dialog"
                    title={`Rate ${c.label} item by item`}
                  >
                    {c.label}{c.preserved ? ' *' : ''}
                    {/* Only once items are rated: says the stars are their
                        average. An unrated category is just its name. */}
                    {subScoreSummary(mySubScores[c.key]).count > 0 && (
                      <span className={styles.ratingCatBtnHint}>
                        {subScoreSummary(mySubScores[c.key]).count} rated
                      </span>
                    )}
                  </button>
                </th>
                <td className={styles.ratingTableYou}>
                  {/* Stars that come from sub-items are changed through the
                      items: a tap here opens them instead of overwriting the
                      average they add up to. */}
                  <StarRating
                    value={myScores[c.key] ?? null}
                    onChange={v => (subScoreSummary(mySubScores[c.key]).count > 0 ? setOpenCategory(c) : setCategory(c.key, v))}
                    size={18}
                  />
                </td>
                {shownFriends.map(f => {
                  const v = f.scores?.[c.key];
                  const rated = typeof v === 'number' && v >= 1 && v <= 5;
                  return (
                    <td key={f.id} className={styles.ratingTableFriend}>
                      {rated
                        ? <StarsStatic value={v} size={14} />
                        : <span className={styles.ratingTableBlank}>–</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className={styles.ratingTableCat}>Overall</th>
              <td className={styles.ratingTableYou}>{fmt(overallOfScores(myScores))}</td>
              {shownFriends.map(f => (
                <td key={f.id} className={styles.ratingTableFriend}>{fmt(overallOfScores(f.scores))}</td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      <p className={styles.ratingTableHint}>
        Tap your stars to rate — saves as you go. Tap the same star again to clear it.
        {' '}Tap a category&rsquo;s name to rate it item by item; its stars become the average.
        {' '}An item can use five levels you name instead of stars.
        {' '}{bucketNames
          ? `Categories come from the ${bucketNames} bucket${bucketsOf(spot || {}).length > 1 ? 's' : ''} — change them under ✎ Edit buckets.`
          : 'Put this spot in a bucket to rate it on that bucket’s categories.'}
        {categories.some(c => c.preserved) && ' Rows marked * were rated under a different bucket and are kept for the record.'}
      </p>
      {onMarkVisited && shouldSuggestVisited(status, myScores) && (
        <div className={styles.visitedSuggest} role="status" data-testid="visited-suggestion">
          <span>You&rsquo;ve rated this place but it&rsquo;s still on <strong>Want to try</strong>. Been there?</span>
          <button type="button" className={styles.visitedSuggestBtn} onClick={onMarkVisited}>
            Mark visited
          </button>
        </div>
      )}
      {openCategory && (
        <RatingSubItemsPopup
          category={openCategory}
          spotName={spot?.name || ''}
          lists={subItemLists}
          subScores={mySubScores[openCategory.key]}
          categoryScore={myScores[openCategory.key] ?? null}
          onRate={(subKey, value) => setSubItem(openCategory.key, subKey, value)}
          onListsChange={saveSubItemLists}
          onClose={() => setOpenCategory(null)}
        />
      )}
    </div>
  );
}

/**
 * Rate one category item by item (utils/ratingSubItems.js).
 *
 * The items are your STANDARD list for that category — added here once,
 * offered on every spot — each with its own stars for this spot. The category
 * gets their average.
 *
 * Portalled to <body> because it opens from inside the spot's own modal, whose
 * scroll area would clip it. React still bubbles events through a portal to
 * the component tree, so every click is stopped here: otherwise a tap in this
 * pop-up would reach the spot modal's backdrop handler and close the spot.
 */
function RatingSubItemsPopup({ category, spotName, lists, subScores, categoryScore, onRate, onListsChange, onClose }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  // The item whose five level names are being typed, and the draft names.
  const [naming, setNaming] = useState(null);
  const [levelDraft, setLevelDraft] = useState([]);
  const group = subItemGroupKey(category.label);
  const rows = subItemRows(lists, group, subScores);
  const summary = subScoreSummary(subScores);

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const add = e => {
    e.preventDefault();
    const res = addSubItem(lists, group, draft);
    if (res.error) { setError(res.error); return; }
    setError('');
    setDraft('');
    onListsChange(res.lists);
  };

  return createPortal(
    <div className={styles.subItemsOverlay} onClick={e => { e.stopPropagation(); onClose(); }}>
      <div
        className={styles.subItemsDialog}
        role="dialog"
        aria-modal="true"
        aria-label={`Rate ${category.label} item by item`}
        onClick={e => e.stopPropagation()}
      >
        <div className={styles.subItemsHeader}>
          <div>
            <h3 className={styles.subItemsTitle}>{category.label}</h3>
            {spotName && <div className={styles.subItemsSpot}>{spotName}</div>}
          </div>
          <button type="button" className={styles.subItemsClose} onClick={onClose} aria-label="Close">×</button>
        </div>

        {rows.length === 0 ? (
          <p className={styles.subItemsEmpty}>
            No items yet. Add the things you judge {category.label} on — they become your standard list,
            ready to rate on every spot.
          </p>
        ) : (
          <ul className={styles.subItemsList}>
            {rows.map(row => {
              const value = subScores?.[row.key] ?? null;
              const steps = Array.from({ length: LEVEL_COUNT }, (_, i) => i + 1);
              return (
                <li key={row.key} className={styles.subItemsRow}>
                  <span className={styles.subItemsName}>
                    {row.label}
                    {row.removed && <span className={styles.subItemsRemovedTag}>no longer on your list</span>}
                  </span>
                  {row.levels ? (
                    // Named levels: pick a name instead of a star count. The
                    // first is 1 and the fifth is 5, so it averages like stars.
                    <div className={styles.subItemsLevels} role="group" aria-label={`${row.label} level`}>
                      {steps.map(n => (
                        <button
                          key={n}
                          type="button"
                          aria-pressed={value === n}
                          className={`${styles.subItemsLevel}${value === n ? ` ${styles.subItemsLevelOn}` : ''}`}
                          onClick={() => onRate(row.key, value === n ? null : n)}
                          title={`Counts as ${n} of ${LEVEL_COUNT}`}
                        >{levelLabel(row, n)}</button>
                      ))}
                    </div>
                  ) : (
                    <StarRating value={value} onChange={v => onRate(row.key, v)} size={20} />
                  )}
                  {!row.removed && (
                    <>
                      <button
                        type="button"
                        className={styles.subItemsNameLevels}
                        onClick={() => {
                          if (naming === row.key) { setNaming(null); return; }
                          setNaming(row.key);
                          setLevelDraft(steps.map(n => row.levels?.[n - 1] || ''));
                        }}
                        aria-expanded={naming === row.key}
                        title="Type a name for each of the five levels instead of using stars"
                      >{row.levels ? 'Edit levels' : 'Name levels'}</button>
                      <button
                        type="button"
                        className={styles.subItemsRemove}
                        onClick={() => onListsChange(removeSubItem(lists, group, row.key))}
                        aria-label={`Remove ${row.label} from your standard list`}
                        title="Remove from your standard list (ratings already given are kept)"
                      >×</button>
                    </>
                  )}
                  {naming === row.key && (
                    <form
                      className={styles.subItemsLevelForm}
                      onSubmit={e => {
                        e.preventDefault();
                        onListsChange(setSubItemLevels(lists, group, row.key, levelDraft));
                        setNaming(null);
                      }}
                    >
                      <p className={styles.subItemsLevelHelp}>
                        Name each level, lowest to highest. You&rsquo;ll pick one instead of stars, and it
                        counts 1 to 5 toward {category.label}. Leave them all blank to go back to stars.
                      </p>
                      {steps.map(n => (
                        <label key={n} className={styles.subItemsLevelField}>
                          <span className={styles.subItemsLevelNum}>{n}</span>
                          <input
                            className={styles.subItemsInput}
                            value={levelDraft[n - 1] || ''}
                            onChange={e => setLevelDraft(prev => steps.map(i => (i === n ? e.target.value : (prev[i - 1] || ''))))}
                            aria-label={`${row.label} level ${n}`}
                            maxLength={24}
                          />
                        </label>
                      ))}
                      <div className={styles.subItemsLevelActions}>
                        {row.levels && (
                          <button
                            type="button"
                            className={styles.subItemsAddBtn}
                            onClick={() => { onListsChange(setSubItemLevels(lists, group, row.key, [])); setNaming(null); }}
                          >Use stars</button>
                        )}
                        <button type="button" className={styles.subItemsAddBtn} onClick={() => setNaming(null)}>Cancel</button>
                        <button type="submit" className={styles.subItemsDone}>Save levels</button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <form className={styles.subItemsAdd} onSubmit={add}>
          <input
            className={styles.subItemsInput}
            value={draft}
            onChange={e => { setDraft(e.target.value); setError(''); }}
            placeholder="Add an item"
            aria-label={`New ${category.label} item`}
            maxLength={40}
          />
          <button type="submit" className={styles.subItemsAddBtn}>Add</button>
        </form>
        {error && <p className={styles.subItemsError} role="alert">{error}</p>}

        <div className={styles.subItemsFooter}>
          <div className={styles.subItemsResult} aria-live="polite">
            {summary.count > 0 ? (
              <>
                <StarsStatic value={categoryScore} size={18} />
                <span>
                  <strong>{categoryScore ?? '–'}</strong> for {category.label}
                  {' '}· average {summary.average.toFixed(1)} of {summary.count} item{summary.count === 1 ? '' : 's'}
                </span>
              </>
            ) : (
              <span className={styles.subItemsMuted}>
                {categoryScore != null
                  ? `${category.label} is ${categoryScore} from its own stars. Rate an item and the average takes over.`
                  : 'Rate an item and its average becomes the category’s stars.'}
              </span>
            )}
          </div>
          <button type="button" className={styles.subItemsDone} onClick={onClose}>Done</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Read-only gallery for a spot: the picture you're looking at, with the rest as
 * thumbnails under it when there's more than one. Falls back to the image
 * scraped from the place's link when nobody has uploaded anything.
 *
 * Only for surfaces that open ONE spot. The list cards deliberately don't read
 * uploaded photos at all — a doc read per row would cost hundreds of reads to
 * scroll a list — and that stays true with six photos per place as it was
 * with one.
 */
function SpotPhotoStrip({ ownerUid, spot, fallbackUrl }) {
  const [urls, setUrls] = useState([]);
  const [active, setActive] = useState(0);
  const ids = spotPhotoIds(spot);
  const key = ownerUid && spot?.id ? `${ownerUid}__${spot.id}` : '';

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    setActive(0);
    Promise.all(ids.map(id => loadSpotImageAt(ownerUid, id)))
      .then(loaded => { if (!cancelled) setUrls(loaded.filter(Boolean)); });
    return () => { cancelled = true; };
    // Keyed on the spot, not on `ids` — a fresh array every render would make
    // this refetch every picture on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ownerUid]);

  const shown = urls[active] || urls[0] || fallbackUrl || '';
  if (!shown) return null;
  return (
    <div>
      <img src={shown} alt="" className={styles.previewImg} />
      {urls.length > 1 && (
        <div className={styles.photoThumbs}>
          {urls.map((u, i) => (
            <button
              type="button"
              key={u.slice(-24) + i}
              className={`${styles.photoThumb}${i === active ? ` ${styles.photoThumbActive}` : ''}`}
              onClick={() => setActive(i)}
              aria-label={`Photo ${i + 1} of ${urls.length}`}
            >
              <img src={u} alt="" className={styles.photoThumbImg} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Detail sheet for a spot a FRIEND added: their info, the shared ratings and
// the comment thread — plus Edit, since a shared list is collaborative.
/* "3 visits · $142" — what Wealth Architect has logged against a spot. */
function visitsSummary(stats) {
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(stats.total);
  return `${stats.count} ${stats.count === 1 ? 'visit' : 'visits'} · ${money}`;
}

/* The visits logged against a spot from card charges in Wealth Architect.
   Shown only on your own spots (the edit popup, under Last visit): amounts
   live in a private document. */
function SpotVisits({ stats }) {
  if (!stats?.count) return null;
  const money = n => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
  return (
    <div style={{ fontSize: '0.85rem' }}>
      <strong>Visits</strong>
      <span style={{ color: 'var(--color-text-muted)' }}> · {visitsSummary(stats)} · from your card charges</span>
      <ul style={{ margin: '0.35rem 0 0', paddingLeft: '1.1rem', maxHeight: 160, overflowY: 'auto' }}>
        {stats.visits.map(v => (
          <li key={v.externalId}>
            {formatDate(`${v.date}T12:00:00`)} — {money(v.amount)}
            {v.merchant && <span style={{ color: 'var(--color-text-muted)' }}> · {v.merchant}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SpotDetailModal({ spot, user, onClose, onEdit, visitStats }) {
  const meta = [
    (spot.cuisines || []).join(', '),
    (spot.locations || []).join(', '),
    statusLabel(spot.status),
  ].filter(Boolean).join(' · ');
  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={styles.modal} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>
            {spot.name}
            {spot._ownerUsername && (
              <span style={{ marginLeft: '0.5rem', fontSize: '0.8rem', fontWeight: 500, color: 'var(--color-text-muted)' }}>
                shared by @{spot._ownerUsername}
              </span>
            )}
          </h2>
          <button type="button" className={styles.iconBtn} onClick={onClose}>✕</button>
        </div>
        <div className={styles.modalBody} style={{ gap: '1rem' }}>
          <SpotPhotoStrip ownerUid={spot._ownerUid} spot={spot} fallbackUrl={spot.imageUrl} />
          {meta && <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--color-text-muted)' }}>{meta}</p>}
          {spot.dish && <p style={{ margin: 0, fontSize: '0.9rem' }}><strong>What to order:</strong> {spot.dish}</p>}
          {spot.notes && <p style={{ margin: 0, fontSize: '0.9rem' }}>{spot.notes}</p>}
          {spot.url && (
            <a href={spot.url} target="_blank" rel="noreferrer" style={{ fontSize: '0.85rem' }}>Open link ↗</a>
          )}
          <SpotVisits stats={visitStats} />
          <SpotRatings key={`${spot._ownerUid}__${spot.id}`} ownerUid={spot._ownerUid} spotId={spot.id} spot={spot} user={user} />
          <SpotComments ownerUid={spot._ownerUid} spotId={spot.id} user={user} />
        </div>
        <div className={styles.modalFooter}>
          {/* Editing lives behind this sheet rather than replacing it: a
              friend's card should still lead to the ratings and comments. */}
          {onEdit && (
            <button type="button" className={styles.secondaryBtn} onClick={onEdit}>Edit</button>
          )}
          <span className={styles.footerSpacer} />
          <button type="button" className={styles.primaryBtn} onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

/** Amber notice on the Add form: this place looks like one you already have. */
function AlreadyOnListWarning({ matches, onOpen }) {
  if (!matches || matches.length === 0) return null;
  const why = by => (by.includes('link') ? 'same link' : by.includes('name') && by.includes('address') ? 'same name and address'
    : by.includes('name') ? 'same name' : 'same address');
  return (
    <div className={styles.alreadyOnList} role="alert" data-testid="already-on-list">
      <strong>⚠ Already on your list</strong>
      {matches.slice(0, 3).map(({ spot, by }) => (
        <div key={`${spot._ownerUid || ''}:${spot.id}`} className={styles.alreadyOnListRow}>
          <span>
            {spot.name || 'Untitled'}
            {(spot.locations || [])[0] ? ` · ${spot.locations[0]}` : ''}
            {' · '}{spot.status === 'visited' ? 'Visited' : spot.status === 'hold-off' ? 'Hold off' : 'Want to try'}
            <span className={styles.alreadyOnListWhy}> ({why(by)})</span>
          </span>
          {onOpen && (
            <button type="button" className={styles.alreadyOnListOpen} onClick={() => onOpen(spot)}>Open it</button>
          )}
        </div>
      ))}
    </div>
  );
}

function EditModal({ initial, onSave, onClose, onDelete, cuisineSuggestions, locationSuggestions, user, visitStats, suggestCategories, existingSpots = null, onOpenExisting = null }) {
  const [name, setName] = useState(initial.name || '');
  const [url, setUrl] = useState(initial.url || '');
  const [imageUrl, setImageUrl] = useState(initial.imageUrl || '');
  const [description, setDescription] = useState(initial.description || '');
  const [notes, setNotes] = useState(initial.notes || '');
  // The spot's one category list (stored as `cuisines`; any pre-merge
  // `categories` are folded in — see utils/spotCategories.js).
  const [cuisines, setCuisines] = useState(() => spotCategories(initial));
  const [locations, setLocations] = useState(initial.locations || []);
  const [rating, setRating] = useState(initial.rating ?? null);
  const [ratingLabel, setRatingLabel] = useState(initial.ratingLabel || '');
  const [status, setStatus] = useState(initial.status || 'want-to-try');
  const [nextSpot, setNextSpot] = useState(!!initial.nextSpot);
  const [takenJoanne, setTakenJoanne] = useState(!!initial.takenJoanne);
  // "Holding off" on taking Joanne here — the third answer beside taken / not
  // yet. Its own true-or-absent field (joanneHoldOff) rather than a new value
  // of takenJoanne, which Rally and older builds read as a plain boolean.
  const [joanneHoldOff, setJoanneHoldOff] = useState(!initial.takenJoanne && !!initial.joanneHoldOff);
  // Guys Night Out (utils/guysNight.js): done there with the guys, or ruled
  // out for it. Same true-or-absent pair as the Joanne fields.
  const [guysNightDone, setGuysNightDone] = useState(!!initial.guysNightDone);
  const [guysNightSkip, setGuysNightSkip] = useState(!initial.guysNightDone && !!initial.guysNightSkip);
  const [buckets, setBuckets] = useState(() => bucketsOf(initial));
  // Photo doc ids, in display order. The pictures are written as they're added;
  // this index rides along with the rest of the form and lands on save.
  const [photoIds, setPhotoIds] = useState(() => spotPhotoIds(initial));
  const [frequency, setFrequency] = useState(initial.frequency || '');
  const [health, setHealth] = useState(() => healthOf(initial));
  const [dish, setDish] = useState(initial.dish || '');
  const [meals, setMeals] = useState(Array.isArray(initial.meals) ? initial.meals : []);
  const [address, setAddress] = useState(initial.address || '');
  const [coords, setCoords] = useState(
    initial.lat != null && initial.lng != null ? { lat: initial.lat, lng: initial.lng } : null,
  );
  const [lastVisit, setLastVisit] = useState(initial.lastVisit ? initial.lastVisit.slice(0, 10) : '');
  const [extracting, setExtracting] = useState(false);
  // Where an imported name came from, when that isn't obvious — a name heard in
  // a TikTok's audio is a guess off speech and deserves a second look before
  // it's saved as a spot.
  const [extractNote, setExtractNote] = useState('');
  const [geocoding, setGeocoding] = useState(false);

  /**
   * Fill in Neighborhoods / cities from an address, unless the form already has
   * some — an import shouldn't overwrite what you typed.
   *
   * Best-effort by design: this runs as a side errand of extracting or looking
   * up, so a geocoder that is slow, rate-limited or simply doesn't recognise the
   * address must cost nothing. It returns quietly and the field stays empty,
   * exactly as before this existed.
   */
  async function fillLocationsFrom(addr, existingOnForm) {
    const a = (addr || '').trim();
    if (!a || (existingOnForm || []).length > 0) return;
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(a)}`);
      const data = await res.json();
      if (!res.ok || !data?.address) return;
      const derived = locationsFromGeocode(data.address, locationSuggestions);
      if (derived.length > 0) setLocations(prev => mergeLocations(prev, derived));
    } catch {
      /* the spot saves fine without a neighborhood */
    }
  }

  // Adding a place that's already on the list (usually an import of a spot you
  // saved before). Only on Add — an edit is the existing row itself.
  const alreadyOnList = useMemo(
    () => (!initial.id && existingSpots ? findExistingMatches({ name, address, url }, existingSpots) : []),
    [initial.id, existingSpots, name, address, url],
  );

  async function handleExtract() {
    const trimmed = (url || '').trim();
    if (!trimmed) {
      alert('Paste a URL first.');
      return;
    }
    setExtracting(true);
    setExtractNote('');
    try {
      // The cuisine vocabulary goes along so a guessed cuisine comes back spelled
      // the way this user already tags spots, not as a near-duplicate.
      const vocab = (cuisineSuggestions || []).join(',');
      const res = await fetch(`/api/extract-restaurant?url=${encodeURIComponent(trimmed)}&cuisines=${encodeURIComponent(vocab)}`);
      const data = await res.json();
      if (data?.name && !name.trim()) setName(data.name);
      if (Array.isArray(data?.cuisines) && data.cuisines.length > 0 && cuisines.length === 0) {
        setCuisines(data.cuisines);
      }
      if (data?.imageUrl && !imageUrl) setImageUrl(data.imageUrl);
      if (data?.description && !description) setDescription(data.description);
      if (data?.address && !address.trim()) setAddress(data.address);
      // The address the import just found is the one to file under — read from
      // `data`, not the `address` state, which this render still sees as empty.
      await fillLocationsFrom(data?.address || address, locations);
      // Google Maps extraction returns lat/lng — populate coords so we can
      // skip the Lookup step entirely.
      if (typeof data?.lat === 'number' && typeof data?.lng === 'number' && !coords) {
        setCoords({ lat: data.lat, lng: data.lng });
      }
      // A name nobody wrote down, taken off the soundtrack: say so, and quote
      // what was heard, so a mis-heard name is caught here and not months later.
      if (data?.nameSource === 'audio' && data?.name) {
        setExtractNote(
          data.nameQuote
            ? `Heard in the video: “${data.nameQuote}” — check the name before saving.`
            : 'Name heard in the video — check it before saving.'
        );
      } else if (data?.source === 'tiktok' && !data?.name) {
        setExtractNote(
          data?.heardAudio
            ? 'Listened to the video, but nobody named the place — type the name in.'
            : data?.audioUnavailable
              ? "Couldn't listen to this video — type the name in."
              : "Couldn't read or hear a name in this video — type the name in."
        );
      }
      const hasAnything = data?.name || data?.imageUrl || data?.address
        || (typeof data?.lat === 'number' && typeof data?.lng === 'number');
      if (!hasAnything) {
        alert("Couldn't find anything — type a name in.");
      }
    } catch (err) {
      alert(`Fetch failed: ${err.message || 'try again'}`);
    } finally {
      setExtracting(false);
    }
  }

  async function handleGeocode() {
    const a = (address || '').trim();
    if (!a) {
      alert('Type an address first.');
      return;
    }
    setGeocoding(true);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(a)}`);
      const data = await res.json();
      if (res.ok && typeof data.lat === 'number' && typeof data.lng === 'number') {
        setCoords({ lat: data.lat, lng: data.lng });
        // Same response already carries the address parts, so filing the spot
        // under its neighborhood costs no extra request here.
        if (data.address && locations.length === 0) {
          const derived = locationsFromGeocode(data.address, locationSuggestions);
          if (derived.length > 0) setLocations(prev => mergeLocations(prev, derived));
        }
        if (data.displayName && data.displayName !== a) {
          // Don't overwrite the user's typed string, but show what we matched.
          alert(`Matched: ${data.displayName}`);
        }
      } else {
        alert(data.error || 'No results for that address.');
      }
    } catch (err) {
      alert(`Geocode failed: ${err.message || 'try again'}`);
    } finally {
      setGeocoding(false);
    }
  }

  function handleSave() {
    const cleanedName = name.trim();
    if (!cleanedName) {
      alert('Restaurants need a name.');
      return;
    }
    const now = new Date().toISOString();
    onSave({
      id: initial.id || generateId(),
      name: cleanedName,
      url: url.trim() || undefined,
      imageUrl: imageUrl.trim() || undefined,
      description: description.trim() || undefined,
      notes: notes.trim() || undefined,
      // One category list. `categories` is the pre-merge field, cleared on
      // every save so a category removed here can't come back from it.
      cuisines: spotCategories({ cuisines }),
      locations,
      categories: [],
      rating,
      ratingLabel: ratingLabel.trim() || undefined,
      status,
      // Only meaningful on a want-to-try spot; dropped otherwise so a visited
      // spot never carries a stale pin into the sort.
      nextSpot: status === 'want-to-try' && nextSpot ? true : undefined,
      buckets: buckets.length ? buckets : undefined,
      // Keep the legacy single field in sync so consumers that still read it
      // (CSV export, older mobile builds) get the primary bucket.
      mealType: buckets[0] || undefined,
      // The gallery's index. A single photo is left implicit — it lives at the
      // doc id that is the spot id, which is exactly what spotPhotoIds falls
      // back to, so the field only appears once there's more than one.
      photos: photoIds.length > 1 ? photoIds : undefined,
      frequency: allowedFrequency(buckets, frequency),
      health: health || undefined,
      dish: dish.trim() || undefined,
      meals: meals.length ? meals : undefined,
      address: address.trim() || undefined,
      lat: coords?.lat,
      lng: coords?.lng,
      lastVisit: lastVisit ? new Date(lastVisit + 'T12:00:00').toISOString() : undefined,
      takenJoanne: takenJoanne || undefined,
      joanneHoldOff: (!takenJoanne && joanneHoldOff) || undefined,
      guysNightDone: guysNightDone || undefined,
      guysNightSkip: (!guysNightDone && guysNightSkip) || undefined,
      // Edited on the Guys Night tab, not here — carried through so a save
      // from this form doesn't drop them.
      guysNightDates: initial.guysNightDates,
      guysNightNext: initial.guysNightNext,
      guysNightAvailable: initial.guysNightAvailable,
      // Health is written to both the new field and the legacy array, so CSV
      // export and the importer keep agreeing with the picker.
      dietTags: syncDietTags(initial.dietTags, health),
      meatTags: initial.meatTags,
      createdAt: initial.createdAt || now,
      updatedAt: now,
    });
  }

  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={styles.modal} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>{initial.id ? 'Edit restaurant' : 'Add restaurant'}</h2>
          <button type="button" className={styles.iconBtn} onClick={onClose}>✕</button>
        </div>
        <div className={styles.modalBody}>
          <label className={styles.fieldLabel}>URL</label>
          <div className={styles.urlRow}>
            <input
              type="url"
              className={styles.input}
              value={url}
              onChange={e => setUrl(e.target.value)}
              placeholder="https://www.instagram.com/p/..."
            />
            <button type="button" className={styles.fetchBtn} onClick={handleExtract} disabled={extracting}>
              {extracting ? 'Fetching…' : 'Fetch'}
            </button>
          </div>
          {extracting && /tiktok\.com/i.test(url) && (
            <p className={styles.extractNote}>Reading the caption, and listening to the video if it doesn't name the place…</p>
          )}
          {extractNote && !extracting && (
            <p className={styles.extractNote}>{extractNote}</p>
          )}

          {/* Photos are keyed by the place's id, so a brand-new one shows just
              the link preview until it's saved. Written under the OWNER's uid,
              so a photo added to a shared spot lands on their list. */}
          {initial.id && user?.uid ? (
            <SpotPhotoEditor
              ownerUid={initial._ownerUid || user.uid}
              spotId={initial.id}
              fallbackUrl={imageUrl}
              ids={photoIds}
              onIdsChange={setPhotoIds}
            />
          ) : imageUrl ? (
            <>
              <label className={styles.fieldLabel}>Preview</label>
              <img src={imageUrl} alt="" className={styles.previewImg} />
              {!initial.id && <p className={styles.hintText}>Save this place to add your own photo.</p>}
            </>
          ) : null}

          <label className={styles.fieldLabel}>Name</label>
          <input
            type="text"
            className={styles.input}
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="Restaurant name"
          />
          <AlreadyOnListWarning
            matches={alreadyOnList}
            onOpen={onOpenExisting}
          />
          {/* Built from what's typed in the form, not the saved spot, so it works
              while adding a new place too. New tab, so the popup stays put. */}
          {(() => {
            const searchUrl = googleSearchUrl({ name, address, locations });
            return searchUrl ? (
              <a
                className={`${styles.fileSearchBtn} ${styles.editSearchBtn}`}
                href={searchUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Search Google ↗
              </a>
            ) : null;
          })()}

          <label className={styles.fieldLabel}>Address</label>
          <div className={styles.urlRow}>
            <input
              type="text"
              className={styles.input}
              value={address}
              onChange={e => { setAddress(e.target.value); setCoords(null); }}
              placeholder="123 Main St, Brooklyn, NY"
            />
            <button type="button" className={styles.fetchBtn} onClick={handleGeocode} disabled={geocoding}>
              {geocoding ? 'Locating…' : 'Lookup'}
            </button>
          </div>
          {coords && (
            <p className={styles.hintText}>
              ✓ Geocoded — {coords.lat.toFixed(4)}, {coords.lng.toFixed(4)}
            </p>
          )}

          <label className={styles.fieldLabel}>Categories</label>
          <TagChips
            values={cuisines}
            onChange={setCuisines}
            suggestions={cuisineSuggestions}
            placeholder="Type a category and press Enter"
          />
          <BucketCategorySuggestions
            buckets={buckets}
            values={cuisines}
            onAdd={name => setCuisines(prev => [...prev, name])}
            suggest={suggestCategories}
            skipId={initial.id}
          />

          <label className={styles.fieldLabel}>Neighborhoods / cities</label>
          <TagChips
            values={locations}
            onChange={setLocations}
            suggestions={locationSuggestions}
            placeholder="Type a location and press Enter"
          />

          <label className={styles.fieldLabel}>Buckets</label>
          <div className={styles.statusRow}>
            {BUCKETS.map(b => (
              <button
                key={b.key}
                type="button"
                className={`${styles.statusBtn} ${buckets.includes(b.key) ? styles.statusBtnActive : ''}`}
                onClick={() => setBuckets(prev => prev.includes(b.key)
                  ? prev.filter(k => k !== b.key)
                  : [...prev, b.key])}
              >
                {b.icon} {b.label}
              </button>
            ))}
          </div>

          <label className={styles.fieldLabel}>Frequency</label>
          <div className={styles.statusRow}>
            <button
              type="button"
              className={`${styles.statusBtn} ${!frequency ? styles.statusBtnActive : ''}`}
              onClick={() => setFrequency('')}
            >
              —
            </button>
            {frequencyOptionsFor(buckets, FREQUENCIES).map(f => (
              <button
                key={f.key}
                type="button"
                className={`${styles.statusBtn} ${frequency === f.key ? styles.statusBtnActive : ''}`}
                onClick={() => setFrequency(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>

          <label className={styles.fieldLabel}>Healthy (optional)</label>
          <div className={styles.statusRow}>
            {/* An optional tag, not a question every spot must answer: "—"
                just means untagged. */}
            <button
              type="button"
              className={`${styles.statusBtn} ${!health ? styles.statusBtnActive : ''}`}
              onClick={() => setHealth('')}
            >
              —
            </button>
            {HEALTH_OPTIONS.map(h => (
              <button
                key={h.key}
                type="button"
                className={`${styles.statusBtn} ${health === h.key ? styles.statusBtnActive : ''}`}
                onClick={() => setHealth(health === h.key ? '' : h.key)}
              >
                {h.icon} {h.label}
              </button>
            ))}
          </div>

          <label className={styles.fieldLabel}>Status</label>
          <div className={styles.statusRow}>
            {STATUS_KEYS.map(s => (
              <button
                key={s}
                type="button"
                className={`${styles.statusBtn} ${status === s ? styles.statusBtnActive : ''}`}
                onClick={() => setStatus(s)}
              >
                {statusLabel(s)}
              </button>
            ))}
          </div>

          {/* Only offered on a want-to-try spot: pinning somewhere you've already
              been to the top of the "to try" list would be meaningless. */}
          {status === 'want-to-try' && (
            <label
              className={styles.fieldLabel}
              style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: '0.6rem', cursor: 'pointer' }}
            >
              <input
                type="checkbox"
                checked={nextSpot}
                onChange={e => setNextSpot(e.target.checked)}
              />
              ★ Next spot — pin to the top of Want to try
            </label>
          )}

          <label
            className={styles.fieldLabel}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginTop: '0.6rem',
              cursor: 'pointer',
              textTransform: 'none',
              letterSpacing: 0,
              fontSize: '0.9rem',
              color: 'var(--color-text)',
              fontWeight: 600,
            }}
          >
            <input
              type="checkbox"
              checked={takenJoanne}
              onChange={e => { setTakenJoanne(e.target.checked); if (e.target.checked) setJoanneHoldOff(false); }}
            />
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: JOANNE_COLOR,
                  display: 'inline-block',
                }}
              />
              Taken Joanne here
            </span>
          </label>
          <label
            className={styles.fieldLabel}
            style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', textTransform: 'none', letterSpacing: 0, fontSize: '0.9rem', color: 'var(--color-text)', fontWeight: 600 }}
          >
            <input
              type="checkbox"
              checked={joanneHoldOff}
              onChange={e => { setJoanneHoldOff(e.target.checked); if (e.target.checked) setTakenJoanne(false); }}
            />
            Hold off on taking Joanne
          </label>
          {/* Steakhouses only (or a spot already marked) — the Guys Night tab. */}
          {(isSteakhouse({ cuisines }) || guysNightDone || guysNightSkip) && (
            <>
              <label className={styles.fieldLabel} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', textTransform: 'none', letterSpacing: 0, fontSize: '0.9rem', color: 'var(--color-text)', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={guysNightDone}
                  onChange={e => { setGuysNightDone(e.target.checked); if (e.target.checked) setGuysNightSkip(false); }}
                />
                🥩 Done for Guys Night Out
              </label>
              <label className={styles.fieldLabel} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', textTransform: 'none', letterSpacing: 0, fontSize: '0.9rem', color: 'var(--color-text)', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={guysNightSkip}
                  onChange={e => { setGuysNightSkip(e.target.checked); if (e.target.checked) setGuysNightDone(false); }}
                />
                Not for Guys Night Out
              </label>
            </>
          )}

          {/* The single 5-star rating is gone from this form — the per-category
              Ratings table is where a spot gets scored. The label below still
              derives a star value (ratingLabelToStars) so the card badge and
              the table column keep working, and existing ratings are untouched. */}
          <label className={styles.fieldLabel}>Label</label>
          <input
            type="text"
            className={styles.input}
            value={ratingLabel}
            onChange={e => {
              const v = e.target.value;
              setRatingLabel(v);
              const stars = ratingLabelToStars(v);
              if (stars != null) setRating(stars);
            }}
            placeholder='Optional label: "great", "incredible", "try next", "closed"…'
          />

          <label className={styles.fieldLabel}>What to order</label>
          <input
            type="text"
            className={styles.input}
            value={dish}
            onChange={e => setDish(e.target.value)}
            placeholder='e.g., "Spinach and Feta Pizza"'
          />

          <label className={styles.fieldLabel}>Meals (track these from the + button)</label>
          <MealsEditor value={meals} onChange={setMeals} restaurantName={name} />

          <label className={styles.fieldLabel}>Last visit</label>
          <input
            type="date"
            className={styles.input}
            value={lastVisit}
            onChange={e => setLastVisit(e.target.value)}
          />
          {/* Every visit Wealth Architect matched from your card charges. */}
          <SpotVisits stats={visitStats} />

          <label className={styles.fieldLabel}>Notes</label>
          <textarea
            className={styles.textarea}
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder="What to order, who recommended it, etc."
            rows={4}
          />

          {description && (
            <>
              <label className={styles.fieldLabel}>Pulled from URL</label>
              <p className={styles.hintText}>{description}</p>
            </>
          )}

          {/* Ratings + shared comments — only for an existing spot (a brand-new
              one has no id/thread yet). Works for your own spots and, if this
              modal is ever opened for a friend's, keys to that owner. */}
          {initial.id && user?.uid && (
            <>
              {/* `buckets` (the live edit state), not `initial` — retagging a
                  spot swaps the rating rows immediately, before you hit Save. */}
              <SpotRatings
                key={`${initial._ownerUid || user.uid}__${initial.id}`}
                ownerUid={initial._ownerUid || user.uid}
                spotId={initial.id}
                spot={{ ...initial, buckets }}
                user={user}
                status={status}
                // Flips the status buttons above; Save keeps it like any edit.
                onMarkVisited={() => setStatus('visited')}
              />
              <SpotComments ownerUid={initial._ownerUid || user.uid} spotId={initial.id} user={user} />
            </>
          )}
        </div>
        <div className={styles.modalFooter}>
          {onDelete && (
            <button
              type="button"
              className={styles.deleteBtn}
              onClick={() => {
                if (confirm('Delete this restaurant?')) onDelete();
              }}
            >
              🗑 Delete
            </button>
          )}
          <div className={styles.footerSpacer} />
          <button type="button" className={styles.secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" className={styles.primaryBtn} onClick={handleSave}>Save</button>
        </div>
      </div>
    </div>
  );
}

function BulkImportModal({ onClose, onImport, existing }) {
  const [text, setText] = useState('');
  const [strategy, setStrategy] = useState('replace-all');
  const [hasHeader, setHasHeader] = useState(true);
  const [mapping, setMapping] = useState({});
  // Track whether the user manually edited the mapping so we don't clobber
  // their choices when they tweak the textarea.
  const [mappingTouched, setMappingTouched] = useState(false);

  const rows = useMemo(() => splitTsv(text), [text]);
  const columnCount = useMemo(() => {
    let max = 0;
    for (const r of rows) if (r.length > max) max = r.length;
    return max;
  }, [rows]);

  const detectedHeader = useMemo(() => detectHasHeader(rows), [rows]);

  // When the pasted text changes, refresh auto-detection (header + mapping)
  // unless the user has already tweaked the mapping by hand.
  useEffect(() => {
    if (rows.length === 0) {
      setMapping({});
      setMappingTouched(false);
      return;
    }
    setHasHeader(detectedHeader);
    if (!mappingTouched) {
      setMapping(autoDetectMapping(rows));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const headerRow = hasHeader && rows.length > 0 ? rows[0] : null;
  const sampleRow = (hasHeader ? rows[1] : rows[0]) || [];

  const parsed = useMemo(
    () => applyMapping(rows, mapping, { hasHeader }),
    [rows, mapping, hasHeader],
  );
  const { fresh, duplicates } = useMemo(
    () => partitionDuplicates(parsed, existing),
    [parsed, existing],
  );

  // For "Replace all", figure out which existing restaurants would be
  // wiped (those not present in the incoming CSV by id or name).
  const willDelete = useMemo(() => {
    if (!existing || existing.length === 0) return [];
    const incomingIds = new Set(parsed.map(r => r.id).filter(Boolean));
    const incomingNames = new Set(parsed.map(r => (r.name || '').toLowerCase().trim()));
    return existing.filter(r =>
      !incomingIds.has(r.id) && !incomingNames.has((r.name || '').toLowerCase().trim()),
    );
  }, [parsed, existing]);

  const dataRowCount = Math.max(0, rows.length - (hasHeader ? 1 : 0));
  const nameMapped = Object.values(mapping).includes('name');

  function setColumnMapping(idx, key) {
    setMappingTouched(true);
    setMapping(prev => {
      const next = { ...prev };
      if (key === 'ignore' || !key) {
        delete next[idx];
      } else {
        next[idx] = key;
      }
      return next;
    });
  }

  function resetMapping() {
    setMappingTouched(false);
    setMapping(autoDetectMapping(rows));
  }

  function handleImport() {
    let toAdd = parsed;
    if (strategy === 'skip-duplicates') toAdd = fresh;
    if (toAdd.length === 0) {
      alert('Nothing to import.');
      return;
    }
    onImport(toAdd, strategy);
  }

  function previewMeta(r) {
    return [r.cuisines?.[0], r.locations?.[0], r.ratingLabel, r.frequency]
      .filter(Boolean)
      .join(' · ');
  }

  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={`${styles.modal} ${styles.bulkModal}`} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>Bulk import restaurants</h2>
          <button type="button" className={styles.iconBtn} onClick={onClose}>✕</button>
        </div>
        <div className={styles.modalBody}>
          <p className={styles.hintText}>
            Paste tab-separated or CSV rows. Once pasted, map each column to a Restaurant
            field. We'll auto-detect a mapping when the first row looks like headers.
          </p>
          <textarea
            className={styles.textarea}
            value={text}
            onChange={e => setText(e.target.value)}
            placeholder={'Place\\tMeal\\tCat\\tRating\\t...\\nDig In\\tLunch/Dinner - Regular\\tBowls\\tgreat\\t...'}
            rows={6}
            style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace', fontSize: '0.78rem' }}
          />

          {columnCount > 0 && (
            <>
              <div className={styles.importStats}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={hasHeader}
                    onChange={e => setHasHeader(e.target.checked)}
                  />
                  First row is column names
                </label>
                <div><strong>{columnCount}</strong> column{columnCount === 1 ? '' : 's'}</div>
                <div><strong>{dataRowCount}</strong> data row{dataRowCount === 1 ? '' : 's'}</div>
                {mappingTouched && (
                  <button type="button" className={styles.linkBtn} onClick={resetMapping}>
                    Reset mapping
                  </button>
                )}
              </div>

              <label className={styles.fieldLabel}>Map columns</label>
              <div className={styles.mappingGrid}>
                {Array.from({ length: columnCount }).map((_, i) => {
                  const headerText = headerRow ? (headerRow[i] || '').trim() : '';
                  const sample = (sampleRow[i] || '').trim();
                  const value = mapping[i] || 'ignore';
                  return (
                    <div key={i} className={styles.mappingRow}>
                      <div className={styles.mappingColInfo}>
                        <div className={styles.mappingColTitle}>
                          {headerText || `Column ${i + 1}`}
                        </div>
                        {sample && (
                          <div className={styles.mappingColSample} title={sample}>
                            e.g. {sample.length > 60 ? sample.slice(0, 60) + '…' : sample}
                          </div>
                        )}
                      </div>
                      <select
                        className={styles.mappingSelect}
                        value={value}
                        onChange={e => setColumnMapping(i, e.target.value)}
                      >
                        {IMPORT_FIELDS.map(f => (
                          <option key={f.key} value={f.key}>{f.label}</option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
              {!nameMapped && (
                <p className={styles.warn} style={{ marginTop: 8 }}>
                  Map at least one column to <strong>Place / Name</strong> — that's required.
                </p>
              )}

              <div className={styles.importStats}>
                <div><strong>{parsed.length}</strong> rows parsed</div>
                <div><strong>{fresh.length}</strong> new</div>
                <div><strong>{duplicates.length}</strong> duplicate name{duplicates.length === 1 ? '' : 's'}</div>
              </div>

              <label className={styles.fieldLabel}>Import strategy</label>
              <div className={styles.statusRow}>
                <button
                  type="button"
                  className={`${styles.statusBtn} ${strategy === 'replace-all' ? styles.statusBtnActive : ''}`}
                  onClick={() => setStrategy('replace-all')}
                >
                  Replace all
                </button>
                <button
                  type="button"
                  className={`${styles.statusBtn} ${strategy === 'replace-duplicates' ? styles.statusBtnActive : ''}`}
                  onClick={() => setStrategy('replace-duplicates')}
                  disabled={duplicates.length === 0}
                >
                  Replace duplicates only
                </button>
                <button
                  type="button"
                  className={`${styles.statusBtn} ${strategy === 'skip-duplicates' ? styles.statusBtnActive : ''}`}
                  onClick={() => setStrategy('skip-duplicates')}
                  disabled={duplicates.length === 0}
                >
                  Skip duplicates
                </button>
              </div>
              {strategy === 'replace-all' && willDelete.length > 0 && (
                <p className={styles.warn} style={{ marginTop: 8 }}>
                  ⚠ This will <strong>delete {willDelete.length}</strong> existing restaurant{willDelete.length === 1 ? '' : 's'} not in this CSV
                  {willDelete.length <= 8
                    ? `: ${willDelete.map(r => r.name).join(', ')}.`
                    : '. You\'ll see the full list to confirm before it happens.'}
                </p>
              )}

              {parsed.length > 0 && (
                <>
                  <label className={styles.fieldLabel}>Preview (first 8)</label>
                  <div className={styles.previewList}>
                    {parsed.slice(0, 8).map((r, i) => (
                      <div key={i} className={styles.previewRow}>
                        <strong>{r.name}</strong>
                        <span className={styles.previewMeta}>{previewMeta(r)}</span>
                      </div>
                    ))}
                    {parsed.length > 8 && (
                      <div className={styles.previewRow}>
                        <span className={styles.previewMeta}>… and {parsed.length - 8} more</span>
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
        <div className={styles.modalFooter}>
          <div className={styles.footerSpacer} />
          <button type="button" className={styles.secondaryBtn} onClick={onClose}>Cancel</button>
          <button
            type="button"
            className={styles.primaryBtn}
            onClick={handleImport}
            disabled={parsed.length === 0 || !nameMapped}
          >
            {strategy === 'replace-all'
              ? `Replace all (${parsed.length})`
              : strategy === 'skip-duplicates'
                ? `Import ${fresh.length}`
                : `Import ${parsed.length}`}
          </button>
        </div>
      </div>
    </div>
  );
}

function RestaurantCard({ r, ratingAgg, ratingHasOthers = false, distanceMiles, rank, canMoveUp, canMoveDown, onMoveUp, onMoveDown, onClick, compact, drag, visitStats }) {
  const dimClass = useDimClass();
  // Same reveal state the spot's own ratings table reads, so the badge and the
  // popup never disagree. A spot only YOU have rated has nothing to hide, so
  // its average shows as it always did.
  const { revealed: ratingRevealed } = useRatingReveal(r._ownerUid, r.id);
  const hideRatingAvg = ratingHasOthers && !ratingRevealed;
  const isRetired = r.frequency === 'retired';
  // Stop card click from firing when the user taps a vote button.
  function stop(e) { e.stopPropagation(); }

  // Drag-to-reorder: spread the handlers onto the card root and show feedback —
  // dim while dragging, a top line on the row you're about to drop onto.
  const d = drag || {};
  const dragHandlers = d.draggable ? {
    draggable: true,
    onDragStart: d.onDragStart,
    onDragOver: d.onDragOver,
    onDrop: d.onDrop,
    onDragEnd: d.onDragEnd,
  } : {};
  const dragStyle = d.dragging
    ? { opacity: 0.4 }
    : d.over
      ? { boxShadow: 'inset 0 3px 0 0 #2563eb' }
      : undefined;

  // Compact list row: just rank + name (and the ▲▼ reorder arrows). Keeps the
  // ranked list dense so many places fit on screen at once; tap to open details.
  if (compact) {
    return (
      <button type="button" {...dragHandlers} style={dragStyle} className={`${styles.cardCompact} ${isRetired ? styles.cardRetired : ''}${dimClass(r)}`} onClick={onClick}>
        {rank != null && <span className={styles.compactRank}>{rank}</span>}
        <span className={styles.compactName}>{r.name}</span>
        {/* Cuisine right beside the name: scanning this list is almost always
            "what do we feel like eating", and without it that question needs a
            tap into every row. First one only — a place tagged Thai + Noodles +
            Asian would push the name out of a row this tight; the rest are in
            the title and the +N. */}
        {r.cuisines?.length > 0 && (
          <span
            className={styles.compactCuisine}
            title={r.cuisines.length > 1 ? r.cuisines.join(' · ') : undefined}
          >
            {r.cuisines[0]}
            {r.cuisines.length > 1 && <span className={styles.compactCuisineMore}>+{r.cuisines.length - 1}</span>}
          </span>
        )}
        {isNextSpot(r) && <span className={styles.nextBadge} title="Next spot — pinned to the top of Want to try">★ Next</span>}
        {r.status === 'want-to-try' && <span className={styles.wantBadge}>Want to try</span>}
        {r.status === 'hold-off' && <span className={styles.holdBadge}>Hold off</span>}
        {isRetired && <span className={styles.retiredBadge}>Retired</span>}
        {!r._isMine && r._ownerUsername && (
          <span className={styles.ownerChip} title={`Shared by @${r._ownerUsername}`}>
            @{r._ownerUsername}
          </span>
        )}
        <span className={styles.compactSpacer} />
        {(onMoveUp || onMoveDown) && (
          <span className={styles.rankArrows} onClick={stop}>
            <button
              type="button"
              className={styles.rankArrow}
              title="Move up"
              disabled={!canMoveUp}
              onClick={(e) => { stop(e); onMoveUp && onMoveUp(); }}
            >▲</button>
            <button
              type="button"
              className={styles.rankArrow}
              title="Move down"
              disabled={!canMoveDown}
              onClick={(e) => { stop(e); onMoveDown && onMoveDown(); }}
            >▼</button>
          </span>
        )}
      </button>
    );
  }

  return (
    <button type="button" {...dragHandlers} style={dragStyle} className={`${styles.card} ${isRetired ? styles.cardRetired : ''}${dimClass(r)}`} onClick={onClick}>
      {r.imageUrl
        ? <img src={r.imageUrl} alt="" className={styles.cardImage} />
        : <div className={`${styles.cardImage} ${styles.cardImagePlaceholder}`}>🍽️</div>}
      <div className={styles.cardBody}>
        <div className={styles.cardHeader}>
          <h3 className={styles.cardTitle}>{r.name}</h3>
          {isNextSpot(r) && <span className={styles.nextBadge} title="Next spot — pinned to the top of Want to try">★ Next</span>}
          {r.status === 'want-to-try' && <span className={styles.wantBadge}>Want to try</span>}
        {r.status === 'hold-off' && <span className={styles.holdBadge}>Hold off</span>}
          {isRetired && <span className={styles.retiredBadge}>Retired</span>}
          {!r._isMine && r._ownerUsername && (
            <span className={styles.ownerChip} title={`Shared by @${r._ownerUsername}`}>
              @{r._ownerUsername}
            </span>
          )}
          {ratingAgg && ratingAgg.voterCount > 0 && (
            /* The average is covered here for exactly as long as it's covered
               inside the spot — otherwise the card would hand back the number
               the popup is hiding. The vote COUNT still shows: knowing two
               people have weighed in tells you there's something to open, and
               it gives away nobody's score. */
            hideRatingAvg ? (
              <span
                className={`${styles.cardRatingBadge} ${styles.cardRatingBadgeHidden}`}
                title={`${ratingAgg.voterCount} ${ratingAgg.voterCount === 1 ? 'vote' : 'votes'} — open the spot and tap to reveal`}
              >
                ★ ? · {ratingAgg.voterCount}
              </span>
            ) : (
              <span
                className={styles.cardRatingBadge}
                title={`Group rating ${ratingAgg.overall.toFixed(1)}/5 · ${ratingAgg.voterCount} ${ratingAgg.voterCount === 1 ? 'vote' : 'votes'}`}
              >
                ★ {ratingAgg.overall.toFixed(1)} · {ratingAgg.voterCount}
              </span>
            )
          )}
        </div>
        {rank != null && (
          <div className={styles.rankRow} onClick={stop}>
            <span className={styles.rankNum}>#{rank}</span>
            {(onMoveUp || onMoveDown) && (
              <span className={styles.rankArrows}>
                <button
                  type="button"
                  className={styles.rankArrow}
                  title="Move up"
                  disabled={!canMoveUp}
                  onClick={(e) => { stop(e); onMoveUp && onMoveUp(); }}
                >▲</button>
                <button
                  type="button"
                  className={styles.rankArrow}
                  title="Move down"
                  disabled={!canMoveDown}
                  onClick={(e) => { stop(e); onMoveDown && onMoveDown(); }}
                >▼</button>
              </span>
            )}
          </div>
        )}
        {(r.rating != null || r.ratingLabel) && (
          <div className={styles.cardStars}>
            {r.rating != null && [1, 2, 3, 4, 5].map(n => (
              <span key={n} className={n <= r.rating ? styles.starFilled : styles.starEmpty}>
                {n <= r.rating ? '★' : '☆'}
              </span>
            ))}
            {r.ratingLabel && <span className={styles.cardRatingLabel}>{r.ratingLabel}</span>}
          </div>
        )}
        {(bucketsOf(r).length > 0 || healthOf(r)) && (
          <div className={styles.cardBuckets}>
            {bucketsOf(r).map(k => (
              <span key={k} className={styles.bucketChip}>
                {BUCKETS.find(b => b.key === k)?.icon} {bucketLabel(k)}
              </span>
            ))}
            {/* Colour-coded rather than another neutral chip — the whole value
                of the tag is being able to spot it without reading. */}
            {healthOf(r) && (
              <span className={styles.healthChipGood}>
                {healthOption(healthOf(r))?.icon} {healthOption(healthOf(r))?.label}
              </span>
            )}
          </div>
        )}
        {(r.cuisines?.length > 0 || r.locations?.length > 0 || r.frequency) && (
          <div className={styles.cardMeta}>
            {[
              ...(r.cuisines || []),
              ...(r.locations || []),
              r.frequency === 'special' ? 'Special' : null,
              r.frequency === 'regular' ? 'Regular' : null,
            ].filter(Boolean).join(' · ')}
          </div>
        )}
        {r.dish && <div className={styles.cardDish}>🍴 {r.dish}</div>}
        {r.address && <div className={styles.cardAddress}>📍 {r.address}</div>}
        {distanceMiles != null && (
          <div className={styles.cardDistance}>{distanceMiles.toFixed(1)} mi away</div>
        )}
        {r.lastVisit && (
          <div className={styles.cardLastVisit}>
            Last visit: {formatDate(r.lastVisit)}
            {visitStats?.count > 0 && ` · ${visitsSummary(visitStats)}`}
          </div>
        )}
        {/* Been here, never filed it. Says WHICH is missing — "needs
            attention" would leave you opening the spot to find out. */}
        {missingCategories(r).length > 0 && (
          <div className={styles.cardGap}>
            ⚠ No {missingCategories(r).join(' or ')} set
          </div>
        )}
        {r.url && (
          <a
            href={r.url}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.cardLink}
            onClick={e => e.stopPropagation()}
          >
            {r.url}
          </a>
        )}
      </div>
    </button>
  );
}

/**
 * Rankings tab — the places you've all rated, ordered by the group's score.
 * Reads the same live `ratingsBySpot` the card badges use, and ranks whatever
 * the current filters/search leave visible, so "best Italian in Williamsburg"
 * is just the ranking with those filters on.
 */
/** One placed row. Shared so the flat list and the per-cuisine groups can never
 *  drift into showing the same spot two different ways. */
// One spot in List → By category. Same row as the Rankings boxes, minus the
// rank and score: name, status, neighborhood — and, on a second line, how long
// since you were last there and the ratings (yours, then everyone else's).
function CategoryListRow({ r, onSelect, days = null, ratingDocs, userUid }) {
  const dimClass = useDimClass();
  const isMine = r._ownerUid === userUid;
  const { mine, others } = useMemo(
    () => rowRatings(ratingDocs, userUid, isMine ? r.rating : null),
    [ratingDocs, userUid, isMine, r.rating],
  );
  // Other people's scores stay covered until you reveal them in the spot —
  // the same curtain the popup and the card badge use.
  const { revealed } = useRatingReveal(r._ownerUid, r.id);
  const hideOthers = others.length > 0 && !revealed;
  const hasMeta = days != null || mine != null || others.length > 0;
  return (
    <li>
      <button type="button" className={`${styles.rankingRow} ${styles.listCategoryRow}${dimClass(r)}`} onClick={() => onSelect(r)}>
        <span className={styles.rankingName}>
          {r.name}
          {!r._isMine && r._ownerUsername && <span className={styles.rankingOwner}> @{r._ownerUsername}</span>}
          {isNextSpot(r) && <span className={styles.tryNextPin}> ★ Next</span>}
        </span>
        <span className={styles.joanneTags}>
          {r.status === 'want-to-try' && <span className={styles.wantBadge}>Want to try</span>}
          {r.status === 'hold-off' && <span className={styles.holdBadge}>Hold off</span>}
          {r.frequency === 'retired' && <span className={styles.retiredBadge}>Retired</span>}
        </span>
        <span className={styles.rankingVotes}>{(r.locations || [])[0] || ''}</span>
        {hasMeta && (
          <span className={styles.listRowMeta}>
            {days != null && (
              <span className={styles.listRowAgo} title={`Last visit ${days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} ago`}`}>
                {shortAgo(days)}
              </span>
            )}
            {mine != null && (
              <span className={styles.listRowRating} title={`Your rating ${mine.toFixed(1)}/5`}>
                You ★ {mine.toFixed(1)}
              </span>
            )}
            {others.map(o => (
              <span
                key={o.uid}
                className={`${styles.listRowRating} ${hideOthers ? styles.listRowRatingHidden : ''}`}
                title={hideOthers
                  ? `${o.name ? `@${o.name}` : 'A friend'} rated it — open the spot and tap to reveal`
                  : `${o.name ? `@${o.name}` : 'Friend'} rated it ${o.overall.toFixed(1)}/5`}
              >
                {o.name ? `@${o.name}` : 'Friend'} ★ {hideOthers ? '?' : o.overall.toFixed(1)}
              </span>
            ))}
          </span>
        )}
      </button>
    </li>
  );
}

/** A spot with no vote for the metric yet: listed under the ranked rows, no place or score. */
function UnratedRankingRow({ spot, onSelect }) {
  const dimClass = useDimClass();
  return (
    <li>
      <button
        type="button"
        className={`${styles.rankingRow} ${styles.rankingRowUnrated}${dimClass(spot)}`}
        onClick={() => onSelect(spot)}
        data-unrated="true"
      >
        <span className={styles.rankingPlace}>–</span>
        <span className={styles.rankingName}>
          {spot.name}
          {spot._ownerUsername && (
            <span className={styles.rankingOwner}> @{spot._ownerUsername}</span>
          )}
        </span>
        <span className={styles.rankingScore} />
        <span />
        <span className={styles.rankingVotes}>No votes</span>
      </button>
    </li>
  );
}

function RankingRow({ row, place, onSelect }) {
  const dimClass = useDimClass();
  return (
    <li>
      <button type="button" className={`${styles.rankingRow}${dimClass(row.r)}`} onClick={() => onSelect(row.r)}>
        <span className={styles.rankingPlace}>{RANKING_MEDAL[place] || place}</span>
        <span className={styles.rankingName}>
          {row.r.name}
          {row.r._ownerUsername && (
            <span className={styles.rankingOwner}> @{row.r._ownerUsername}</span>
          )}
        </span>
        <span className={styles.rankingScore}>{row.score.toFixed(1)}</span>
        <StarsStatic value={row.score} size={14} />
        <span className={styles.rankingVotes}>
          {row.votes} {row.votes === 1 ? 'vote' : 'votes'}
        </span>
      </button>
    </li>
  );
}

/**
 * "Try Next" — the want-to-try list, cut by cuisine and ordered by what you are
 * most overdue for. The Rankings view answers "where have I eaten well"; this
 * one answers "where should I go".
 *
 * `allItems` is deliberately separate from `items`: the cuisine order is
 * measured against every visited spot, so filtering the list down to, say, one
 * neighbourhood doesn't make it look like you have never eaten Thai.
 */
function TryNextView({
  items, allItems, onSelect,
  buckets = [], activeBucket = null, onBucketChange = () => {}, bucketCounts = {},
}) {
  const dimClass = useDimClass();
  const [expanded, setExpanded] = useState(() => new Set());
  // By category (one box per category) by default, like Rankings and List.
  // The table stays one click away for the down-the-column comparison.
  const [layout, setLayout] = useState('cards');
  const { groups, noCuisine, topN } = useMemo(
    () => tryNextByCuisine(items, allItems),
    [items, allItems],
  );
  const toggle = key => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  // Deliberately NOT an early return: the bucket subtabs have to stay on screen
  // when a tab turns out to be empty, or picking one would strand you with no
  // way back to the others.
  const isEmpty = groups.length === 0 && noCuisine.length === 0;

  const row = r => (
    <li key={`${r._ownerUid}:${r.id}`}>
      {/* tryNextRow: no rank column. Under the shared `.rankingGroup .rankingRow`
          grid the name fell into the narrow rank-number track and vanished.
          No location either — nearly every spot is in the same neighbourhood. */}
      <button type="button" className={`${styles.rankingRow} ${styles.tryNextRow}${dimClass(r)}`} onClick={() => onSelect(r)}>
        <span className={styles.rankingName}>
          {r.name}
          {r._ownerUsername && <span className={styles.rankingOwner}> @{r._ownerUsername}</span>}
        </span>
        {isNextSpot(r) ? <span className={styles.tryNextPin}>★ Next</span> : <span />}
      </button>
    </li>
  );

  // One <tr> per spot, with the cuisine and its age printed only on the first
  // row of each group — the grouping is the point, and repeating the cuisine on
  // every line would bury it in its own noise.
  const tableRows = [];
  const pushGroup = (key, label, ageLabel, never, spots) => {
    const open = expanded.has(key);
    const shown = open ? spots : spots.slice(0, topN);
    shown.forEach((r, i) => tableRows.push({
      kind: 'spot', key: `${key}:${r._ownerUid}:${r.id}`, r,
      head: i === 0 ? { label, ageLabel, never, count: spots.length } : null,
    }));
    if (spots.length > topN) {
      tableRows.push({ kind: 'more', key: `${key}:more`, groupKey: key, open, hidden: spots.length - topN });
    }
  };
  groups.forEach(g => pushGroup(g.key, g.label, lastHadLabel(g.lastHad), !g.lastHad, g.spots));
  if (noCuisine.length > 0) pushGroup('__none__', 'No category set', '—', false, noCuisine);

  return (
    <div className={styles.rankingsView}>
      <p className={styles.tryNextIntro}>
        Your want-to-try list by category, the ones you have gone longest without
        first. “Never tried” means no visited spot in that category carries a date.
      </p>
      {/* Bucket subtabs. These ARE the page's bucket filter, not a second one:
          a local copy would sit alongside the sidebar's bucket chips with no
          answer to which of the two wins. Switching a tab moves the same state,
          so the chips, the Export count and this table never disagree.
          Left out when no buckets are passed (the list under the map, which
          already sits under the page's own bucket chips). */}
      {buckets.length > 0 && (
      <div className={styles.tryNextTabs} role="tablist" aria-label="Filter by bucket">
        <button
          type="button"
          role="tab"
          aria-selected={!activeBucket}
          className={`${styles.tryNextTab} ${!activeBucket ? styles.tryNextTabActive : ''}`}
          onClick={() => onBucketChange(null)}
        >
          All <span className={styles.tryNextTabCount}>{bucketCounts.__all__ ?? 0}</span>
        </button>
        {buckets.map(b => (
          <button
            key={b.key}
            type="button"
            role="tab"
            aria-selected={activeBucket === b.key}
            className={`${styles.tryNextTab} ${activeBucket === b.key ? styles.tryNextTabActive : ''}`}
            onClick={() => onBucketChange(activeBucket === b.key ? null : b.key)}
            title={`${b.label} — ${bucketCounts[b.key] || 0} on the want-to-try list`}
          >
            {b.icon} {b.label} <span className={styles.tryNextTabCount}>{bucketCounts[b.key] || 0}</span>
          </button>
        ))}
        {/* Only offered when it would hold something — an always-present tab
            reading 0 is a tab you learn to skip. */}
        {(bucketCounts.unsorted || 0) > 0 && (
          <button
            type="button"
            role="tab"
            aria-selected={activeBucket === 'unsorted'}
            className={`${styles.tryNextTab} ${activeBucket === 'unsorted' ? styles.tryNextTabActive : ''}`}
            onClick={() => onBucketChange(activeBucket === 'unsorted' ? null : 'unsorted')}
            title="Want-to-try spots not yet in any bucket"
          >
            Unsorted <span className={styles.tryNextTabCount}>{bucketCounts.unsorted}</span>
          </button>
        )}
      </div>
      )}

      <div className={styles.filterRow} style={{ alignSelf: 'flex-start' }}>
        <button
          type="button"
          className={`${styles.filterBtn} ${layout === 'cards' ? styles.filterBtnActive : ''}`}
          onClick={() => setLayout('cards')}
        >
          By category
        </button>
        <button
          type="button"
          className={`${styles.filterBtn} ${layout === 'table' ? styles.filterBtnActive : ''}`}
          onClick={() => setLayout('table')}
        >
          Table
        </button>
      </div>

      {isEmpty ? (
        <p className={styles.rankingEmpty}>
          {activeBucket
            ? 'Nothing on the want-to-try list in this bucket. Pick another tab, or put a spot in this bucket from its popup.'
            : 'Nothing on the want-to-try list yet. Add a place and set its status to “Want to try”, and it will show up here under its category.'}
        </p>
      ) : layout === 'table' ? (
        <div className={styles.tableScroll}>
          <table className={styles.dataTable} style={{ width: '100%' }}>
            <colgroup>
              <col style={{ width: 170 }} />
              <col style={{ width: 170 }} />
              <col />
              <col style={{ width: 150 }} />
            </colgroup>
            <thead>
              <tr>
                <th style={{ padding: '0.5rem 0.7rem' }}>Category</th>
                <th style={{ padding: '0.5rem 0.7rem' }}>Last had</th>
                <th style={{ padding: '0.5rem 0.7rem' }}>Try next</th>
                <th style={{ padding: '0.5rem 0.7rem' }}>Where</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map(row => (
                row.kind === 'more' ? (
                  <tr key={row.key}>
                    <td /><td />
                    <td colSpan={2}>
                      <button
                        type="button"
                        className={styles.tryNextMore}
                        onClick={() => toggle(row.groupKey)}
                      >
                        {row.open ? 'Show fewer' : `+${row.hidden} more`}
                      </button>
                    </td>
                  </tr>
                ) : (
                  <tr
                    key={row.key}
                    className={`${styles.tableRow}${dimClass(row.r)}`}
                    onClick={() => onSelect(row.r)}
                  >
                    <td className={row.head ? styles.tryNextCellHead : undefined}>
                      {row.head ? `${row.head.label} (${row.head.count})` : ''}
                    </td>
                    <td className={row.head && row.head.never ? styles.tryNextNever : styles.tryNextCellAge}>
                      {row.head ? row.head.ageLabel : ''}
                    </td>
                    <td>
                      {row.r.name}
                      {isNextSpot(row.r) && <span className={styles.tryNextPin}> ★ Next</span>}
                      {row.r._ownerUsername && (
                        <span className={styles.rankingOwner}> @{row.r._ownerUsername}</span>
                      )}
                    </td>
                    <td className={styles.tryNextCellAge}>{(row.r.locations || [])[0] || ''}</td>
                  </tr>
                )
              ))}
            </tbody>
          </table>
        </div>
      ) : (
      <div className={styles.rankingGroups}>
        {groups.map(g => {
          const open = expanded.has(g.key);
          const shown = open ? g.spots : g.spots.slice(0, topN);
          return (
            <section key={g.key} className={styles.rankingGroup}>
              <h3 className={styles.rankingGroupHead}>
                <span className={styles.rankingGroupName}>{g.label}</span>
                <span
                  className={`${styles.rankingGroupCount}${g.lastHad ? '' : ` ${styles.tryNextNever}`}`}
                >
                  {lastHadLabel(g.lastHad)} · {g.spots.length} to try
                </span>
              </h3>
              <ol className={styles.rankingList}>{shown.map(row)}</ol>
              {g.spots.length > topN && (
                <button type="button" className={styles.tryNextMore} onClick={() => toggle(g.key)}>
                  {open ? 'Show fewer' : `+${g.spots.length - topN} more`}
                </button>
              )}
            </section>
          );
        })}

        {/* Kept, not hidden: these are real candidates that simply have no
            cuisine on them, and burying them would quietly shrink the list. */}
        {noCuisine.length > 0 && (
          <section className={styles.rankingGroup}>
            <h3 className={styles.rankingGroupHead}>
              <span className={styles.rankingGroupName}>No category set</span>
              <span className={styles.rankingGroupCount}>{noCuisine.length} to try</span>
            </h3>
            <ol className={styles.rankingList}>
              {(expanded.has('__none__') ? noCuisine : noCuisine.slice(0, topN)).map(row)}
            </ol>
            {noCuisine.length > topN && (
              <button type="button" className={styles.tryNextMore} onClick={() => toggle('__none__')}>
                {expanded.has('__none__') ? 'Show fewer' : `+${noCuisine.length - topN} more`}
              </button>
            )}
          </section>
        )}
      </div>
      )}
    </div>
  );
}

// ── Joanne, by category ──────────────────────────────────────────────────────

/**
 * Every place you HAVEN'T taken Joanne, grouped by category. Read-only.
 * ⚠️ MIRRORED on mobile (PrepDay eating-out) — keep these rules identical.
 *
 * Input is the page's filtered `visible` list, so status / location / bucket /
 * search still narrow it. Every spot without `takenJoanne` is included — the
 * "hold off on taking Joanne" ones (`joanneHoldOff`) too — EXCEPT hold-off
 * STATUS spots, which are left out entirely. Categories come from
 * realCuisines (the Try Next helper: leaked bucket keys dropped), folded
 * case-insensitively; the label is cuisineDisplayName of the first spelling
 * seen in master order. A spot with several categories is listed under EACH.
 * Spots with none go in a final "No category" group, never dropped.
 * Groups: most spots first, then by label.
 *
 * Within a group, four blocks (joanneBlockOf):
 *   0 — Try next: want-to-try and never been (no lastVisit), ordered exactly
 *       like Try Next — ★ Next spot first, then oldest `createdAt` (missing
 *       sorts oldest), then name;
 *   1 — been to (hasBeenVisited), master order;
 *   2 — anything else (shouldn't normally exist), master order;
 *   3 — joanneHoldOff spots LAST regardless of status, master order.
 * `allItems` supplies master order (each owner's array order), since `items`
 * may be sorted by distance.
 */
function joanneBlockOf(r) {
  if (r.joanneHoldOff) return 3;
  if (r.status === 'want-to-try' && !hasBeenVisited(r)) return 0;
  if (hasBeenVisited(r)) return 1;
  return 2;
}
function joanneByCategory(items, allItems) {
  // Keyed by owner + id, not object identity: Find nearby hands `items` over
  // as copies (with `_distance`), which would all miss an identity lookup.
  const spotKey = r => `${r._ownerUid}:${r.id}`;
  const masterIdx = new Map();
  (allItems || items).forEach((r, i) => { if (!masterIdx.has(spotKey(r))) masterIdx.set(spotKey(r), i); });
  const idx = r => masterIdx.get(spotKey(r)) ?? Number.MAX_SAFE_INTEGER;
  const notTaken = items
    .filter(r => !r?.takenJoanne && r?.status !== 'hold-off')
    .map((r, i) => ({ r, i }))
    .sort((a, b) => idx(a.r) - idx(b.r) || a.i - b.i)
    .map(x => x.r);

  const byCat = new Map();
  const noCategory = [];
  for (const r of notTaken) {
    const names = realCuisines(r);
    if (names.length === 0) { noCategory.push(r); continue; }
    for (const name of names) {
      const key = name.toLowerCase();
      if (!byCat.has(key)) byCat.set(key, { key, label: cuisineDisplayName(name), spots: [] });
      const g = byCat.get(key);
      // A spot tagged "Thai" and "thai" is still one row in the group.
      if (!g.spots.includes(r)) g.spots.push(r);
    }
  }
  // notTaken is already in master order and sort is stable, so blocks 1-3
  // keep master order; block 0 takes Try Next's order.
  const order = list => list.slice().sort((a, b) => {
    const ba = joanneBlockOf(a);
    const bb = joanneBlockOf(b);
    if (ba !== bb) return ba - bb;
    if (ba !== 0) return 0;
    return (isNextSpot(b) ? 1 : 0) - (isNextSpot(a) ? 1 : 0)
      || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      || String(a.name || '').localeCompare(String(b.name || ''));
  });
  const groups = [...byCat.values()]
    .map(g => ({ ...g, spots: order(g.spots) }))
    .sort((a, b) => b.spots.length - a.spots.length || a.label.localeCompare(b.label));
  if (noCategory.length > 0) groups.push({ key: '__none__', label: 'No category', spots: order(noCategory) });
  return { groups, total: notTaken.length };
}

// Two pills only: "Want to try" for a want-to-try spot you've never been to,
// "Visited" for everything else — a visit date outranks the status, and an
// unrecognised/legacy status reads as Visited, as statusLabel does. Hold-off
// status spots never reach this view. ⚠️ Mirrored on mobile.
function JoanneStatusPill({ spot }) {
  const want = spot.status === 'want-to-try' && !hasBeenVisited(spot);
  return <span className={want ? styles.wantBadge : styles.visitedBadge}>{want ? 'Want to try' : 'Visited'}</span>;
}

// Places tagged Healthy, the one you've gone longest without eating at first
// (utils/healthyPlaces.js). Never-been and no-date spots trail in their own
// groups — they have no "time since" to rank by.
function HealthyPlacesView({ items, onSelect }) {
  const dimClass = useDimClass();
  const { dated, undated, never, total } = useMemo(
    () => healthyByLongestSince(items, r => healthOf(r) === 'healthy'),
    [items],
  );
  const ago = d => (d === 0 ? 'today' : d === 1 ? '1 day ago' : d < 60 ? `${d} days ago` : `${Math.round(d / 30.4)} months ago`);
  const row = ({ spot: r, days }) => (
    <li key={`${r._ownerUid}:${r.id}`}>
      <button type="button" className={`${styles.rankingRow} ${styles.healthyRow}${dimClass(r)}`} onClick={() => onSelect(r)}>
        <span className={styles.rankingName}>
          {r.name}
          {r._ownerUsername && <span className={styles.rankingOwner}> @{r._ownerUsername}</span>}
          {isNextSpot(r) && <span className={styles.tryNextPin}> ★ Next</span>}
        </span>
        <span className={styles.rankingVotes}>{(r.locations || [])[0] || ''}</span>
        <span className={styles.healthySince} title={r.lastVisit ? `Last visit ${formatDate(r.lastVisit)}` : undefined}>
          {days != null ? (
            <>
              <strong>{ago(days)}</strong>
              <span className={styles.healthySinceDate}>{formatDate(r.lastVisit)}</span>
            </>
          ) : r.status === 'visited' ? 'Been · no date' : 'Not been yet'}
        </span>
      </button>
    </li>
  );
  const group = (label, list) => list.length > 0 && (
    <section className={styles.rankingGroup}>
      <h3 className={styles.rankingGroupHead}>
        <span className={styles.rankingGroupName}>{label}</span>
        <span className={styles.rankingGroupCount}>{list.length}</span>
      </h3>
      <ol className={styles.rankingList}>{list.map(row)}</ol>
    </section>
  );

  return (
    <div className={styles.rankingsView}>
      <p className={styles.tryNextIntro}>
        {total} healthy place{total === 1 ? '' : 's'} — the longest since you ate there first
      </p>
      {total === 0 ? (
        <p className={styles.rankingEmpty}>
          No places tagged Healthy in this filter. Tag a place 🥗 Healthy from its popup and it will show up here.
        </p>
      ) : (
        <div className={styles.rankingGroups}>
          {group('Been', dated)}
          {group('Been, no date', undated)}
          {group('Not been yet', never)}
        </div>
      )}
    </div>
  );
}

// Places you've been, the most recent first (utils/recentPlaces.js). Your own
// spots only — the visit counts come from Wealth Architect and are private.
// The group rating, exactly as the card badge shows it — hidden behind "?"
// while the popup is (see RestaurantCard). The legacy single 5-star field is
// only the fallback for a spot nobody has voted on.
function RecentRatingCell({ r, docs, userUid }) {
  const agg = aggregateSpotRatings(docs);
  const hasOthers = docs.some(d => d.authorUid !== userUid && overallOfScores(d.scores) != null);
  const { revealed } = useRatingReveal(r._ownerUid, r.id);
  if (agg.voterCount > 0 && agg.overall != null) {
    const votes = `${agg.voterCount} ${agg.voterCount === 1 ? 'vote' : 'votes'}`;
    return hasOthers && !revealed ? (
      <span className={`${styles.cardRatingBadge} ${styles.cardRatingBadgeHidden}`} title={`${votes} — open the spot and tap to reveal`}>
        ★ ? · {agg.voterCount}
      </span>
    ) : (
      <span className={styles.cardRatingBadge} title={`Group rating ${agg.overall.toFixed(1)}/5 · ${votes}`}>
        ★ {agg.overall.toFixed(1)} · {agg.voterCount}
      </span>
    );
  }
  if (r.rating != null) return '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating);
  return r.ratingLabel || '';
}

function RecentPlacesView({ items, statsFor, isMine, ratingsBySpot, userUid, onSelect }) {
  const dimClass = useDimClass();
  const rows = useMemo(() => recentPlaces(items, { statsFor, isMine }), [items, statsFor, isMine]);
  const ago = d => (d === 0 ? 'Today' : d === 1 ? 'Yesterday' : d < 60 ? `${d} days ago` : `${Math.round(d / 30.4)} months ago`);
  // By category (default) or the full table. Remembered per browser.
  const [layout, setLayoutState] = useState(() => {
    try { return localStorage.getItem('sunday-eating-out-recent-layout') === 'table' ? 'table' : 'category'; }
    catch { return 'category'; }
  });
  const setLayout = l => {
    setLayoutState(l);
    try { localStorage.setItem('sunday-eating-out-recent-layout', l); } catch { /* ignore */ }
  };
  // Rows arrive newest first, and grouping keeps their order, so each box is
  // that category's own most-recent-first list.
  const sections = useMemo(() => {
    const { groups, uncategorized } = groupSpotsByCategory(rows, row => realCuisines(row.spot), cuisineDisplayName);
    return uncategorized.length > 0
      ? [...groups, { key: '__none', label: 'No category', spots: uncategorized }]
      : groups;
  }, [rows]);
  if (rows.length === 0) {
    return (
      <div className={styles.empty}>
        <p className={styles.emptyText}>
          No visits with a date in this filter. Set a Last visit on a place, or log one from Wealth Architect, and it will show up here.
        </p>
      </div>
    );
  }
  return (
    <div className={styles.tableWrap}>
      <div className={styles.tableToolbar}>
        <span className={styles.tableCount}>{rows.length} place{rows.length === 1 ? '' : 's'} — most recent first</span>
        <div className={styles.filterRow}>
          <button
            type="button"
            className={`${styles.filterBtn} ${layout === 'category' ? styles.filterBtnActive : ''}`}
            onClick={() => setLayout('category')}
          >
            By category
          </button>
          <button
            type="button"
            className={`${styles.filterBtn} ${layout === 'table' ? styles.filterBtnActive : ''}`}
            onClick={() => setLayout('table')}
          >
            Table
          </button>
        </div>
      </div>
      {layout === 'category' ? (
        <div className={styles.listCategoryGroups}>
          {sections.map(g => (
            <section key={g.key} className={styles.rankingGroup}>
              <h3 className={styles.rankingGroupHead}>
                <span className={styles.rankingGroupName}>{g.label}</span>
                <span className={styles.rankingGroupCount}>{g.spots.length}</span>
              </h3>
              <ol className={styles.rankingList}>
                {g.spots.map(({ spot: r, date, days }) => (
                  <li key={r.id}>
                    <button type="button" className={`${styles.rankingRow} ${styles.recentCatRow}${dimClass(r)}`} onClick={() => onSelect(r)}>
                      <span className={styles.rankingName}>{r.name}</span>
                      <span className={styles.recentCatWhen} title={formatDate(`${date}T12:00:00`)}>
                        {days != null ? ago(days) : formatDate(`${date}T12:00:00`)}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      ) : (
      <div className={styles.tableScroll}>
        <table className={`${styles.dataTable} ${styles.recentTable}`}>
          <thead>
            <tr>
              <th><span className={styles.recentTh}>Place</span></th>
              <th><span className={styles.recentTh}>Location</span></th>
              <th><span className={styles.recentTh}>Last visit</span></th>
              <th><span className={styles.recentTh}>When</span></th>
              <th><span className={styles.recentTh}>Visits</span></th>
              <th><span className={styles.recentTh}>Rating</span></th>
              <th><span className={styles.recentTh}>Buckets</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ spot: r, date, days, visits }) => (
              <tr key={r.id} className={`${styles.tableRow}${dimClass(r)}`} onClick={() => onSelect(r)}>
                <td title={r.name}><strong>{r.name}</strong></td>
                <td>{(r.locations || [])[0] || ''}</td>
                <td>{formatDate(`${date}T12:00:00`)}</td>
                <td>{days != null ? ago(days) : ''}</td>
                <td title={visits ? 'Visits logged from Wealth Architect' : undefined}>{visits || ''}</td>
                <td><RecentRatingCell r={r} docs={ratingsBySpot[`${r._ownerUid}__${r.id}`] || []} userUid={userUid} /></td>
                <td>{bucketsOf(r).map(bucketLabel).filter(Boolean).join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}

// ── Guys Night Out ───────────────────────────────────────────────────────────
// Every steakhouse (outside the filters = greyed), split into not done yet / done /
// not for guys night (utils/guysNight.js). The checkbox marks it done in
// place; the name opens the spot. ⚠️ Mirrored on mobile.
function GuysNightView({ items, inFilter = null, onSelect, onSetState, onPatch, onPickNext }) {
  const thisYear = new Date().getFullYear();
  // Greyed (filtered-out) spots sink below the ones in your filters within
  // each section; the ★ Next pick stays on top either way.
  const { todo, done, skip, total, greyed } = useMemo(() => {
    const sec = guysNightSections(items);
    const out = r => (!!inFilter && !inFilter.has(dimKey(r)) && !isGuysNightNext(r) ? 1 : 0);
    const sink = list => list.map((r, i) => [r, i]).sort((a, b) => out(a[0]) - out(b[0]) || a[1] - b[1]).map(([r]) => r);
    const all = [...sec.todo, ...sec.done, ...sec.skip];
    return {
      ...sec, todo: sink(sec.todo), done: sink(sec.done), skip: sink(sec.skip),
      greyed: inFilter ? all.filter(r => !inFilter.has(dimKey(r))).length : 0,
    };
  }, [items, inFilter]);
  const [showSkip, setShowSkip] = useState(false);
  // The row whose date picker is open (owner:id), or null, and the day being
  // typed into it.
  const [picking, setPicking] = useState(null);
  const [draft, setDraft] = useState('');
  const closePicker = () => { setPicking(null); setDraft(''); };
  // A year between 1950 and next year: rules out the half-typed 0002 / 0020 /
  // 0202 a date box reports while you are still typing 2026.
  const isPlausibleDay = day => {
    const y = Number(String(day || '').slice(0, 4));
    return /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) && y >= 1950 && y <= new Date().getFullYear() + 1;
  };
  const commitDate = r => {
    if (isPlausibleDay(draft)) {
      const patch = addGuysNightDatePatch(r, draft);
      if (patch) onPatch(r, patch);
    }
    closePicker();
  };
  const todayKey = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();
  // The days you went: a chip per visit (✕ removes it) and "+ Date", which
  // opens a date picker — choosing a day records it and marks the spot done.
  const datesCell = (r, key, state) => {
    if (state === 'skip') return <span aria-hidden="true" />;
    const days = guysNightDates(r);
    return (
      <span className={styles.guysDates}>
        {days.map(day => (
          <span key={day} className={styles.guysDate}>
            {formatGuysNightDate(day)}
            <button
              type="button"
              className={styles.guysDateRemove}
              onClick={() => onPatch(r, removeGuysNightDatePatch(r, day))}
              aria-label={`Remove ${formatGuysNightDate(day)}`}
              title="Remove this date"
            >✕</button>
          </span>
        ))}
        {picking === key ? (
          <span className={styles.guysDatePick}>
            {/* Typing a date fires onChange as soon as the year's FIRST digit
                is in (year 0002), so nothing saves on change: the day is held
                as a draft and saved on Enter, Add, or clicking away, and only
                once the year is a real one. The calendar isn't opened
                automatically: while it's open, typed digits go to it rather
                than the box. The box's own calendar icon still opens it. */}
            <input
              type="date"
              className={styles.guysDateInput}
              max={todayKey}
              autoFocus
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onBlur={e => {
                // Clicking Add blurs the input first; let its click do the save.
                if (e.relatedTarget?.dataset?.guysAdd) return;
                commitDate(r);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); commitDate(r); }
                if (e.key === 'Escape') closePicker();
              }}
              aria-label={`Date you went to ${r.name}`}
            />
            <button
              type="button"
              data-guys-add="1"
              className={styles.guysAction}
              disabled={!isPlausibleDay(draft)}
              onClick={() => commitDate(r)}
            >
              Add
            </button>
          </span>
        ) : (
          <button
            type="button"
            className={styles.guysAction}
            onClick={() => { setDraft(''); setPicking(key); }}
            title="Add the date you went for guys night"
          >
            + Date
          </button>
        )}
      </span>
    );
  };
  // Outside the page's filters: still listed, greyed (cardDimmed, like greyed
  // drinks elsewhere) and still clickable.
  const outside = r => !!inFilter && !inFilter.has(dimKey(r));
  const row = (r, state) => (
    <li key={`${r._ownerUid}:${r.id}`}>
      <div
        className={`${styles.rankingRow} ${styles.guysRow} ${state === 'done' ? styles.guysDone : ''} ${outside(r) ? styles.cardDimmed : ''}`}
        title={outside(r) ? 'Outside your current filters' : undefined}
      >
        {state === 'skip' ? <span aria-hidden="true" /> : (
          <input
            type="checkbox"
            className={styles.guysCheck}
            checked={state === 'done'}
            onChange={e => onSetState(r, e.target.checked ? 'done' : 'todo')}
            aria-label={`Done ${r.name} for guys night`}
            title={state === 'done' ? 'Done for guys night — untick to undo' : 'Mark done for guys night'}
          />
        )}
        <button type="button" className={styles.guysName} onClick={() => onSelect(r)}>
          {r.name}
          {r._ownerUsername && <span className={styles.rankingOwner}> @{r._ownerUsername}</span>}
          {isGuysNightNext(r) && <span className={styles.tryNextPin}> ★ Next</span>}
        </button>
        <span className={styles.joanneTags}>
          <JoanneStatusPill spot={r} />
          <span className={styles.rankingVotes}>{(r.locations || [])[0] || ''}</span>
        </span>
        {datesCell(r, `${r._ownerUid}:${r.id}`, state)}
        {state === 'todo' && (() => {
          const avail = guysNightAvailability(r, thisYear);
          const setAvail = v => onPatch(r, guysNightAvailabilityPatch(avail === v ? null : v, thisYear));
          return (
            <span className={styles.guysControls}>
              <button
                type="button"
                className={`${styles.guysAction} ${isGuysNightNext(r) ? styles.guysActionOn : ''}`}
                onClick={() => onPickNext(r)}
                aria-pressed={isGuysNightNext(r)}
                title={isGuysNightNext(r) ? 'The next guys night — click to un-pick' : 'Make this the next guys night'}
              >
                ★ Next
              </button>
              <span className={styles.guysAvail} role="group" aria-label={`Available in ${thisYear}?`}>
                <span className={styles.guysAvailLabel}>{thisYear}?</span>
                <button
                  type="button"
                  className={`${styles.guysAvailBtn} ${avail === 'yes' ? styles.guysAvailYes : ''}`}
                  onClick={() => setAvail('yes')}
                  aria-pressed={avail === 'yes'}
                  title={`Available for guys night in ${thisYear}`}
                >Y</button>
                <button
                  type="button"
                  className={`${styles.guysAvailBtn} ${avail === 'no' ? styles.guysAvailNo : ''}`}
                  onClick={() => setAvail('no')}
                  aria-pressed={avail === 'no'}
                  title={`Not available for guys night in ${thisYear}`}
                >N</button>
              </span>
            </span>
          );
        })()}
        {state === 'skip' && (
          <button type="button" className={styles.guysAction} onClick={() => onSetState(r, 'todo')}>
            Put back
          </button>
        )}
        {state === 'done' && <span aria-hidden="true" />}
      </div>
    </li>
  );
  const section = (key, label, list) => (
    <section className={styles.rankingGroup} data-group={key}>
      <h3 className={styles.rankingGroupHead}>
        <span className={styles.rankingGroupName}>{label}</span>
        <span className={styles.rankingGroupCount}>{list.length}</span>
      </h3>
      {list.length === 0
        ? <p className={styles.rankingEmpty}>{key === 'todo' ? 'Every steakhouse here is done or ruled out. 🎉' : 'None yet.'}</p>
        : <ol className={styles.rankingList}>{list.map(r => row(r, key))}</ol>}
    </section>
  );
  const counted = todo.length + done.length;
  return (
    <div className={styles.rankingsView}>
      <p className={styles.tryNextIntro}>
        🥩 Guys Night Out — {done.length} of {counted} steakhouse{counted === 1 ? '' : 's'} done
      </p>
      {greyed > 0 && <p style={{ margin: '-0.25rem 0 0.5rem', fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>{greyed} greyed — outside your current filters</p>}
      {total === 0 ? (
        <p className={styles.rankingEmpty}>No steakhouses yet. Give a spot the Steakhouse category and it shows up here.</p>
      ) : (
        <div className={styles.rankingGroups} style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
          {section('todo', 'Not done yet', todo)}
          {section('done', 'Done ✓', done)}
          {skip.length > 0 && (
            <section className={styles.rankingGroup} data-group="skip">
              <h3 className={styles.rankingGroupHead}>
                <button type="button" className={styles.joanneGroupToggle} aria-expanded={showSkip} onClick={() => setShowSkip(v => !v)}>
                  <span className={styles.joanneGroupCaret} aria-hidden="true">{showSkip ? '▾' : '▸'}</span>
                  <span className={styles.rankingGroupName}>Not for guys night</span>
                  <span className={styles.rankingGroupCount}>{skip.length}</span>
                </button>
              </h3>
              {showSkip && <ol className={styles.rankingList}>{skip.map(r => row(r, 'skip'))}</ol>}
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function JoanneByCategoryView({ items, allItems, onSelect }) {
  const dimClass = useDimClass();
  const { groups, total } = useMemo(() => joanneByCategory(items, allItems), [items, allItems]);
  // Keys of the COLLAPSED groups — everything starts expanded.
  const [collapsed, setCollapsed] = useState(() => new Set());
  const toggle = key => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return (
    <div className={styles.rankingsView}>
      <p className={styles.tryNextIntro}>
        {total} place{total === 1 ? '' : 's'} you haven&rsquo;t taken Joanne
      </p>
      {total === 0 ? (
        <p className={styles.rankingEmpty}>You&rsquo;ve taken Joanne to every place in this filter.</p>
      ) : (
        <div className={styles.rankingGroups}>
          {groups.map(g => {
            const open = !collapsed.has(g.key);
            return (
              <section key={g.key} className={styles.rankingGroup} data-group={g.label}>
                <h3 className={styles.rankingGroupHead}>
                  <button
                    type="button"
                    className={styles.joanneGroupToggle}
                    aria-expanded={open}
                    onClick={() => toggle(g.key)}
                  >
                    <span className={styles.joanneGroupCaret} aria-hidden="true">{open ? '▾' : '▸'}</span>
                    <span className={styles.rankingGroupName}>{g.label}</span>
                    <span className={styles.rankingGroupCount}>{g.spots.length}</span>
                  </button>
                </h3>
                {open && (
                  <ol className={styles.rankingList}>
                    {g.spots.map((r, n) => {
                      const block = joanneBlockOf(r);
                      const prevBlock = n > 0 ? joanneBlockOf(g.spots[n - 1]) : null;
                      const hasTryNext = joanneBlockOf(g.spots[0]) === 0;
                      // "Try next" heads the want-to-try block; "Been" marks where
                      // it ends, only when there was a Try next block above it.
                      const subLabel = block === 0 && n === 0 ? 'Try next'
                        : block === 1 && prevBlock !== 1 && hasTryNext ? 'Been'
                        : null;
                      return (
                      <li key={`${r._ownerUid}:${r.id}`} data-block={block}>
                        {subLabel && (
                          <div className={`${styles.joanneSubLabel} ${block === 0 ? styles.joanneSubLabelTry : ''}`}>
                            {subLabel}
                          </div>
                        )}
                        <button type="button" className={`${styles.rankingRow} ${styles.joanneRow}${dimClass(r)}`} onClick={() => onSelect(r)}>
                          <span className={styles.rankingName}>
                            {r.name}
                            {r._ownerUsername && <span className={styles.rankingOwner}> @{r._ownerUsername}</span>}
                            {isNextSpot(r) && <span className={styles.tryNextPin}> ★ Next</span>}
                          </span>
                          <span className={styles.joanneTags}>
                            <JoanneStatusPill spot={r} />
                            {r.joanneHoldOff && <span className={styles.joanneHoldTag}>Holding off</span>}
                          </span>
                          <span className={styles.rankingVotes}>{(r.locations || [])[0] || ''}</span>
                        </button>
                      </li>
                      );
                    })}
                  </ol>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function RestaurantRankings({
  items, ratingsBySpot, metric, onMetricChange, grouped, onGroupedChange, onSelect,
}) {
  const metrics = useMemo(() => rankMetricsFor(items, ratingsBySpot), [items, ratingsBySpot]);
  // The chosen metric can vanish when filters change (rank by Coffee, then
  // filter to spots nobody rated on Coffee) — fall back to Overall rather than
  // showing an empty list under a button that's no longer there.
  const activeMetric = metrics.some(m => m.key === metric) ? metric : 'overall';
  const { ranked, unrated } = useMemo(
    () => rankSpotsByRating(items, ratingsBySpot, activeMetric),
    [items, ratingsBySpot, activeMetric],
  );
  const byCuisine = useMemo(
    () => (grouped ? rankSpotsByCuisine(items, ratingsBySpot, activeMetric) : null),
    [grouped, items, ratingsBySpot, activeMetric],
  );
  const metricLabel = metrics.find(m => m.key === activeMetric)?.label || 'Overall';

  return (
    <div className={styles.rankingsView}>
      <div className={styles.filterRow} style={{ alignSelf: 'flex-start' }}>
        {metrics.map(m => (
          <button
            key={m.key}
            type="button"
            className={`${styles.filterBtn} ${activeMetric === m.key ? styles.filterBtnActive : ''}`}
            onClick={() => onMetricChange(m.key)}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className={styles.filterRow} style={{ alignSelf: 'flex-start' }}>
        <button
          type="button"
          className={`${styles.filterBtn} ${!grouped ? styles.filterBtnActive : ''}`}
          onClick={() => onGroupedChange(false)}
        >
          All spots
        </button>
        <button
          type="button"
          className={`${styles.filterBtn} ${grouped ? styles.filterBtnActive : ''}`}
          onClick={() => onGroupedChange(true)}
        >
          By category
        </button>
      </div>

      {grouped ? (
        byCuisine.groups.length === 0 ? (
          <p className={styles.rankingEmpty}>
            No place here has a category yet — open a place and give it one.
          </p>
        ) : (
          <div className={styles.rankingGroups}>
            {byCuisine.groups.map(g => (
              <section key={g.label} className={styles.rankingGroup}>
                <h3 className={styles.rankingGroupHead}>
                  <span className={styles.rankingGroupName}>{g.label}</span>
                  <span className={styles.rankingGroupCount}>
                    {g.rankedCount === 0
                      ? `${g.unratedCount} not yet rated`
                      : `${g.rankedCount} rated${g.unratedCount > 0 ? ` · ${g.unratedCount} not yet` : ''}`}
                  </span>
                </h3>
                <ol className={styles.rankingList}>
                  {g.top.map((row, i) => (
                    <RankingRow
                      key={`${row.r._ownerUid}:${row.r.id}`}
                      row={row}
                      place={i + 1}
                      onSelect={onSelect}
                    />
                  ))}
                </ol>
                {g.rankedCount > g.top.length && (
                  <p className={styles.rankingGroupMore}>
                    +{g.rankedCount - g.top.length} more rated for {metricLabel}
                  </p>
                )}
                {g.unrated.length > 0 && (
                  <>
                    {g.rankedCount > 0 && (
                      <p className={styles.rankingUnratedHead}>Not yet rated for {metricLabel}</p>
                    )}
                    <ol className={styles.rankingList}>
                      {g.unrated.map(r => (
                        <UnratedRankingRow key={`${r._ownerUid}:${r.id}`} spot={r} onSelect={onSelect} />
                      ))}
                    </ol>
                  </>
                )}
              </section>
            ))}
          </div>
        )
      ) : ranked.length === 0 && unrated.length === 0 ? (
        <p className={styles.rankingEmpty}>No places match this filter.</p>
      ) : ranked.length > 0 && (
        <ol className={styles.rankingList}>
          {ranked.map((row, i) => (
            <RankingRow
              key={`${row.r._ownerUid}:${row.r.id}`}
              row={row}
              place={i + 1}
              onSelect={onSelect}
            />
          ))}
        </ol>
      )}

      {grouped ? (
        <>
          {byCuisine.noCuisine.length > 0 && (
            <p className={styles.rankingUnrated}>
              {byCuisine.noCuisine.length} place{byCuisine.noCuisine.length === 1 ? '' : 's'} with
              no category set{' — '}
              {byCuisine.noCuisine.slice(0, 6).map(r => r.name).join(', ')}
              {byCuisine.noCuisine.length > 6 ? '…' : ''}
            </p>
          )}
        </>
      ) : unrated.length > 0 && (
        <>
          <p className={styles.rankingUnratedHead}>
            Not yet rated for {metricLabel} · {unrated.length}
          </p>
          <ol className={styles.rankingList}>
            {[...unrated]
              .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
              .map(r => (
                <UnratedRankingRow key={`${r._ownerUid}:${r.id}`} spot={r} onSelect={onSelect} />
              ))}
          </ol>
        </>
      )}
    </div>
  );
}

/**
 * The ranking for one group, popped over the page when you filter to it — the
 * same view the Rankings tab shows, so you get "best coffee" without leaving
 * List/Table/Map. Ranks `visible`, which the click that opened this already
 * narrowed to the group, so it tracks any further filter change.
 *
 * Esc closes it, like the other sheets on this page.
 */
/** How many spots one round of the categorize prompt asks about. */
const CATEGORIZE_BATCH = 5;

/** My own spots still missing a bucket or a cuisine, in list order. */
// Only my own (there is no editing someone else's list, so a friend's spot
// would ask a question with no answer), not retired (hidden by default, so
// asking would nag about places already decided against), and not Going Out
// places. The population and
// the "filed" test live in utils/categorizeCompletion.js, shared with the
// completion % the prompt shows.
function needsCategorizing(restaurants) {
  return (restaurants || []).filter(r => inCategorizePopulation(r, bucketsOf) && !isCategorized(r, bucketsOf));
}

/**
 * "File this one" — the prompt that opens on arriving at the page.
 *
 * Filing spots is the chore that never happens on its own: an import lands a
 * place with a name and an address and nothing else, and nothing about browsing
 * the list later asks you to fix it. So the page asks, one place at a time, and
 * stops after CATEGORIZE_BATCH of them — short enough to actually finish rather
 * than a queue of 200 you close on sight.
 *
 * One card at a time rather than a list, matching FileSpotsModal above: a single
 * name with four questions under it is a thing you answer, where five names with
 * twenty questions is a form you postpone.
 *
 * Each place is SAVED AS YOU LEAVE IT, not batched to the end — same reason
 * FileSpotsModal does it. A backlog gets filed in odd minutes, and losing a
 * sitting's answers to a closed tab is how it stops getting done at all.
 */
/** "62% of your places filed (310 of 500)" — the whole list, not this batch. */
function CompletionMeter({ completion }) {
  if (!completion || !completion.total) return null;
  const { done, total, pct } = completion;
  return (
    <div className={styles.categorizeCompletion}>
      <div className={styles.categorizeCompletionBar}>
        <div className={styles.categorizeCompletionFill} style={{ width: `${pct}%` }} />
      </div>
      <div className={styles.categorizeCompletionText}>
        {pct}% of your places filed ({done} of {total})
      </div>
    </div>
  );
}

function CategorizePrompt({ queue, cuisineSuggestions, onSave, onRemove, onClose, completion, suggestCategories }) {
  const [i, setI] = useState(0);
  // Only the keys actually touched on the CURRENT spot. Reset on advance, which
  // is what lets commit tell "said Not yet" apart from "never answered".
  const [draft, setDraft] = useState({});
  // "Keep going" lifts the five-per-visit cap for the rest of this sitting.
  const [keepGoing, setKeepGoing] = useState(false);
  // 'card' = asking about queue[i]; 'batchEnd' = five done, more waiting;
  // 'allDone' = the queue ran out.
  const [phase, setPhase] = useState('card');
  // Five per visit (or the whole queue when it's shorter), or all of it once
  // you've said Keep going.
  const total = keepGoing ? queue.length : Math.min(queue.length, CATEGORIZE_BATCH);
  const spot = queue[i];

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (phase === 'batchEnd' || phase === 'allDone') {
    const allDone = phase === 'allDone';
    const pct = completion?.pct ?? null;
    return (
      <div className={styles.fileBackdrop} onClick={onClose}>
        <div className={styles.fileCard} onClick={e => e.stopPropagation()} data-phase={phase}>
          <h3 className={styles.fileName}>
            {allDone
              ? (pct === 100 ? 'All filed — 100%' : 'That’s everything in the queue')
              : `That’s ${i} — nice.`}
          </h3>
          <p className={styles.fileMeta}>
            {allDone
              ? 'Nothing left to ask about this visit.'
              : `${queue.length - i} more waiting.`}
          </p>
          <CompletionMeter completion={completion} />
          <div className={styles.fileNav}>
            {allDone ? (
              <button type="button" className={styles.primaryBtn} style={{ marginLeft: 'auto' }} onClick={onClose}>Close</button>
            ) : (
              <>
                <button type="button" className={styles.fileNavBtn} onClick={onClose}>Stop for now</button>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  onClick={() => { setKeepGoing(true); setPhase('card'); }}
                >Keep going</button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!spot || i >= total) return null;

  // What to SHOW: the spot as it stands, with this card's answers on top.
  const v = {
    buckets: bucketsOf(spot),
    cuisines: spotCategories(spot),
    status: spot.status || '',
    takenJoanne: !!spot.takenJoanne,
    joanneHoldOff: !spot.takenJoanne && !!spot.joanneHoldOff,
    frequency: spot.frequency || '',
    ...draft,
  };
  const set = (patch) => setDraft(prev => ({ ...prev, ...patch }));
  // "Not yet" on Joanne has to be distinguishable from never having answered,
  // and `false` is the same falsy value the field already holds by default.
  const joanneAnswered = 'takenJoanne' in draft;
  // Unanswered questions get a red label, cleared as you answer them.
  const gaps = categorizeGaps(v, {
    visited: !!spot.lastVisit,
    frequencyExempt: frequencyExempt(v.buckets),
  });
  const label = (key, text, style) => (
    <div
      className={`${styles.fileLabel} ${gaps.has(key) ? styles.fileLabelMissing : ''}`}
      style={style}
      data-missing={gaps.has(key) || undefined}
    >
      {text}{gaps.has(key) && <span className={styles.fileMissingTag}> · missing</span>}
    </div>
  );

  function advance(save) {
    if (save) {
      // Saves what was touched on the card, including a list emptied to
      // nothing — see utils/categorizePatch.js.
      const patch = categorizePatch(draft);
      if (Object.keys(patch).length > 0) onSave({ [spot.id]: patch });
    }
    const next = i + 1;
    setI(next);
    setDraft({});
    // The queue ran out: say so rather than vanishing. Five done with more
    // waiting (and no Keep going yet): offer to carry on.
    if (next >= queue.length) setPhase('allDone');
    else if (next >= total) setPhase('batchEnd');
  }

  const answeredSomething = Object.keys(draft).length > 0;

  // Take the place off the list entirely, then carry on to the next card.
  // Nothing answered on this card is saved — the place is gone. The queue is
  // a snapshot, so removing one doesn't renumber the rest.
  function removeSpot() {
    if (!onRemove) return;
    if (!window.confirm(`Remove ${spot.name || 'this place'} from your places?`)) return;
    onRemove(spot);
    advance(false);
  }

  return (
    <div className={styles.fileBackdrop} onClick={onClose}>
      <div className={styles.fileCard} onClick={e => e.stopPropagation()}>
        <div className={styles.fileProgress}>
          {i + 1} of {total}
          <button type="button" className={styles.fileClose} onClick={onClose}>Done for now</button>
        </div>
        <div className={styles.fileBar}>
          <div className={styles.fileBarFill} style={{ width: `${((i + 1) / total) * 100}%` }} />
        </div>
        <CompletionMeter completion={completion} />

        <h3 className={styles.fileName}>{spot.name}</h3>
        {(spot.address || spot.description) && (
          <p className={styles.fileMeta}>{spot.address || spot.description}</p>
        )}
        {/* New tab, so the prompt — and your place in the queue — stays put. */}
        {googleSearchUrl(spot) && (
          <a
            className={styles.fileSearchBtn}
            href={googleSearchUrl(spot)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Search Google ↗
          </a>
        )}

        {label('buckets', 'Which bucket?')}
        <div className={styles.categorizeChips}>
          {BUCKETS.map(b => {
            const on = v.buckets.includes(b.key);
            return (
              <button
                key={b.key}
                type="button"
                className={`${styles.tagFilter} ${on ? styles.tagFilterActive : ''}`}
                aria-pressed={on}
                onClick={() => set({
                  buckets: on ? v.buckets.filter(k => k !== b.key) : [...v.buckets, b.key],
                })}
              >
                {b.icon} {b.label}
              </button>
            );
          })}
        </div>

        {label('cuisines', 'Category', { marginTop: '0.85rem' })}
        <TagChips
          values={v.cuisines}
          onChange={next => set({ cuisines: next })}
          suggestions={cuisineSuggestions}
          placeholder="Type a category and press Enter"
        />
        <BucketCategorySuggestions
          buckets={v.buckets}
          values={v.cuisines}
          onAdd={name => set({ cuisines: [...v.cuisines, name] })}
          suggest={suggestCategories}
          skipId={spot.id}
        />

        {label('status', 'Been there?', { marginTop: '0.85rem' })}
        <div className={styles.fileRow}>
          <button
            type="button"
            className={`${styles.fileBtn} ${v.status === 'visited' ? styles.fileBtnOn : ''}`}
            onClick={() => set({ status: 'visited' })}
          >Been</button>
          <button
            type="button"
            className={`${styles.fileBtn} ${v.status === 'want-to-try' ? styles.fileBtnOn : ''}`}
            onClick={() => set({ status: 'want-to-try' })}
          >Not yet</button>
          <button
            type="button"
            className={`${styles.fileBtn} ${v.status === 'hold-off' ? styles.fileBtnOn : ''}`}
            onClick={() => set({ status: 'hold-off' })}
          >Hold off</button>
        </div>

        <div className={styles.fileLabel}>Taken Joanne?</div>
        <div className={styles.fileRow}>
          <button
            type="button"
            className={`${styles.fileBtn} ${v.takenJoanne ? styles.fileBtnOn : ''}`}
            onClick={() => set({ takenJoanne: true, joanneHoldOff: false })}
          >Taken her</button>
          <button
            type="button"
            className={`${styles.fileBtn} ${joanneAnswered && !v.takenJoanne && !v.joanneHoldOff ? styles.fileBtnOn : ''}`}
            onClick={() => set({ takenJoanne: false, joanneHoldOff: false })}
          >Not yet</button>
          <button
            type="button"
            className={`${styles.fileBtn} ${!v.takenJoanne && v.joanneHoldOff ? styles.fileBtnOn : ''}`}
            onClick={() => set({ takenJoanne: false, joanneHoldOff: true })}
          >Hold off</button>
        </div>

        {label('frequency', 'Frequency')}
        <div className={styles.fileRow}>
          {frequencyOptionsFor(v.buckets, FREQUENCIES).map(f => (
            <button
              key={f.key}
              type="button"
              className={`${styles.fileBtn} ${v.frequency === f.key ? styles.fileBtnOn : ''}`}
              onClick={() => set({ frequency: v.frequency === f.key ? '' : f.key })}
            >{f.label}</button>
          ))}
        </div>

        <div className={styles.fileNav}>
          <div className={styles.fileNavLeft}>
            <button type="button" className={styles.fileNavBtn} onClick={() => advance(false)}>
              Skip this one
            </button>
            {onRemove && (
              <button
                type="button"
                className={styles.fileRemoveBtn}
                onClick={removeSpot}
                title="Delete this place from your list"
              >
                🗑 Remove
              </button>
            )}
          </div>
          <button type="button" className={styles.primaryBtn} onClick={() => advance(true)}>
            {answeredSomething
              ? (i + 1 >= queue.length ? 'Save · done' : 'Save · next')
              : (i + 1 >= queue.length ? 'Done' : 'Next')}
          </button>
        </div>
      </div>
    </div>
  );
}


function RankingPopout({
  label, items, ratingsBySpot, metric, onMetricChange, grouped, onGroupedChange, onSelect, onClose,
}) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={styles.modal} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>Top {label}</h2>
          <button type="button" className={styles.iconBtn} onClick={onClose}>✕</button>
        </div>
        <div className={styles.modalBody}>
          <RestaurantRankings
            items={items}
            ratingsBySpot={ratingsBySpot}
            metric={metric}
            onMetricChange={onMetricChange}
            grouped={grouped}
            onGroupedChange={onGroupedChange}
            onSelect={onSelect}
          />
        </div>
        <div className={styles.modalFooter}>
          <span className={styles.footerSpacer} />
          <button type="button" className={styles.primaryBtn} onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

// The map answers "where could I go", so places you've already been (and
// ones you took Joanne to) are hidden by default: they'd bury the spots that
// are still questions. Each legend item toggles its category; the choice is
// remembered per viewer in this browser, stored as the ARRAY of categories
// switched OFF, so a category added later defaults on.
const MAP_LEGEND_KEY = 'prepday-eatingout-map-legend';
const MAP_CATEGORIES = ['want', 'next', 'visited', 'hold', 'joanne'];
const MAP_LEGEND_DEFAULT_OFF = ['visited', 'joanne'];
function legendFromOff(off) {
  const out = {};
  for (const k of MAP_CATEGORIES) out[k] = !off.includes(k);
  return out;
}
function readMapLegend() {
  try {
    const raw = localStorage.getItem(MAP_LEGEND_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (Array.isArray(saved)) return legendFromOff(saved.filter(k => typeof k === 'string'));
    }
  } catch { /* unreadable storage → defaults */ }
  return legendFromOff(MAP_LEGEND_DEFAULT_OFF);
}
function writeMapLegend(on) {
  try {
    localStorage.setItem(MAP_LEGEND_KEY, JSON.stringify(MAP_CATEGORIES.filter(k => !on[k])));
  } catch { /* private mode / blocked storage */ }
}
function MapLegendSwatch({ category, color }) {
  if (category === 'next') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" style={{ display: 'block' }}>
        <path d={NEXT_STAR_PATH} fill={color} stroke="#ffffff" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    );
  }
  return <span className={styles.mapLegendDot} style={{ background: color }} aria-hidden="true" />;
}
function safeLocalStorage() {
  try { return window.localStorage; } catch { return null; }
}
const MAP_LEGEND_ITEMS = [
  { key: 'want', label: 'Want to try' },
  { key: 'next', label: 'Next spot' },
  { key: 'visited', label: 'Visited' },
  { key: 'hold', label: 'Hold off' },
  { key: 'joanne', label: 'Taken Joanne' },
];

export function RestaurantMapView({ items, allItems, onSelect }) {
  const [legendOn, setLegendOn] = useState(readMapLegend);
  const [colors, setColors] = useState(() => readMapColors(DEFAULT_MAP_COLORS, safeLocalStorage()));
  const [colorsOpen, setColorsOpen] = useState(false);
  const icons = useMemo(() => markerIconsFor(colors), [colors]);
  const setColor = (key, value) => setColors(prev => {
    const next = { ...prev, [key]: value };
    writeMapColors(DEFAULT_MAP_COLORS, next, safeLocalStorage());
    return next;
  });
  const resetColors = () => {
    writeMapColors(DEFAULT_MAP_COLORS, DEFAULT_MAP_COLORS, safeLocalStorage());
    setColors({ ...DEFAULT_MAP_COLORS });
  };
  const colorsChanged = Object.keys(DEFAULT_MAP_COLORS).some(k => colors[k] !== DEFAULT_MAP_COLORS[k]);
  const toggleCategory = key => setLegendOn(prev => {
    const next = { ...prev, [key]: !prev[key] };
    writeMapLegend(next);
    return next;
  });
  const categoryCounts = useMemo(() => {
    const c = { want: 0, next: 0, visited: 0, hold: 0, joanne: 0 };
    for (const r of items) c[mapCategoryOf(r)]++;
    return c;
  }, [items]);
  const shown = useMemo(
    () => items.filter(r => legendOn[mapCategoryOf(r)]),
    [items, legendOn],
  );
  const mapPoints = useMemo(() => {
    const out = [];
    for (const r of shown) {
      const lat = coerceCoord(r.lat);
      const lng = coerceCoord(r.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        out.push({ ...r, lat, lng });
      }
    }
    if (out.length === 0 && shown.length > 0) {
      // Surfaces type/value of the first few records when nothing plots —
      // helps diagnose "coords stored as something weird" cases.
      // eslint-disable-next-line no-console
      console.warn('[Map] no plottable points from', shown.length, 'items. Sample:',
        shown.slice(0, 3).map(r => ({
          name: r.name,
          lat: r.lat, latType: typeof r.lat,
          lng: r.lng, lngType: typeof r.lng,
        })),
      );
    }
    return out;
  }, [shown]);
  // Counts only the spots we MEANT to plot — otherwise toggled-off categories
  // would be reported as "without an address", which they aren't.
  const missing = shown.length - mapPoints.length;

  return (
    <div className={styles.mapWrap}>
      {missing > 0 && (
        <div className={styles.mapHint}>
          {missing} restaurant{missing === 1 ? '' : 's'} without an address {missing === 1 ? "isn't" : "aren't"} shown.
          Open one and tap <strong>Lookup</strong> to geocode it.
        </div>
      )}
      <div className={styles.mapContainer}>
        <MapContainer
          center={DEFAULT_MAP_CENTER}
          zoom={DEFAULT_MAP_ZOOM}
          scrollWheelZoom
          style={{ height: '100%', width: '100%' }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {mapPoints.map(r => (
            <Marker
              key={r.id}
              position={[r.lat, r.lng]}
              icon={icons[mapCategoryOf(r)]}
              zIndexOffset={isNextSpot(r) ? 1000 : 0}
            >
              <Popup>
                <div className={styles.mapPopup}>
                  <strong>{r.name}</strong>
                  {isNextSpot(r) && (
                    <div className={styles.mapPopupMeta} style={{ fontWeight: 600 }}>★ Next spot</div>
                  )}
                  {r.takenJoanne && (
                    <div className={styles.mapPopupMeta} style={{ color: JOANNE_COLOR, fontWeight: 600 }}>
                      Taken Joanne here
                    </div>
                  )}
                  {!r.takenJoanne && r.joanneHoldOff && (
                    <div className={styles.mapPopupMeta}>Holding off on Joanne</div>
                  )}
                  {r.address && <div className={styles.mapPopupMeta}>{r.address}</div>}
                  {r.cuisines?.length > 0 && (
                    <div className={styles.mapPopupMeta}>{r.cuisines.join(' · ')}</div>
                  )}
                  <div className={styles.mapPopupActions}>
                    <button
                      type="button"
                      className={styles.mapPopupBtn}
                      onClick={() => onSelect(r)}
                    >
                      Open
                    </button>
                    {googleMapsUrl(r) && (
                      <a
                        className={styles.mapPopupLink}
                        href={googleMapsUrl(r)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Google Maps ↗
                      </a>
                    )}
                  </div>
                </div>
              </Popup>
            </Marker>
          ))}
        </MapContainer>
      </div>
      <div className={styles.mapLegend} role="group" aria-label="Show or hide spots on the map">
        {MAP_LEGEND_ITEMS.map(({ key, label }) => {
          const on = !!legendOn[key];
          return (
            <button
              key={key}
              type="button"
              aria-pressed={on}
              data-category={key}
              className={`${styles.mapLegendItem} ${on ? '' : styles.mapLegendItemOff}`}
              title={on ? `Hide ${label} on the map` : `Show ${label} on the map`}
              onClick={() => toggleCategory(key)}
            >
              <MapLegendSwatch category={key} color={colors[key]} />
              <span className={styles.mapLegendLabel}>{label}</span>
              <span className={styles.mapLegendCount}>{categoryCounts[key]}</span>
            </button>
          );
        })}
        <button
          type="button"
          className={`${styles.mapLegendItem} ${styles.mapColorsToggle}`}
          aria-expanded={colorsOpen}
          onClick={() => setColorsOpen(v => !v)}
          title="Change the dot colours on this map"
        >
          🎨 {colorsOpen ? 'Done' : 'Colors'}
        </button>
      </div>
      {colorsOpen && (
        <div className={styles.mapColors} role="group" aria-label="Dot colours">
          {MAP_LEGEND_ITEMS.map(({ key, label }) => (
            <label key={key} className={styles.mapColorItem}>
              <input
                type="color"
                value={colors[key]}
                onChange={e => setColor(key, e.target.value)}
                aria-label={`${label} colour`}
              />
              <span>{label}</span>
            </label>
          ))}
          {colorsChanged && (
            <button type="button" className={styles.mapColorReset} onClick={resetColors}>
              Reset to defaults
            </button>
          )}
          <span className={styles.mapColorNote}>Saved in this browser.</span>
        </div>
      )}

      {/* The want-to-try list under the map, cut by category with the ★ Next
          spot pinned first — the same list as the Try Next tab, over the same
          filtered spots the map is plotting. */}
      <div className={styles.mapTryNext}>
        <h3 className={styles.mapTryNextHead}>Try next, by category</h3>
        <TryNextView items={items} allItems={allItems || items} onSelect={onSelect} />
      </div>
    </div>
  );
}

function RestaurantTable({ items, allItems, onRowClick, myRestaurantIds, bulkUpdate, bulkDelete, cuisineSuggestions = [], locationSuggestions = [], rankCtx = null }) {
  // Duplicates are found across the WHOLE list, not the filtered view: a second
  // copy hidden by the current search or a status filter is still a duplicate,
  // and only learning about it when a filter happens to show both is exactly
  // how two rows for one place survive.
  const duplicates = useMemo(() => findDuplicateSpots(allItems || items), [allItems, items]);
  const rankActive = !!rankCtx?.active;
  const RANK_COL_W = 92;
  // Merge stored prefs over column defaults so columns added later keep their
  // built-in defaults while user preferences override visibility + width.
  const [prefs, setPrefs] = useState(loadTablePrefs);
  const [showSettings, setShowSettings] = useState(false);
  const [sort, setSort] = useState({ key: 'name', dir: 'asc' });
  const resizingRef = useRef(null);

  // Bulk-edit selection (only restaurants on my own list are selectable).
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [tagField, setTagField] = useState('cuisines');
  const [tagValue, setTagValue] = useState('');
  const [bulkBucket, setBulkBucket] = useState(BUCKETS[0].key);
  const canSelect = !!myRestaurantIds && !!bulkUpdate;
  const [bulkMode, setBulkMode] = useState(false);
  const showSelect = canSelect && bulkMode;

  const selectableItems = useMemo(
    () => (canSelect ? items.filter(r => myRestaurantIds.has(r.id)) : []),
    [items, myRestaurantIds, canSelect],
  );
  // Act only on selections that are currently visible — a filter change hides
  // rows but keeps the selection, so we intersect with visible at apply time
  // (no effect needed to prune stale ids).
  const selectedVisibleIds = useMemo(
    () => selectableItems.filter(r => selectedIds.has(r.id)).map(r => r.id),
    [selectableItems, selectedIds],
  );
  const selectedCount = selectedVisibleIds.length;
  const allSelected = selectableItems.length > 0 && selectedCount === selectableItems.length;

  function toggleRow(id) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    setSelectedIds(allSelected ? new Set() : new Set(selectableItems.map(r => r.id)));
  }
  function clearSelection() { setSelectedIds(new Set()); }

  function applyUpdate(updater) {
    if (selectedCount === 0) return;
    bulkUpdate(new Set(selectedVisibleIds), updater);
  }
  function applyTag(remove) {
    const value = tagValue.trim();
    if (!value) return;
    applyUpdate(r => {
      // Categories: edit the merged list (old `categories` folded in) and clear
      // the pre-merge field, so a removed category can't come back from it.
      if (tagField === 'cuisines') {
        const arr = spotCategories(r);
        const has = arr.some(x => x.toLowerCase() === value.toLowerCase());
        if (remove ? !has : has) return null;
        const next = remove ? arr.filter(x => x.toLowerCase() !== value.toLowerCase()) : [...arr, value];
        return { cuisines: next, categories: [] };
      }
      const arr = r[tagField] || [];
      if (remove) return { [tagField]: arr.filter(x => x.toLowerCase() !== value.toLowerCase()) };
      if (arr.some(x => x.toLowerCase() === value.toLowerCase())) return null;
      return { [tagField]: [...arr, value] };
    });
    setTagValue('');
  }
  // Add/remove a bucket across the selected spots. Multi-valued, so this edits
  // the array rather than replacing it; mealType is kept as the primary for
  // legacy consumers (see EditModal.handleSave).
  function applyBucket(key, remove) {
    applyUpdate(r => {
      const cur = bucketsOf(r);
      if (remove ? !cur.includes(key) : cur.includes(key)) return null;
      const next = remove ? cur.filter(k => k !== key) : [...cur, key];
      return { buckets: next, mealType: next[0] || undefined };
    });
  }
  function handleBulkDelete() {
    if (selectedCount === 0) return;
    if (!window.confirm(`Delete ${selectedCount} selected place${selectedCount === 1 ? '' : 's'}? This can't be undone.`)) return;
    bulkDelete(new Set(selectedVisibleIds));
    clearSelection();
  }

  const columns = useMemo(() => TABLE_COLUMNS.map(c => {
    const p = prefs[c.key] || {};
    return {
      ...c,
      visible: typeof p.visible === 'boolean' ? p.visible : c.visible,
      width: typeof p.width === 'number' && p.width >= 60 ? p.width : c.width,
    };
  }), [prefs]);
  const visibleColumns = useMemo(() => columns.filter(c => c.visible), [columns]);

  const updatePref = useCallback((key, patch) => {
    setPrefs(prev => {
      const next = { ...prev, [key]: { ...(prev[key] || {}), ...patch } };
      saveTablePrefs(next);
      return next;
    });
  }, []);

  const sortedItems = useMemo(() => {
    const arr = [...items];
    // While ranking a dimension, the manual order wins over column sort so the
    // ▲▼ arrows visibly reorder rows. Ranked spots first (by position), the
    // rest after, alphabetically.
    if (rankActive) {
      arr.sort((a, b) => {
        const pa = rankCtx.positionOf(a.id);
        const pb = rankCtx.positionOf(b.id);
        const va = pa == null ? Infinity : pa;
        const vb = pb == null ? Infinity : pb;
        if (va !== vb) return va - vb;
        return compareValues(a, b, 'name');
      });
      return arr;
    }
    arr.sort((a, b) => compareValues(a, b, sort.key));
    if (sort.dir === 'desc') arr.reverse();
    return arr;
  }, [items, sort, rankActive, rankCtx]);

  // Column resize: pointer-down on the handle starts a drag, listeners on
  // window pick up the rest so the drag continues outside the header cell.
  function startResize(e, colKey, startWidth) {
    e.preventDefault();
    resizingRef.current = { colKey, startWidth, startX: e.clientX };
    function onMove(ev) {
      const r = resizingRef.current;
      if (!r) return;
      const delta = ev.clientX - r.startX;
      const next = Math.max(60, Math.round(r.startWidth + delta));
      updatePref(r.colKey, { width: next });
    }
    function onUp() {
      resizingRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = '';
    }
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function toggleSort(key) {
    setSort(prev => prev.key === key
      ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      : { key, dir: 'asc' });
  }

  function resetColumns() {
    setPrefs({});
    saveTablePrefs({});
  }

  const SELECT_COL_W = 40;
  const totalWidth = visibleColumns.reduce((s, c) => s + c.width, 0)
    + (showSelect ? SELECT_COL_W : 0)
    + (rankActive ? RANK_COL_W : 0);

  return (
    <div className={styles.tableWrap}>
      <div className={styles.tableToolbar}>
        <span className={styles.tableCount}>{items.length} restaurant{items.length === 1 ? '' : 's'}</span>
        <div className={styles.tableSpacer} />
        {canSelect && (
          <button
            type="button"
            className={bulkMode ? styles.bulkToggleActive : styles.bulkToggle}
            onClick={() => { if (bulkMode) clearSelection(); setBulkMode(v => !v); }}
          >
            {bulkMode ? '✓ Bulk edit' : 'Bulk edit'}
          </button>
        )}
        <button
          type="button"
          className={styles.linkBtn}
          onClick={() => setShowSettings(v => !v)}
        >
          ⚙ Columns ({visibleColumns.length}/{columns.length})
        </button>
      </div>

      {showSelect && selectedCount > 0 && (
        <div className={styles.bulkBar}>
          <span className={styles.bulkCount}>{selectedCount} selected</span>

          <div className={styles.bulkGroup}>
            <span className={styles.bulkLabel}>Status</span>
            {FILTERS.filter(f => f.key !== 'all').map(f => (
              <button key={f.key} type="button" className={styles.bulkBtn}
                onClick={() => applyUpdate(() => ({ status: f.key }))}>{f.label}</button>
            ))}
          </div>

          <div className={styles.bulkGroup}>
            <span className={styles.bulkLabel}>Frequency</span>
            {FREQUENCIES.map(f => (
              <button key={f.key} type="button" className={styles.bulkBtn}
                onClick={() => applyUpdate(() => ({ frequency: f.key }))}>{f.label}</button>
            ))}
          </div>

          <div className={styles.bulkGroup}>
            <span className={styles.bulkLabel}>Rating</span>
            {[1, 2, 3, 4, 5].map(n => (
              <button key={n} type="button" className={styles.bulkBtn}
                onClick={() => applyUpdate(() => ({ rating: n }))}>{n}★</button>
            ))}
            <button type="button" className={styles.bulkBtn}
              onClick={() => applyUpdate(() => ({ rating: null }))}>✕</button>
          </div>

          <div className={styles.bulkGroup}>
            <span className={styles.bulkLabel}>Bucket</span>
            <select className={styles.bulkSelect} value={bulkBucket} onChange={e => setBulkBucket(e.target.value)}>
              {BUCKETS.map(b => <option key={b.key} value={b.key}>{b.label}</option>)}
            </select>
            <button type="button" className={styles.bulkBtn} onClick={() => applyBucket(bulkBucket, false)}>+ Add</button>
            <button type="button" className={styles.bulkBtn} onClick={() => applyBucket(bulkBucket, true)}>− Remove</button>
          </div>

          <div className={styles.bulkGroup}>
            <span className={styles.bulkLabel}>Tag</span>
            <select className={styles.bulkSelect} value={tagField} onChange={e => setTagField(e.target.value)}>
              <option value="cuisines">Category</option>
              <option value="locations">Location</option>
            </select>
            <input className={styles.bulkInput} list="bulk-tag-suggestions" value={tagValue}
              onChange={e => setTagValue(e.target.value)} placeholder="value"
              onKeyDown={e => { if (e.key === 'Enter') applyTag(false); }} />
            <datalist id="bulk-tag-suggestions">
              {(tagField === 'cuisines' ? cuisineSuggestions : locationSuggestions).map(s => <option key={s} value={s} />)}
            </datalist>
            <button type="button" className={styles.bulkBtn} onClick={() => applyTag(false)}>+ Add</button>
            <button type="button" className={styles.bulkBtn} onClick={() => applyTag(true)}>− Remove</button>
          </div>

          <div className={styles.tableSpacer} />
          <button type="button" className={styles.bulkDeleteBtn} onClick={handleBulkDelete}>Delete</button>
          <button type="button" className={styles.linkBtn} onClick={clearSelection}>Clear</button>
        </div>
      )}
      {showSettings && (
        <div className={styles.tableSettingsPopover}>
          <div className={styles.tableSettingsHeader}>
            <span>Show columns</span>
            <button type="button" className={styles.linkBtn} onClick={resetColumns}>
              Reset
            </button>
          </div>
          <div className={styles.tableSettingsGrid}>
            {columns.map(c => (
              <label key={c.key} className={styles.tableSettingsItem}>
                <input
                  type="checkbox"
                  checked={c.visible}
                  onChange={() => updatePref(c.key, { visible: !c.visible })}
                />
                {c.label}
              </label>
            ))}
          </div>
        </div>
      )}
      {items.length === 0 ? (
        <div className={styles.empty}>
          <p className={styles.emptyText}>Nothing matches the current filters.</p>
        </div>
      ) : (
        <div className={styles.tableScroll}>
          <table className={styles.dataTable} style={{ width: totalWidth }}>
            <colgroup>
              {rankActive && <col style={{ width: RANK_COL_W }} />}
              {showSelect && <col style={{ width: SELECT_COL_W }} />}
              {visibleColumns.map(c => (
                <col key={c.key} style={{ width: c.width }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {rankActive && (
                  <th style={{ width: RANK_COL_W, textAlign: 'center' }} title={`Your ranking within ${rankCtx.label}`}>
                    Rank
                  </th>
                )}
                {showSelect && (
                  <th style={{ width: SELECT_COL_W, textAlign: 'center' }}>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      title={allSelected ? 'Deselect all' : 'Select all'}
                    />
                  </th>
                )}
                {visibleColumns.map(c => {
                  const isSorted = sort.key === c.key;
                  return (
                    <th key={c.key} style={{ width: c.width }}>
                      <button
                        type="button"
                        className={styles.tableHeaderBtn}
                        onClick={() => toggleSort(c.key)}
                      >
                        <span>{c.label}</span>
                        <span className={styles.tableSortIndicator}>
                          {isSorted ? (sort.dir === 'asc' ? '▲' : '▼') : ''}
                        </span>
                      </button>
                      <span
                        className={styles.tableColResizer}
                        onPointerDown={e => startResize(e, c.key, c.width)}
                        title="Drag to resize column"
                      />
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {sortedItems.map(r => {
                const rankPos = rankActive ? rankCtx.positionOf(r.id) : null;
                // Anyone with access can reorder the shared list (a rejected
                // write surfaces via persistOwner's alert), so don't gate on
                // "is this my own restaurant".
                const canRank = rankActive && rankPos != null;
                return (
                <tr key={r.id} className={styles.tableRow} onClick={() => onRowClick(r)}>
                  {rankActive && (
                    <td style={{ width: RANK_COL_W }} onClick={e => e.stopPropagation()}>
                      {canRank ? (
                        <div className={styles.rankCell}>
                          <span className={styles.rankNum}>{rankPos}</span>
                          <span className={styles.rankArrows}>
                            <button
                              type="button"
                              className={styles.rankArrow}
                              title="Move up"
                              disabled={rankPos <= 1}
                              onClick={() => rankCtx.onMove(r.id, 'up')}
                            >▲</button>
                            <button
                              type="button"
                              className={styles.rankArrow}
                              title="Move down"
                              onClick={() => rankCtx.onMove(r.id, 'down')}
                            >▼</button>
                          </span>
                        </div>
                      ) : (
                        <span className={styles.rankNum}>—</span>
                      )}
                    </td>
                  )}
                  {showSelect && (
                    <td style={{ width: SELECT_COL_W, textAlign: 'center' }} onClick={e => e.stopPropagation()}>
                      {myRestaurantIds.has(r.id) ? (
                        <input
                          type="checkbox"
                          checked={selectedIds.has(r.id)}
                          onChange={() => toggleRow(r.id)}
                        />
                      ) : null}
                    </td>
                  )}
                  {visibleColumns.map(c => {
                    const value = cellValueFor(r, c.key);
                    if (c.key === 'takenJoanne' && r.takenJoanne) {
                      return (
                        <td key={c.key} style={{ width: c.width, color: JOANNE_COLOR, fontWeight: 700, textAlign: 'center' }}>
                          ✓
                        </td>
                      );
                    }
                    if (c.key === 'rating' && r.rating != null) {
                      return (
                        <td key={c.key} style={{ width: c.width, color: '#F5A623' }}>
                          {value}
                        </td>
                      );
                    }
                    if (c.key === 'url' && r.url) {
                      return (
                        <td key={c.key} style={{ width: c.width }}>
                          <a href={r.url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>
                            {value}
                          </a>
                        </td>
                      );
                    }
                    if (c.key === 'name') {
                      // The flag sits on the name, which is what you read first
                      // and what you'd compare against the other row. It says
                      // "possible" and never hides or merges anything — two
                      // branches of a chain SHOULD be two rows, and the page
                      // can't tell those from a genuine double-entry.
                      const dupe = duplicates.get(r.id);
                      const why = duplicateReason(dupe);
                      return (
                        <td key={c.key} style={{ width: c.width }} title={why || (value && value.length > 60 ? value : undefined)}>
                          {value}
                          {why && <span className={styles.dupeFlag} aria-label={why}> ⚠</span>}
                        </td>
                      );
                    }
                    return (
                      <td key={c.key} style={{ width: c.width }} title={value && value.length > 60 ? value : undefined}>
                        {value}
                      </td>
                    );
                  })}
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// The Category list inside the ⚙ popup. This is the old
// left-sidebar menu relocated here: every row filters the page on click (and
// closes the popup), and each row carries a hover control to manage the master
// list — remove a curated entry, or add an in-use-but-unlisted tag. Edits
// persist immediately (onSetValues), so filtering and managing never collide.
function MasterListSection({ title, help, itemPrefix = '', values, counts, activeFilter, onFilter, onSetValues, placeholder }) {
  const [draft, setDraft] = useState('');

  const add = (raw) => {
    const cleaned = (raw || '').trim();
    if (!cleaned) return;
    if (values.some(v => v.toLowerCase() === cleaned.toLowerCase())) { setDraft(''); return; }
    onSetValues([...values, cleaned]);
    setDraft('');
  };
  const remove = (name) => onSetValues(values.filter(v => v !== name));

  // Tags used on a spot (mine or a friend's) that aren't curated yet — offered
  // as "+ add to list" so the master list stays the source for the menu.
  const listedLower = new Set(values.map(v => v.toLowerCase()));
  const notListed = Array.from(counts.keys())
    .filter(n => !listedLower.has(n.toLowerCase()))
    .sort((a, b) => a.localeCompare(b));

  const sortedValues = [...values].sort((a, b) => a.localeCompare(b));

  return (
    <div className={styles.masterSection}>
      <div className={styles.sidebarHeader}>
        <span className={styles.sidebarTitle}>{title}</span>
        <span className={styles.sidebarCount}>{values.length}</span>
      </div>
      <p className={styles.hintText}>{help}</p>

      <button
        type="button"
        className={`${styles.sidebarItem} ${!activeFilter ? styles.sidebarItemActive : ''}`}
        onClick={() => onFilter(null)}
      >
        <span className={styles.sidebarItemName}>All {title.toLowerCase()}</span>
      </button>

      {sortedValues.length === 0 && notListed.length === 0 && (
        <div className={styles.sidebarEmpty}>Nothing yet — add one below.</div>
      )}

      {sortedValues.map(v => {
        const n = counts.get(v) || 0;
        return (
          <div key={`v-${v}`} className={styles.sidebarItemRow}>
            <button
              type="button"
              className={`${styles.sidebarItem} ${activeFilter === v ? styles.sidebarItemActive : ''} ${n === 0 ? styles.sidebarItemDim : ''}`}
              onClick={() => onFilter(v)}
            >
              <span className={styles.sidebarItemName}>{itemPrefix}{v}</span>
              <span className={styles.sidebarItemCount}>{n}</span>
            </button>
            <button
              type="button"
              className={styles.sidebarRenameBtn}
              onClick={() => remove(v)}
              title={`Remove "${v}" from the list`}
              aria-label={`Remove ${v}`}
            >
              ✕
            </button>
          </div>
        );
      })}

      {notListed.length > 0 && (
        <p className={styles.masterSubhead}>In use, not on your list</p>
      )}
      {notListed.map(n => (
        <div key={`u-${n}`} className={styles.sidebarItemRow}>
          <button
            type="button"
            className={`${styles.sidebarItem} ${activeFilter === n ? styles.sidebarItemActive : ''}`}
            onClick={() => onFilter(n)}
          >
            <span className={styles.sidebarItemName}>{itemPrefix}{n}</span>
            <span className={styles.sidebarItemCount}>{counts.get(n)}</span>
          </button>
          <button
            type="button"
            className={styles.sidebarRenameBtn}
            onClick={() => add(n)}
            title={`Add "${n}" to the list`}
            aria-label={`Add ${n} to the list`}
          >
            +
          </button>
        </div>
      ))}

      <input
        type="text"
        className={styles.input}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(draft); } }}
        onBlur={() => add(draft)}
        placeholder={placeholder}
      />
    </div>
  );
}

// Editor for the bucket list itself — add, rename, re-icon, reorder, delete.
// Keys are frozen once assigned (rename only touches the label) so existing spot
// assignments never break. Deleting a bucket just removes its definition; spots
// tagged with it fall back to Unsorted (bucketsOf filters unknown keys). Save
// writes users/{uid}.eatingOutBuckets, shared with mobile.
function BucketSettingsModal({ buckets, counts, onSave, onClose }) {
  // Editable draft: each row keeps its original key (undefined for new rows).
  // `ratingCategories` undefined means "use the built-in set for this bucket" —
  // it only becomes an explicit list once you customise it.
  const [rows, setRows] = useState(() => buckets.map(b => ({
    key: b.key,
    label: b.label,
    icon: b.icon,
    ratingCategories: sanitizeRatingCategories(b.ratingCategories).length
      ? sanitizeRatingCategories(b.ratingCategories)
      : undefined,
  })));
  // Which bucket's rating categories are open. One at a time keeps the modal
  // from turning into a wall of inputs.
  const [openCats, setOpenCats] = useState(null);

  const setRow = (i, patch) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const addRow = () => setRows(rs => [...rs, { key: undefined, label: '', icon: '🍴' }]);
  const removeRow = (i) => setRows(rs => rs.filter((_, j) => j !== i));
  const move = (i, dir) => setRows(rs => {
    const j = i + dir;
    if (j < 0 || j >= rs.length) return rs;
    const next = rs.slice();
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });

  // What a row rates on right now — its own list once customised, else the
  // built-in set for that bucket key (or the base four for a brand-new bucket).
  const catsFor = (r) => r.ratingCategories
    || DEFAULT_BUCKET_RATING_CATEGORIES[r.key]
    || BASE_RATING_CATEGORIES;
  const setCats = (i, next) => setRow(i, { ratingCategories: next });
  const editCat = (i, ci, label) => setCats(i, catsFor(rows[i]).map((c, j) => (j === ci ? { ...c, label } : c)));
  const addCat = (i) => setCats(i, [...catsFor(rows[i]), { key: undefined, label: '' }]);
  const removeCat = (i, ci) => setCats(i, catsFor(rows[i]).filter((_, j) => j !== ci));
  const resetCats = (i) => setRow(i, { ratingCategories: undefined });

  const handleSave = () => {
    // Assign keys to new rows (slug of label, unique), drop blank-label rows.
    const used = new Set(rows.map(r => r.key).filter(Boolean));
    const out = [];
    for (const r of rows) {
      const label = (r.label || '').trim();
      if (!label) continue;
      const key = r.key || makeBucketKey(label, used);
      const bucket = { key, label, icon: (r.icon || '').trim() || '🍴' };
      if (r.ratingCategories) {
        // Existing categories keep their key so the votes already cast under it
        // survive a rename; a new one gets a slug of its label, deliberately
        // NOT uniquified so the same name means the same thing across buckets.
        const cats = [];
        const seen = new Set();
        for (const c of r.ratingCategories) {
          const cl = (c.label || '').trim();
          if (!cl) continue;
          const ck = c.key || makeRatingKey(cl);
          if (seen.has(ck)) continue;
          seen.add(ck);
          cats.push({ key: ck, label: cl });
        }
        if (cats.length) bucket.ratingCategories = cats;
      }
      out.push(bucket);
    }
    onSave(out);
    onClose();
  };

  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={styles.modal} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>Edit buckets</h2>
          <button type="button" className={styles.iconBtn} onClick={onClose}>✕</button>
        </div>
        <div className={styles.modalBody}>
          <p className={styles.hintText} style={{ marginTop: 0 }}>
            Rename a bucket or change its emoji, reorder with ▲▼, or ＋ add your own.
            Deleting a bucket just moves its spots to Unsorted — nothing is lost.
            ★ sets the categories spots in that bucket are rated on.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {rows.map((r, i) => (
              <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    className={styles.input}
                    style={{ width: 52, textAlign: 'center', flex: '0 0 auto' }}
                    value={r.icon}
                    onChange={e => setRow(i, { icon: e.target.value })}
                    aria-label="Emoji"
                    maxLength={4}
                  />
                  <input
                    className={styles.input}
                    style={{ flex: 1 }}
                    value={r.label}
                    onChange={e => setRow(i, { label: e.target.value })}
                    placeholder="Bucket name"
                    aria-label="Bucket name"
                  />
                  {r.key && counts?.get(r.key) ? (
                    <span className={styles.hintText} style={{ flex: '0 0 auto' }} title="spots in this bucket">{counts.get(r.key)}</span>
                  ) : null}
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => setOpenCats(openCats === i ? null : i)}
                    title={`Rating categories for ${r.label || 'this bucket'}`}
                    aria-expanded={openCats === i}
                  >{openCats === i ? '★' : '☆'}</button>
                  <button type="button" className={styles.iconBtn} onClick={() => move(i, -1)} disabled={i === 0} title="Move up">▲</button>
                  <button type="button" className={styles.iconBtn} onClick={() => move(i, 1)} disabled={i === rows.length - 1} title="Move down">▼</button>
                  <button type="button" className={styles.iconBtn} onClick={() => removeRow(i)} title="Delete bucket">🗑️</button>
                </div>

                {openCats === i && (
                  <div className={styles.bucketRatingPanel}>
                    <p className={styles.hintText} style={{ marginTop: 0 }}>
                      What spots in <strong>{r.label || 'this bucket'}</strong> get rated on.
                      Renaming a category keeps the ratings already given; removing one stops
                      it being asked for, but past scores still show on the spot.
                      {!r.ratingCategories && ' Using the built-in set — edit anything to make it your own.'}
                    </p>
                    {catsFor(r).map((c, ci) => (
                      <div key={ci} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input
                          className={styles.input}
                          style={{ flex: 1 }}
                          value={c.label}
                          onChange={e => editCat(i, ci, e.target.value)}
                          placeholder="Category name"
                          aria-label="Rating category name"
                        />
                        <button type="button" className={styles.iconBtn} onClick={() => removeCat(i, ci)} title="Remove category">🗑️</button>
                      </div>
                    ))}
                    <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                      <button type="button" className={styles.secondaryBtn} onClick={() => addCat(i)}>＋ Add category</button>
                      {r.ratingCategories && (
                        <button type="button" className={styles.iconBtn} onClick={() => resetCats(i)} title="Back to the built-in categories">Reset</button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
          <button type="button" className={styles.secondaryBtn} style={{ marginTop: 12 }} onClick={addRow}>＋ Add bucket</button>
        </div>
        <div className={styles.modalFooter}>
          <div className={styles.footerSpacer} />
          <button type="button" className={styles.iconBtn} onClick={onClose}>Cancel</button>
          <button type="button" className={styles.primaryBtn} onClick={handleSave}>Save</button>
        </div>
      </div>
    </div>
  );
}

// The ⚙ popup: the single home for Categories. Filter the page from here
// (click a row) and manage the master list in the same place. Soft source of
// truth — the list seeds the menu + edit-modal suggestions, but free-text tags
// on an individual spot still work. There used to be a second, separate
// "Categories (for voting)" list here; it was merged into this one on
// 2026-09-28 (see utils/spotCategories.js). The props keep the `cuisine` names
// because the storage field is still `cuisines`.
function MasterListSettingsModal({
  cuisines, cuisineCounts, activeCuisine, onFilterCuisine, onSetCuisines, onClose,
}) {
  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={styles.modal} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>Categories</h2>
          <button type="button" className={styles.iconBtn} onClick={onClose}>✕</button>
        </div>
        <div className={styles.modalBody}>
          <MasterListSection
            title="Categories"
            help="Every ranking groups by these. Click one to filter the list. Hover a row to remove it, or ＋ an in-use category to add it."
            values={cuisines}
            counts={cuisineCounts}
            activeFilter={activeCuisine}
            onFilter={onFilterCuisine}
            onSetValues={onSetCuisines}
            placeholder="Add a category and press Enter"
          />
        </div>
        <div className={styles.modalFooter}>
          <div className={styles.footerSpacer} />
          <button type="button" className={styles.primaryBtn} onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

export function EatingOutPage({ user, sharedFromFriends = [], votesFromFriends = [], onClose, initialCategory = null, onFriendsChanged }) {
  // Per-owner restaurant arrays. Shape:
  //   { [ownerUid]: { username, restaurants } }
  // `user.uid` is always present (my own list). Each entry from
  // `sharedFromFriends` adds an owner whose list I can also see/edit.
  const [ownerData, setOwnerData] = useState({});
  const [loading, setLoading] = useState(true);
  // Spots whose other-people's-ratings you've asked to see, this visit. Shared
  // by the ratings table in the popup and the ★ badge on the card so the two
  // can't contradict each other — see RatingRevealContext.
  const [revealedRatings, setRevealedRatings] = useState(() => new Set());
  const ratingReveal = useMemo(() => ({
    isRevealed: key => revealedRatings.has(key),
    setRevealed: (key, on) => setRevealedRatings(prev => {
      if (prev.has(key) === !!on) return prev;   // no-op keeps the cards from re-rendering
      const next = new Set(prev);
      if (on) next.add(key); else next.delete(key);
      return next;
    }),
  }), [revealedRatings]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  // The category filter. Categories are stored as `cuisines` — the separate
  // "Categories (for voting)" list and its own filter were merged into this one
  // on 2026-09-28 (see utils/spotCategories.js), so `initialCategory` (a deep
  // link from elsewhere in the app) seeds it too.
  const [activeCuisine, setActiveCuisine] = useState(initialCategory);
  // Default the neighborhood filter to Williamsburg (the app's home area — also
  // the map's default center). Case-insensitive match downstream, so the exact
  // stored casing doesn't matter; toggling the Williamsburg pill clears it.
  const [activeLocation, setActiveLocation] = useState('Williamsburg');
  const [activeBucket, setActiveBucket] = useState(null);
  const [activeHealth, setActiveHealth] = useState(null);
  const [showRetired, setShowRetired] = useState(false);
  // Phones only: whether the filter panel is unfolded (it's always open on a
  // wide screen — see .filterPanel).
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [showAllNeighborhoods, setShowAllNeighborhoods] = useState(false);
  const [proximityQuery, setProximityQuery] = useState('');
  const [proximityCenter, setProximityCenter] = useState(null);
  const [proximityResolving, setProximityResolving] = useState(false);
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null); // friend's spot → rank + comment sheet
  // Visits logged from Wealth Architect (api/wealth-sync.js). Your own only —
  // a friend's spending isn't readable, and isn't shown on their shared spots.
  const [spotVisits, setSpotVisits] = useState({});
  useEffect(() => subscribeSpotVisits(user?.uid, setSpotVisits), [user?.uid]);
  const visitStats = useMemo(() => visitStatsByPlace(spotVisits), [spotVisits]);
  const myVisitStats = useCallback(
    (r) => (r && r._ownerUid === user?.uid ? visitStats.get(r.id) : undefined),
    [visitStats, user?.uid],
  );
  const isMySpot = useCallback((r) => r?._ownerUid === user?.uid, [user?.uid]);
  const [adding, setAdding] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bucketsOpen, setBucketsOpen] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(false);
  // The user's editable bucket list (users/{uid}.eatingOutBuckets), mirrored into
  // the module-level BUCKETS by applyBucketConfig so the helpers see it. Seeds
  // from DEFAULT_BUCKETS until they've saved their own.
  const [bucketConfig, setBucketConfig] = useState(DEFAULT_BUCKETS);
  // My curated master vocabulary, loaded from my own user doc. `null` = never
  // saved (so the settings editor seeds itself from whatever tags are already
  // in use). These seed suggestions + the sidebar; they don't restrict what
  // can be typed on a spot — see cuisineSuggestions. `masterCategories` is the
  // pre-merge second list (eatingOutCategories), only read so it can be folded
  // into the category list; the next save empties it.
  const [masterCuisines, setMasterCuisines] = useState(null);
  const [masterCategories, setMasterCategories] = useState(null);
  // Default to List view — it's where the ranking controls live, so voting is
  // visible without switching. (Table/Map remain one tap away.)
  const [viewMode, setViewMode] = useState('list');
  // Which score the Rankings tab orders by — 'overall' or one rating category.
  const [rankMetric, setRankMetric] = useState('overall');
  // Rankings tab: one flat list, or the same ranking cut per cuisine. Lifted
  // beside rankMetric so switching tabs (or opening a group pop-out) does not
  // silently drop back to the flat list.
  const [rankGrouped, setRankGrouped] = useState(true);
  // Label of the group whose ranking is popped out over the page, or null.
  // Filtering to a location already narrows `visible`, so the pop-out just
  // ranks that — no separate scoping to keep in step.
  const [rankingPopout, setRankingPopout] = useState(null);
  // A neighbourhood chip pops its ranking only from the plain list. (Bucket
  // chips never do — they just filter.)
  // On the map, table, Try Next or Rankings views the chip is there to FILTER
  // what you're looking at — a modal over the map is the opposite of that, and
  // the Rankings view already is the ranking. Clearing (null) always closes it.
  const popRanking = (label) => {
    setRankingPopout(label && viewMode === 'list' ? label : null);
  };
  // List density: 'compact' shows just rank + name (more places per screen),
  // 'detailed' shows the full cards with photos/ratings. Persisted per browser.
  const [listDensity, setListDensity] = useState(() => {
    try { return localStorage.getItem('sunday-eating-out-density') === 'detailed' ? 'detailed' : 'compact'; }
    catch { return 'compact'; }
  });
  const setDensity = useCallback((d) => {
    setListDensity(d);
    try { localStorage.setItem('sunday-eating-out-density', d); } catch { /* ignore */ }
  }, []);
  // List grouping: 'category' cuts the list into one section per category (like
  // Rankings → By category), 'all' is the single Want / Ranked / Hold list.
  const [listGrouping, setListGroupingState] = useState(() => {
    try { return localStorage.getItem('sunday-eating-out-list-grouping') === 'all' ? 'all' : 'category'; }
    catch { return 'category'; }
  });
  const setListGrouping = useCallback((g) => {
    setListGroupingState(g);
    try { localStorage.setItem('sunday-eating-out-list-grouping', g); } catch { /* ignore */ }
  }, []);
  // Hide bars / breweries / clubs on the "where do we eat" views. On by
  // default; the choice sticks per browser.
  const [hideDrinks, setHideDrinksState] = useState(() => {
    try { return localStorage.getItem('sunday-eating-out-hide-drinks') !== '0'; }
    catch { return true; }
  });
  const setHideDrinks = useCallback((v) => {
    setHideDrinksState(v);
    try { localStorage.setItem('sunday-eating-out-hide-drinks', v ? '1' : '0'); } catch { /* ignore */ }
  }, []);
  const [geocodingProgress, setGeocodingProgress] = useState(null);
  const cancelGeocodeRef = useRef(false);
  // Live collaborative ratings for every visible owner's spots, keyed
  // `${ownerUid}__${spotId}` → rating docs. Feeds the compact card badge; the
  // detail/edit view subscribes per-spot for the full input + breakdown.
  const [ratingsBySpot, setRatingsBySpot] = useState({});

  // Subscribe to my own doc + every friend who has shared their list with me.
  // Each subscription updates only its slice of ownerData so changes by either
  // party (truly shared list) propagate live.
  const sharerUids = useMemo(
    () => sharedFromFriends.map(s => s.uid).filter(Boolean).join('|'),
    [sharedFromFriends],
  );
  const sharerMeta = useMemo(() => {
    const m = {};
    for (const s of sharedFromFriends) m[s.uid] = s.username || 'friend';
    return m;
  }, [sharedFromFriends]);
  useEffect(() => {
    if (!user?.uid) {
      setOwnerData({});
      setLoading(false);
      return;
    }
    const ownerUids = [user.uid, ...sharerUids.split('|').filter(Boolean)];
    // The list itself moved to users/{uid}/data/eatingOut, so each owner needs
    // two listeners: the subdoc for the spots, and the user doc for the things
    // that stayed on it (username, master category list, buckets).
    const listUnsubs = ownerUids.map(uid => subscribeRestaurants(uid, (rows) => {
      setOwnerData(prev => ({
        ...prev,
        [uid]: { username: prev[uid]?.username ?? (uid === user.uid ? null : (sharerMeta[uid] || 'friend')), restaurants: rows },
      }));
      setLoading(false);
    }));
    const unsubs = ownerUids.map(uid => {
      const ref = doc(db, 'users', uid);
      return onSnapshot(
        ref,
        (snap) => {
          if (snap.metadata.hasPendingWrites && uid === user.uid) return;
          const data = snap.data() || {};
          // Legacy fallback only: an account not migrated yet still carries the
          // array here. Once it's gone the subdoc listener above owns the list.
          const legacy = Array.isArray(data.restaurants) ? data.restaurants : null;
          const username = uid === user.uid ? null : (sharerMeta[uid] || data.username || 'friend');
          if (uid === user.uid) {
            // Master vocabulary lives on my own doc only. Keep `null` when the
            // fields are absent so the editor knows to seed from used tags.
            setMasterCuisines(Array.isArray(data.eatingOutCuisines) ? data.eatingOutCuisines : null);
            setMasterCategories(Array.isArray(data.eatingOutCategories) ? data.eatingOutCategories : null);
            // Bucket definitions are editable + shared with mobile. Mirror into
            // the module-level BUCKETS (in this callback, before the re-render)
            // so every helper/chip reflects the saved list.
            const eff = effectiveBucketConfig(data.eatingOutBuckets);
            applyBucketConfig(eff);
            setBucketConfig(eff);
          }
          setOwnerData(prev => ({
            ...prev,
            [uid]: {
              username,
              restaurants: (prev[uid]?.restaurants?.length ? prev[uid].restaurants : (legacy || prev[uid]?.restaurants || [])),
            },
          }));
          setLoading(false);
        },
        (err) => {
          // Friends without share-grant will reject on the listener; ignore.
          if (uid !== user.uid) return;
          console.error('EatingOutPage subscription error:', err);
          setLoading(false);
        },
      );
    });
    return () => { unsubs.forEach(u => u && u()); listUnsubs.forEach(u => u && u()); };
  }, [user?.uid, sharerUids, sharerMeta]);

  // Live ratings for every visible owner's spots (one subscription for the whole
  // list) so cards can show a compact aggregate without a listener each.
  useEffect(() => {
    if (!user?.uid) { setRatingsBySpot({}); return undefined; }
    const ownerUids = [user.uid, ...sharerUids.split('|').filter(Boolean)];
    const unsub = subscribeEatingOutRatings(ownerUids, setRatingsBySpot);
    return () => { if (unsub) unsub(); };
  }, [user?.uid, sharerUids]);

  // Tag each restaurant with the owner so downstream logic (persist, badges,
  // voting) knows where each row came from. Also folds any pre-merge
  // `categories` into `cuisines` (the one category list) so every filter,
  // count, ranking, card and export below sees a single merged list.
  const restaurants = useMemo(() => {
    const out = [];
    for (const [ownerUid, entry] of Object.entries(ownerData)) {
      if (!entry || !Array.isArray(entry.restaurants)) continue;
      for (const r of entry.restaurants) {
        out.push({
          ...withMergedCategories(r),
          _ownerUid: ownerUid,
          _ownerUsername: entry.username,
          _isMine: ownerUid === user?.uid,
        });
      }
    }
    return out;
  }, [ownerData, user?.uid]);

  // Suggestions + sidebar draw from the curated master list AND any tag already
  // in use, so the master list drives the vocabulary without ever hiding a tag
  // that's actually on a spot (soft source of truth).
  const cuisineSuggestions = useMemo(() => {
    const set = new Set(mergeCategoryLists(masterCuisines, masterCategories));
    for (const r of restaurants) for (const c of (r.cuisines || [])) set.add(c);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [restaurants, masterCuisines, masterCategories]);

  // Category chips per bucket, for the Category fields (BucketCategorySuggestions).
  const suggestCategories = useCallback(
    (buckets, exclude, skipId) => categoriesForBuckets(restaurants, buckets, {
      bucketsOf, categoriesOf: realCuisines, exclude, skipId,
    }),
    [restaurants],
  );

  const locationSuggestions = useMemo(() => {
    const set = new Set();
    for (const r of restaurants) for (const l of (r.locations || [])) set.add(l);
    return Array.from(set).sort();
  }, [restaurants]);



  // Locations that exist on MY own list (lowercased) — only these can be
  // bulk-renamed, since renaming never touches a friend's shared list.
  const myLocationNames = useMemo(() => {
    const set = new Set();
    for (const r of (ownerData[user?.uid]?.restaurants || [])) {
      for (const l of (r.locations || [])) set.add(l.toLowerCase());
    }
    return set;
  }, [ownerData, user?.uid]);

  // Ids of restaurants on MY own list — only these are bulk-editable (a
  // friend's shared list is never mutated, matching bulk-import/rename).
  const myRestaurantIds = useMemo(
    () => new Set((ownerData[user?.uid]?.restaurants || []).map(r => r.id)),
    [ownerData, user?.uid],
  );

  // Tapping a spot: my own opens the editor; a friend's opens the read-only
  // ratings + comment sheet (no editing someone else's list).
  const openSpot = useCallback((r) => {
    if (r._isMine) setEditing(r);
    else setViewing(r);
  }, []);

  /**
   * Every filter on the page, as one predicate.
   *
   * `applyStatus` exists for the tried-% in the header, which has to ignore the
   * Want-to-try / Visited filter and honour all the others: measured against a
   * list already narrowed to one status it could only ever read 0% or 100%,
   * while "of my Mexican places, how many have I been to" is the whole question
   * worth asking. Shared with `visible` so the two can't drift — the number in
   * the header always describes the list on the page.
   */
  const passesFilters = useCallback((r, { status = true, bucket = true, location = true, health = true } = {}) => {
    const q = search.trim().toLowerCase();
    if (!showRetired && r.frequency === 'retired') return false;
    if (status && filter !== 'all' && r.status !== filter) return false;
    if (activeCuisine && !(r.cuisines || []).some(c => c.toLowerCase() === activeCuisine.toLowerCase())) return false;
    if (location && activeLocation && !(r.locations || []).some(l => l.toLowerCase() === activeLocation.toLowerCase())) return false;
    if (bucket && activeBucket && !restaurantMatchesBucket(r, activeBucket)) return false;
    if (health && activeHealth && healthOf(r) !== activeHealth) return false;
    if (q) {
      const hay = [
        r.name, r.dish, r.address, r.notes, r.description, r.ratingLabel,
        ...(r.cuisines || []), ...(r.locations || []),
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }, [filter, activeCuisine, activeLocation, activeBucket, activeHealth, showRetired, search]);

  /**
   * How much of the list you have actually been to. Counts `hasBeenVisited`
   * rather than `status === 'visited'`, so a spot carrying a visit date is
   * counted as tried whatever its status says — the date is the harder evidence.
   * Joanne's share is the same list counted by `takenJoanne`.
   */
  const triedStats = useMemo(() => {
    let total = 0;
    let tried = 0;
    let joanne = 0;
    for (const r of restaurants) {
      if (!passesFilters(r, { status: false })) continue;
      total++;
      if (hasBeenVisited(r)) tried++;
      if (r.takenJoanne) joanne++;
    }
    const pctOf = n => (total ? Math.round((n / total) * 100) : null);
    return { total, tried, pct: pctOf(tried), joanne, joannePct: pctOf(joanne) };
  }, [restaurants, passesFilters]);

  /**
   * Want-to-try counts per bucket, for the Try Next subtabs.
   *
   * Counted with the bucket filter OFF, so every tab can show what it WOULD
   * contain — a count measured through the active bucket would read zero on
   * every tab but the open one, which is exactly the number you don't need.
   * Every other filter still applies, so the tabs describe the list on screen.
   */
  const tryNextBucketCounts = useMemo(() => {
    const counts = { __all__: 0, unsorted: 0 };
    for (const r of restaurants) {
      if (r.status !== 'want-to-try') continue;
      if (!passesFilters(r, { bucket: false })) continue;
      counts.__all__++;
      const bs = bucketsOf(r);
      if (bs.length === 0) counts.unsorted++;
      for (const b of bs) counts[b] = (counts[b] || 0) + 1;
    }
    return counts;
  }, [restaurants, passesFilters]);

  /**
   * Counts for the filter sidebar. Each group is counted with ITS OWN filter
   * off and every other one on, so an option shows what picking it would give
   * you — counted through its own filter, every option but the picked one
   * would read 0. The same rule tryNextBucketCounts follows for its tabs.
   */
  const facetCounts = useMemo(() => {
    const status = { all: 0 };
    const buckets = { unsorted: 0 };
    const locations = new Map();
    const health = {};
    for (const r of restaurants) {
      if (passesFilters(r, { status: false })) {
        status.all++;
        status[r.status] = (status[r.status] || 0) + 1;
      }
      if (passesFilters(r, { bucket: false })) {
        for (const b of bucketConfig) {
          if (restaurantMatchesBucket(r, b.key)) buckets[b.key] = (buckets[b.key] || 0) + 1;
        }
        if (restaurantMatchesBucket(r, 'unsorted')) buckets.unsorted++;
      }
      if (passesFilters(r, { location: false })) {
        for (const l of (r.locations || [])) locations.set(l, (locations.get(l) || 0) + 1);
      }
      if (passesFilters(r, { health: false })) {
        const h = healthOf(r);
        if (h) health[h] = (health[h] || 0) + 1;
      }
    }
    // bucketConfig is the list BUCKETS mirrors; reading it here (not BUCKETS)
    // is what makes an added or removed bucket recount.
    return { status, buckets, locations, health };
  }, [restaurants, passesFilters, bucketConfig]);

  // Neighborhoods for the filter panel: every one with a spot under the other
  // filters, most-used first. The active one is kept even at 0 so it can
  // always be clicked back off.
  const neighborhoods = useMemo(() => {
    const isActive = (name) => !!activeLocation && activeLocation.toLowerCase() === name.toLowerCase();
    const list = [...facetCounts.locations].map(([name, count]) => ({ name, count }));
    if (activeLocation && !list.some(l => isActive(l.name))) list.push({ name: activeLocation, count: 0 });
    list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    // The active one leads, so it's never hidden behind "Show all".
    return [...list.filter(l => isActive(l.name)), ...list.filter(l => !isActive(l.name))];
  }, [facetCounts, activeLocation]);

  const activeFilterCount = (filter !== 'all' ? 1 : 0) + (activeLocation ? 1 : 0)
    + (activeBucket ? 1 : 0) + (activeHealth ? 1 : 0) + (showRetired ? 1 : 0)
    + (search.trim() ? 1 : 0) + (proximityCenter ? 1 : 0) + (activeCuisine ? 1 : 0);
  const resetFilters = () => {
    setFilter('all');
    setSearch('');
    setActiveLocation(null);
    setActiveBucket(null);
    setActiveHealth(null);
    setShowRetired(false);
    setActiveCuisine(null);
    setProximityCenter(null);
    setProximityQuery('');
    popRanking(null);
  };

  const visible = useMemo(() => {
    let list = restaurants.filter(r => passesFilters(r));

    if (proximityCenter) {
      list = list
        .map(r => {
          const lat = coerceCoord(r.lat);
          const lng = coerceCoord(r.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { r, d: null };
          return { r, d: haversineMiles(proximityCenter, { lat, lng }) };
        })
        .filter(x => x.d != null)
        .sort((a, b) => a.d - b.d)
        .map(x => ({ ...x.r, _distance: x.d }));
    }
    // Otherwise the list stays in master order — each owner's `restaurants`
    // array order IS the shared ranking (rank = position; renumbered within
    // whatever filter is active). The ▲▼ controls reorder that array.
    //
    // Float "want to try" spots above already-visited ones so the next places
    // to try surface at the top. Array.sort is stable, so each status group
    // keeps its manual ▲▼ ranking order within the partition. Skipped when the
    // status filter already narrows to a single group (no-op then anyway).
    else {
      // Hold off sinks below both: it's the list of places you're NOT going to.
      const rank = r => (r.status === 'hold-off' ? 2 : r.status === 'visited' ? 1 : 0);
      list = [...list].sort((a, b) => rank(a) - rank(b));
    }
    // The Next Spot pin outranks every ordering above it, including proximity:
    // it is an explicit "this is the one", so it should not slide down the page
    // because somewhere closer exists. Stable, so everything else keeps the
    // order the branch above gave it.
    list = [...list].sort((a, b) => (isNextSpot(b) ? 1 : 0) - (isNextSpot(a) ? 1 : 0));
    return list;
    // The individual filter values moved into passesFilters, which carries them
    // in its own dependency list — depending on it here keeps the two in step.
  }, [restaurants, passesFilters, proximityCenter]);

  // The views that hide drinking spots (Table, Map and Guys Night show all).
  // Picking the Drinking bucket is an explicit ask for them, so it wins.
  const drinksHideable = DRINK_HIDING_VIEWS.has(viewMode) && activeBucket !== 'drinking';
  const drinkingIds = useMemo(() => {
    const ids = new Set();
    for (const r of visible) {
      if (isDrinkingSpot({ buckets: bucketsOf(r), categories: spotCategories(r) })) ids.add(dimKey(r));
    }
    return ids;
  }, [visible]);
  // Greyed, not removed: the spot stays where it is, just faded.
  const dimmedSpots = hideDrinks && drinksHideable && drinkingIds.size ? drinkingIds : null;
  const shown = visible;
  // Guys Night lists EVERY steakhouse, not just the filtered ones: spots the
  // filters would hide stay on the tab, greyed, so the full tally is always in
  // view. Retired spots still need "Show retired".
  const guysNightInFilter = useMemo(() => new Set(visible.map(dimKey)), [visible]);
  const guysNightItems = useMemo(() => [
    ...visible,
    ...restaurants.filter(r => !guysNightInFilter.has(dimKey(r)) && (showRetired || r.frequency !== 'retired')),
  ], [visible, restaurants, guysNightInFilter, showRetired]);

  // Per-owner sequence of currently-visible ids, so a card knows whether it can
  // move up/down (i.e. has a visible same-owner neighbor in that direction).
  const ownerSeq = useMemo(() => {
    const m = {};
    for (const r of visible) (m[r._ownerUid] = m[r._ownerUid] || []).push(r.id);
    return m;
  }, [visible]);

  // Persist the full restaurants array for a single owner. Updates local
  // state optimistically (the snapshot listener will reconcile on success
  // or surface an error if Firestore rejects).
  const persistOwner = useCallback(async (ownerUid, nextRestaurants) => {
    if (!ownerUid) return;
    setOwnerData(prev => ({
      ...prev,
      [ownerUid]: { ...(prev[ownerUid] || {}), restaurants: nextRestaurants },
    }));
    try {
      await saveOwnerRestaurants(ownerUid, nextRestaurants);
    } catch (err) {
      console.error('Failed to save restaurants:', err);
      const reason = err?.message || 'unknown error';
      const whose = ownerUid === user?.uid ? 'your list' : `@${ownerData[ownerUid]?.username || 'friend'}'s list`;
      alert(`Save to ${whose} failed — changes are local only.\n\n${reason}\n\nFirestore rules may not allow edits to a friend's shared list yet.`);
    }
  }, [user?.uid, ownerData]);

  // Save the curated master category list (from the ⚙ Categories panel) to my
  // own doc, optimistically so the sidebar/suggestions update immediately. The
  // list is stored as eatingOutCuisines; the pre-merge eatingOutCategories is
  // written empty so it can't feed old entries back in.
  const persistMasterLists = useCallback(async (list) => {
    if (!user?.uid) return;
    const cuisines = mergeCategoryLists(list, []);
    setMasterCuisines(cuisines);
    setMasterCategories([]);
    try {
      await saveOwnerEatingOutLists(user.uid, { cuisines, categories: [] });
    } catch (err) {
      console.error('Failed to save Eating Out master lists:', err);
      alert(`Couldn't save your category list — ${err?.message || 'try again'}`);
    }
  }, [user?.uid]);

  // Save the edited bucket list to my own doc (shared with mobile). Apply
  // locally first (optimistic + so the UI updates even before/without a write),
  // then persist when signed in.
  const persistBuckets = useCallback(async (list) => {
    const eff = effectiveBucketConfig(list);
    applyBucketConfig(eff);
    setBucketConfig(eff);
    // If the active bucket filter was just deleted, clear it so the list isn't
    // stuck filtering on a bucket that no longer exists.
    setActiveBucket(prev => (prev && prev !== 'unsorted' && !eff.some(b => b.key === prev)) ? null : prev);
    if (!user?.uid) return;
    try {
      await saveField(user.uid, 'eatingOutBuckets', eff);
    } catch (err) {
      console.error('Failed to save buckets:', err);
      alert(`Couldn't save your buckets — ${err?.message || 'try again'}`);
    }
  }, [user?.uid]);

  // How many of MY spots sit in each bucket — shown next to each row in the
  // editor. `valid` ties the count to the current config so a delete/rename
  // recomputes (and keeps the dependency honest for the linter).
  const myBucketCounts = useMemo(() => {
    const valid = new Set(bucketConfig.map(b => b.key));
    const counts = new Map();
    for (const r of (ownerData[user?.uid]?.restaurants || [])) {
      for (const k of bucketsOf(r)) if (valid.has(k)) counts.set(k, (counts.get(k) || 0) + 1);
    }
    return counts;
  }, [ownerData, user?.uid, bucketConfig]);

  // Usage counts across MY OWN spots only (the master list is mine to curate;
  // friends' shared lists aren't). Drives the "· N in use" hints in Settings.
  const myCuisineCounts = useMemo(() => {
    const counts = new Map();
    for (const r of (ownerData[user?.uid]?.restaurants || [])) {
      for (const c of spotCategories(r)) counts.set(c, (counts.get(c) || 0) + 1);
    }
    return counts;
  }, [ownerData, user?.uid]);

  // Usage across ALL visible spots (mine + friends'). These drive the counts +
  // the "in use, not listed" rows in the ⚙ popup, so filtering by a friend's
  // category is reachable even if I've never used it myself.
  const allCuisineCounts = useMemo(() => {
    const counts = new Map();
    for (const r of restaurants) for (const c of (r.cuisines || [])) counts.set(c, (counts.get(c) || 0) + 1);
    return counts;
  }, [restaurants]);

  // The list shown/edited in the ⚙ popup. Until I've saved a curated list,
  // fall back to MY OWN tags (seeded) so the menu isn't empty; friends' tags
  // stay out of my personal list but remain reachable via "in use, not listed".
  const seededCuisines = useMemo(
    () => Array.from(myCuisineCounts.keys()).sort((a, b) => a.localeCompare(b)),
    [myCuisineCounts],
  );
  // The pre-merge second master list (eatingOutCategories) is folded in until
  // the next save empties it.
  const effectiveMasterCuisines = useMemo(
    () => mergeCategoryLists(masterCuisines ?? seededCuisines, masterCategories),
    [masterCuisines, seededCuisines, masterCategories],
  );

  // Rank = the item's 1-based position in the currently-visible (filtered) list,
  // which is itself in master order. So numbers auto-renumber when you filter.
  const rankPositionOf = useCallback((id) => {
    const i = visible.findIndex(r => r.id === id);
    return i >= 0 ? i + 1 : null;
  }, [visible]);

  // Move a spot up/down by swapping it with its nearest VISIBLE same-owner
  // neighbour inside that owner's `restaurants` array (the shared master order),
  // then persist the whole array. Both the owner and anyone they've shared with
  // can do this, so it's one collaborative ranking. Optimistic via persistOwner.
  const handleRankMove = useCallback((restaurantId, dir) => {
    const target = visible.find(r => r.id === restaurantId);
    if (!target) return;
    const ownerUid = target._ownerUid;
    // Reorder within the item's own group — Want-to-try, Ranked (Visited) and
    // Hold off are shown as separate sections, so ▲▼ shouldn't swap across them.
    const groupOf = r => (r.status === 'want-to-try' || r.status === 'hold-off' ? r.status : 'ranked');
    const group = groupOf(target);
    const sameOwner = visible.filter(r => r._ownerUid === ownerUid && groupOf(r) === group);
    const vi = sameOwner.findIndex(r => r.id === restaurantId);
    const vj = dir === 'up' ? vi - 1 : vi + 1;
    if (vi < 0 || vj < 0 || vj >= sameOwner.length) return;
    const neighborId = sameOwner[vj].id;
    const arr = [...(ownerData[ownerUid]?.restaurants || [])];
    const ai = arr.findIndex(r => r.id === restaurantId);
    const aj = arr.findIndex(r => r.id === neighborId);
    if (ai < 0 || aj < 0) return;
    [arr[ai], arr[aj]] = [arr[aj], arr[ai]];
    persistOwner(ownerUid, arr);
  }, [visible, ownerData, persistOwner]);

  // Drag-and-drop reorder: move `draggedId` into `targetId`'s slot within the
  // same owner's master array (dropping onto a row places the dragged spot just
  // before it). Same-owner only — dropping across owners is a no-op. Persists
  // optimistically like handleRankMove.
  const handleRankDrop = useCallback((draggedId, targetId) => {
    if (!draggedId || !targetId || draggedId === targetId) return;
    const dragged = visible.find(r => r.id === draggedId);
    const target = visible.find(r => r.id === targetId);
    if (!dragged || !target || dragged._ownerUid !== target._ownerUid) return;
    const ownerUid = dragged._ownerUid;
    const arr = [...(ownerData[ownerUid]?.restaurants || [])];
    const from = arr.findIndex(r => r.id === draggedId);
    if (from < 0) return;
    const [moved] = arr.splice(from, 1);
    const to = arr.findIndex(r => r.id === targetId); // recomputed after removal
    if (to < 0) { return; }
    arr.splice(to, 0, moved);
    persistOwner(ownerUid, arr);
  }, [visible, ownerData, persistOwner]);
  // Which row is being dragged / hovered as a drop target (for visual feedback).
  const [dragId, setDragId] = useState(null);
  const [dragOverId, setDragOverId] = useState(null);

  // Friends' votes on MY restaurants, indexed by restaurantId. Flattens
  // per-category votes into a list of { username, rank, category }.
  const friendVotesByRestaurant = useMemo(() => {
    const map = new Map();
    for (const f of votesFromFriends) {
      const byCat = f.votesByCategory || {};
      for (const [category, arr] of Object.entries(byCat)) {
        const votes = Array.isArray(arr) ? arr : [];
        for (let i = 0; i < votes.length; i++) {
          const rid = votes[i];
          if (!rid) continue;
          if (!map.has(rid)) map.set(rid, []);
          map.get(rid).push({ username: f.username, rank: i + 1, category });
        }
      }
    }
    return map;
  }, [votesFromFriends]);

  // The unfiled backlog, captured when you press File on the banner so the
  // queue can't reshuffle underneath you as answers land.
  const [filingQueue, setFilingQueue] = useState(null);

  // ── "File five of these" on arrival ──
  //
  // Snapshotted rather than read live: answering a spot takes it out of
  // needsCategorizing, and a queue that re-derived itself would renumber and
  // reshuffle the four still on screen as each one was answered.
  //
  // Opens once per visit to the page. The ref is what makes that true — the
  // list arrives from Firestore a beat after mount, so this waits for a loaded
  // non-empty list and then never re-opens itself, however many times the
  // subscription pushes an update afterwards. Skipping closes it until the next
  // time the page is opened, which is what "prompt me every time I go there"
  // has to mean without being a nuisance inside one sitting.
  const [categorizeQueue, setCategorizeQueue] = useState(null);
  const categorizeAskedRef = useRef(false);
  // Live, unlike the queue: it ticks up as each answer lands in `restaurants`.
  const categorizeCompletionStats = useMemo(
    () => categorizeCompletion(restaurants, bucketsOf),
    [restaurants],
  );
  useEffect(() => {
    if (categorizeAskedRef.current || loading || !user?.uid) return;
    const pending = needsCategorizing(restaurants);
    if (pending.length === 0) return;
    categorizeAskedRef.current = true;
    setCategorizeQueue(pending);
  }, [loading, user?.uid, restaurants]);


  // One answer, written immediately. `dietTags` is kept in step with `health`
  // the same way the editor does it, or the legacy array and the new field
  // disagree and healthOf() starts reading the stale one.
  const applyFiling = useCallback((spot, patch) => {
    const ownerUid = spot._ownerUid || user?.uid;
    if (!ownerUid) return;
    const ownerList = ownerData[ownerUid]?.restaurants || [];
    const next = ownerList.map(r => {
      if (r.id !== spot.id) return r;
      const merged = { ...r, ...patch };
      if ('health' in patch) {
        merged.health = patch.health || undefined;
        merged.dietTags = syncDietTags(r.dietTags, patch.health);
      }
      // Categories changed → drop the pre-merge list so nothing comes back.
      if (Array.isArray(patch.cuisines)) merged.categories = [];
      return merged;
    });
    persistOwner(ownerUid, next);
  }, [ownerData, persistOwner, user]);

  // One spot on SOMEONE ELSE'S list, written through the transaction rather
  // than persistOwner. persistOwner pushes the whole array, which is right for
  // my own list but would hand a friend's 400-spot list back from whatever copy
  // this tab loaded — erasing anything they changed since. Local state is
  // updated optimistically either way.
  const writeFriendSpot = useCallback(async (ownerUid, spot, opts) => {
    setOwnerData(prev => {
      const list = prev[ownerUid]?.restaurants || [];
      const next = opts?.remove
        ? list.filter(r => r.id !== spot.id)
        : (list.some(r => r.id === spot.id)
            ? list.map(r => (r.id === spot.id ? spot : r))
            : [spot, ...list]);
      return { ...prev, [ownerUid]: { ...(prev[ownerUid] || {}), restaurants: next } };
    });
    try {
      const myName = ownerData[user?.uid]?.username || user?.displayName || '';
      await saveSpotForOwner(ownerUid, spot, { uid: user?.uid, name: myName }, opts);
    } catch (err) {
      console.error('Failed to save to a shared list:', err);
      alert(`Save to @${ownerData[ownerUid]?.username || 'friend'}'s list failed — the change is local only.\n\n${err?.message || 'unknown error'}`);
    }
  }, [user?.uid, user?.displayName, ownerData]);

  // Guys Night checkbox / "Not for guys night" from the tab. My own spot goes
  // through applyFiling (whole-list write); a friend's through the one-spot
  // transaction, built from the owner's stored copy so view-only fields like
  // `_distance` never get written.
  const patchGuysNight = useCallback((spot, fields) => {
    const ownerUid = spot._ownerUid || user?.uid;
    if (!ownerUid || !fields) return;
    const patch = { ...fields, updatedAt: new Date().toISOString() };
    if (ownerUid === user?.uid) { applyFiling(spot, patch); return; }
    const stored = (ownerData[ownerUid]?.restaurants || []).find(x => x.id === spot.id);
    if (!stored) return;
    const { _ownerUid, _ownerUsername, _isMine, ...clean } = stored;
    writeFriendSpot(ownerUid, { ...clean, ...patch });
  }, [user?.uid, ownerData, applyFiling, writeFriendSpot]);
  const setGuysNight = useCallback((spot, state) => {
    patchGuysNight(spot, guysNightPatch(state));
  }, [patchGuysNight]);
  // Pick the next guys night: marks this one and clears the mark everywhere
  // else in ONE write per owner — applyFiling twice in a row would build the
  // second list from the stale copy and undo the first.
  const pickGuysNightNext = useCallback((spot) => {
    const changes = guysNightNextChanges(restaurants, spot);
    const stamp = new Date().toISOString();
    const byOwner = new Map();
    for (const { spot: s, patch } of changes) {
      const ownerUid = s._ownerUid || user?.uid;
      if (!ownerUid) continue;
      if (!byOwner.has(ownerUid)) byOwner.set(ownerUid, new Map());
      byOwner.get(ownerUid).set(s.id, { ...patch, updatedAt: stamp });
    }
    for (const [ownerUid, patches] of byOwner) {
      const list = ownerData[ownerUid]?.restaurants || [];
      if (ownerUid === user?.uid) {
        persistOwner(ownerUid, list.map(r => (patches.has(r.id) ? { ...r, ...patches.get(r.id) } : r)));
      } else {
        for (const [id, patch] of patches) {
          const stored = list.find(x => x.id === id);
          if (!stored) continue;
          const { _ownerUid, _ownerUsername, _isMine, ...clean } = stored;
          writeFriendSpot(ownerUid, { ...clean, ...patch });
        }
      }
    }
  }, [restaurants, user?.uid, ownerData, persistOwner, writeFriendSpot]);

  function handleSave(restaurant) {
    // Adds default to MY list; edits go to the original owner's list.
    const ownerUid = restaurant._ownerUid || user?.uid;
    if (!ownerUid) return;
    // Strip our annotation fields so they don't get persisted.
    const { _ownerUid, _ownerUsername, _isMine, ...clean } = restaurant;
    if (ownerUid !== user?.uid) {
      writeFriendSpot(ownerUid, clean);
      setEditing(null);
      setAdding(false);
      return;
    }
    const ownerList = ownerData[ownerUid]?.restaurants || [];
    const exists = ownerList.some(r => r.id === restaurant.id);
    let nextList = exists
      ? ownerList.map(r => (r.id === clean.id ? clean : r))
      : [clean, ...ownerList];
    // There is only ever ONE next spot per list, so claiming it releases it
    // from whoever held it. Scoped to this owner's list because that is the one
    // document this write touches — clearing a flag on a friend's list would
    // mean writing their document as a side effect of saving mine.
    if (clean.nextSpot) {
      nextList = nextList.map(r => (
        r.id === clean.id || !r?.nextSpot ? r : { ...r, nextSpot: undefined }
      ));
    }
    persistOwner(ownerUid, nextList);
    setEditing(null);
    setAdding(false);
  }

  function handleDelete(restaurant) {
    const ownerUid = restaurant?._ownerUid;
    if (!ownerUid) return;
    const { _ownerUid, _ownerUsername, _isMine, ...clean } = restaurant;
    if (ownerUid !== user?.uid) {
      writeFriendSpot(ownerUid, clean, { remove: true });
      setEditing(null);
      return;
    }
    const ownerList = ownerData[ownerUid]?.restaurants || [];
    const nextList = ownerList.filter(r => r.id !== restaurant.id);
    persistOwner(ownerUid, nextList);
    setEditing(null);
  }

  // Rename a location across MY list — every restaurant tagged with `oldName`
  // gets it replaced, de-duplicated case-insensitively. If the new name already
  // exists the two effectively merge. Friends' shared lists are never touched
  // (matches the bulk-import scoping).
  function handleRenameLocation(oldName) {
    if (!user?.uid) return;
    const raw = window.prompt(`Rename location "${oldName}" to:`, oldName);
    if (raw == null) return; // cancelled
    const newName = raw.trim();
    if (!newName || newName === oldName) return;

    const myList = ownerData[user.uid]?.restaurants || [];
    const sameLetters = newName.toLowerCase() === oldName.toLowerCase();
    const mergesInto = !sameLetters && myList.some(r =>
      (r.locations || []).some(l => l.toLowerCase() === newName.toLowerCase()),
    );
    if (mergesInto && !window.confirm(
      `"${newName}" already exists — merge "${oldName}" into it? Restaurants tagged with both will keep a single "${newName}".`,
    )) return;

    let changed = 0;
    const next = myList.map(r => {
      const locs = r.locations || [];
      if (!locs.some(l => l.toLowerCase() === oldName.toLowerCase())) return r;
      const seen = new Set();
      const updated = [];
      for (const l of locs) {
        const replaced = l.toLowerCase() === oldName.toLowerCase() ? newName : l;
        const key = replaced.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        updated.push(replaced);
      }
      changed++;
      return { ...r, locations: updated, updatedAt: new Date().toISOString() };
    });
    if (changed === 0) {
      window.alert(`"${oldName}" isn't on your own list, so there's nothing to rename here.`);
      return;
    }
    persistOwner(user.uid, next);
    if (activeLocation && activeLocation.toLowerCase() === oldName.toLowerCase()) {
      setActiveLocation(newName);
    }
  }

  // Apply a patch to every selected restaurant on MY list. `updater(r)` returns
  // a partial object to merge (or null to skip that row). Scoped to my list.
  const bulkUpdate = useCallback((ids, updater) => {
    if (!user?.uid) return;
    const idSet = ids instanceof Set ? ids : new Set(ids);
    const myList = ownerData[user.uid]?.restaurants || [];
    let changed = 0;
    const next = myList.map(r => {
      if (!idSet.has(r.id)) return r;
      const patch = updater(r);
      if (!patch) return r;
      changed++;
      // A category edit clears the pre-merge `categories` list, whichever
      // updater made it, so a removed category can't reappear from it.
      const clear = Array.isArray(patch.cuisines) ? { categories: [] } : null;
      const merged = { ...r, ...patch, ...clear, updatedAt: new Date().toISOString() };
      // Moved into Drinking / Going Out only, or handed a Regular there: no frequency.
      return { ...merged, frequency: allowedFrequency(bucketsOf(merged), merged.frequency) };
    });
    if (changed) persistOwner(user.uid, next);
  }, [ownerData, user?.uid, persistOwner]);

  /**
   * Save the categorize prompt's answers, one spot at a time.
   *
   * Through saveSpotForOwner's transaction rather than persistOwner: pushing
   * this tab's copy of all 400 spots meant the answers only survived until
   * another copy was written back over them — and the phone did exactly that,
   * saving the list it had loaded at launch. The transaction re-reads the live
   * array and swaps just this spot, so nothing else can be carrying it away.
   */
  const applyCategorize = useCallback(async (patches) => {
    const uid = user?.uid;
    if (!uid) return;
    const myList = ownerData[uid]?.restaurants || [];
    const now = new Date().toISOString();
    const spots = Object.entries(patches)
      .map(([id, patch]) => {
        const current = myList.find(r => r.id === id);
        if (!current) return null;
        // Categories changed → the pre-merge list is cleared with them.
        const clear = Array.isArray(patch.cuisines) ? { categories: [] } : null;
        const merged = { ...current, ...patch, ...clear, updatedAt: now };
        return { ...merged, frequency: allowedFrequency(bucketsOf(merged), merged.frequency) };
      })
      .filter(Boolean);
    if (spots.length === 0) return;
    const byId = new Map(spots.map(s => [s.id, s]));
    setOwnerData(prev => ({
      ...prev,
      [uid]: {
        ...(prev[uid] || {}),
        restaurants: (prev[uid]?.restaurants || []).map(r => byId.get(r.id) || r),
      },
    }));
    try {
      for (const spot of spots) await saveSpotForOwner(uid, spot, { uid });
    } catch (err) {
      console.error('Failed to save categorize answers:', err);
      alert(`Couldn't save that spot — ${err?.message || 'try again'}`);
    }
  }, [ownerData, user?.uid]);

  const bulkDelete = useCallback((ids) => {
    if (!user?.uid) return;
    const idSet = ids instanceof Set ? ids : new Set(ids);
    const myList = ownerData[user.uid]?.restaurants || [];
    persistOwner(user.uid, myList.filter(r => !idSet.has(r.id)));
  }, [ownerData, user?.uid, persistOwner]);

  function handleBulkImport(incoming, strategy) {
    // Bulk operations only target MY own list — shared rows are excluded.
    if (!user?.uid) return;
    // The importer already writes one category list; this also folds a stray
    // pre-merge `categories` field on any row into `cuisines`.
    const rows = incoming.map(r => (Array.isArray(r?.categories) ? withMergedCategories(r) : r));
    const myList = ownerData[user.uid]?.restaurants || [];
    let next;
    let summary;
    if (strategy === 'replace-all') {
      const incomingIds = new Set(rows.map(r => r.id).filter(Boolean));
      const incomingNames = new Set(rows.map(r => (r.name || '').toLowerCase().trim()));
      const willDelete = myList.filter(r =>
        !incomingIds.has(r.id) && !incomingNames.has((r.name || '').toLowerCase().trim()),
      );
      if (willDelete.length > 0) {
        const preview = willDelete.slice(0, 20).map(r => `  • ${r.name}`).join('\n');
        const more = willDelete.length > 20 ? `\n  …and ${willDelete.length - 20} more` : '';
        const ok = confirm(
          `Replace ALL restaurants with the ${rows.length} from this CSV?\n\n` +
          `${willDelete.length} existing restaurant${willDelete.length === 1 ? '' : 's'} will be DELETED:\n\n` +
          preview + more +
          `\n\nThis cannot be undone.`,
        );
        if (!ok) return;
      }
      next = [...rows];
      summary = `Replaced your list with ${rows.length} restaurant${rows.length === 1 ? '' : 's'}.`;
    } else if (strategy === 'replace-duplicates') {
      // Match by id when the incoming row carries one (CSV round-trip from
      // the exporter), otherwise fall back to name match.
      const incomingIds = new Set(rows.map(r => r.id).filter(Boolean));
      const incomingNames = new Map(rows.map(r => [(r.name || '').toLowerCase().trim(), r]));
      const filtered = myList.filter(r =>
        !incomingIds.has(r.id) && !incomingNames.has((r.name || '').toLowerCase().trim()),
      );
      next = [...rows, ...filtered];
      summary = `Imported ${rows.length} restaurant${rows.length === 1 ? '' : 's'}.`;
    } else {
      next = [...rows, ...myList];
      summary = `Imported ${rows.length} restaurant${rows.length === 1 ? '' : 's'}.`;
    }
    persistOwner(user.uid, next);
    setBulkOpen(false);
    alert(summary);
  }

  function handleExport() {
    if (visible.length === 0) {
      alert('Nothing to export — adjust your filters first.');
      return;
    }
    downloadRestaurantsCsv(visible);
  }

  async function handleProximity(e) {
    if (e) e.preventDefault();
    const q = proximityQuery.trim();
    if (!q) {
      setProximityCenter(null);
      return;
    }
    setProximityResolving(true);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (res.ok && typeof data.lat === 'number' && typeof data.lng === 'number') {
        setProximityCenter({ lat: data.lat, lng: data.lng });
      } else {
        alert(data.error || 'Could not find that address.');
      }
    } catch (err) {
      alert(`Geocode failed: ${err.message || 'try again'}`);
    } finally {
      setProximityResolving(false);
    }
  }

  const retiredCount = useMemo(
    () => restaurants.filter(r => r.frequency === 'retired').length,
    [restaurants],
  );
  // Spots in no bucket yet — surfaced as an "Unsorted" filter chip so they can
  // be found and bulk-assigned.
  const unsortedCount = useMemo(
    () => restaurants.filter(r => bucketsOf(r).length === 0).length,
    [restaurants],
  );
  // How many spots carry each health tag, so the filter chips can stay hidden
  // until there's something for them to find.
  const healthCounts = useMemo(() => {
    const counts = {};
    for (const r of restaurants) {
      const h = healthOf(r);
      if (h) counts[h] = (counts[h] || 0) + 1;
    }
    return counts;
  }, [restaurants]);
  const geocodedCount = useMemo(
    () => restaurants.filter(hasValidCoords).length,
    [restaurants],
  );
  const ungeocodedWithAddress = useMemo(
    () => restaurants.filter(r =>
      typeof r.address === 'string' && r.address.trim() && !hasValidCoords(r),
    ),
    [restaurants],
  );

  const handleBulkGeocode = useCallback(async () => {
    if (!user?.uid) return;
    // Only geocode my own list — shared rows are owned by friends and would
    // require their permission to mass-edit.
    const myList = ownerData[user.uid]?.restaurants || [];
    const candidates = myList.filter(r =>
      typeof r.address === 'string' && r.address.trim() && !hasValidCoords(r),
    );
    if (candidates.length === 0) {
      alert('Nothing to geocode — all your restaurants with addresses already have coordinates.');
      return;
    }
    const mins = Math.max(1, Math.ceil((candidates.length * 1.2) / 60));
    const ok = confirm(
      `Geocode ${candidates.length} restaurant${candidates.length === 1 ? '' : 's'}?\n\n` +
      `This will take about ${mins} minute${mins === 1 ? '' : 's'} (Nominatim rate-limits us to ~1 request per second). ` +
      `Progress is saved as we go, and you can Stop at any time.`,
    );
    if (!ok) return;

    cancelGeocodeRef.current = false;
    let succeeded = 0;
    let notFound = 0;
    let failed = 0;
    setGeocodingProgress({ current: 0, total: candidates.length, succeeded, notFound, failed });

    let working = [...myList];

    for (let i = 0; i < candidates.length; i++) {
      if (cancelGeocodeRef.current) break;
      const candidate = candidates[i];
      setGeocodingProgress({ current: i + 1, total: candidates.length, succeeded, notFound, failed });
      try {
        const res = await fetch(`/api/geocode?q=${encodeURIComponent(candidate.address)}`);
        const data = await res.json().catch(() => ({}));
        if (res.ok && typeof data.lat === 'number' && typeof data.lng === 'number') {
          const idx = working.findIndex(r => r.id === candidate.id);
          if (idx >= 0) {
            working[idx] = {
              ...working[idx],
              lat: data.lat,
              lng: data.lng,
              updatedAt: new Date().toISOString(),
            };
            await persistOwner(user.uid, working);
          }
          succeeded++;
        } else if (res.status === 404) {
          notFound++;
        } else {
          failed++;
        }
      } catch {
        failed++;
      }
      setGeocodingProgress({ current: i + 1, total: candidates.length, succeeded, notFound, failed });
      if (i < candidates.length - 1 && !cancelGeocodeRef.current) {
        await new Promise(resolve => setTimeout(resolve, 1200));
      }
    }

    const wasCancelled = cancelGeocodeRef.current;
    setGeocodingProgress(null);
    cancelGeocodeRef.current = false;
    alert(
      `${wasCancelled ? 'Geocoding stopped' : 'Geocoding done'}.\n\n` +
      `✓ ${succeeded} geocoded\n` +
      `? ${notFound} not found (Nominatim couldn't match the address)\n` +
      `✗ ${failed} failed (network / other error)`,
    );
  }, [user?.uid, ownerData, persistOwner]);

  return (
    <RatingRevealContext.Provider value={ratingReveal}>
    <DimmedSpotsContext.Provider value={dimmedSpots}>
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>Eating Out</h1>
        {/* How much of the list you've actually been to. Follows every filter
            except Want-to-try / Visited — see passesFilters — so filtering to a
            category or a neighbourhood re-asks the question of that slice. */}
        {triedStats.pct != null && [
          {
            key: 'me',
            label: 'you',
            count: triedStats.tried,
            pct: triedStats.pct,
            how: 'places tried',
            rule: 'A place counts as tried once it is marked Visited or carries a visit date.',
          },
          {
            key: 'joanne',
            label: 'Joanne',
            count: triedStats.joanne,
            pct: triedStats.joannePct,
            how: 'places taken Joanne',
            rule: 'Counts places ticked “Taken Joanne here”.',
          },
        ].map(s => (
          <span
            key={s.key}
            className={styles.triedStat}
            title={`${s.count} of ${triedStats.total} ${s.how}${
              triedStats.total < restaurants.length ? ' (matching the current filters)' : ''
            }. ${s.rule}`}
          >
            <span className={styles.triedStatPct}>{s.pct}%</span>
            <span className={styles.triedStatLabel}>
              {s.label} · {s.count}/{triedStats.total}
            </span>
            <span className={styles.triedStatBar} aria-hidden="true">
              <span className={styles.triedStatFill} style={{ width: `${s.pct}%` }} />
            </span>
          </span>
        ))}
        <button
          type="button"
          className={styles.secondaryBtn}
          onClick={handleExport}
          title={`Download ${visible.length} restaurant${visible.length === 1 ? '' : 's'} as CSV`}
          disabled={visible.length === 0}
        >
          Export ({visible.length})
        </button>
        <button
          type="button"
          className={styles.secondaryBtn}
          onClick={handleBulkGeocode}
          disabled={ungeocodedWithAddress.length === 0 || !!geocodingProgress}
          title={
            ungeocodedWithAddress.length === 0
              ? 'All restaurants with addresses already have coordinates'
              : `Geocode ${ungeocodedWithAddress.length} restaurant${ungeocodedWithAddress.length === 1 ? '' : 's'} missing coordinates`
          }
        >
          Geocode ({ungeocodedWithAddress.length})
        </button>
        <button type="button" className={styles.secondaryBtn} onClick={() => setBulkOpen(true)}>
          Bulk import
        </button>
        <button
          type="button"
          className={styles.secondaryBtn}
          onClick={() => setFriendsOpen(true)}
          title="Add a friend and share your Eating Out list both ways"
        >
          👥 Friends
        </button>
        <button
          type="button"
          className={styles.secondaryBtn}
          onClick={() => setSettingsOpen(true)}
          title="Filter by and manage categories"
        >
          ⚙ Categories
        </button>
        <button type="button" className={styles.primaryBtn} onClick={() => setAdding(true)}>
          + Add restaurant
        </button>
      </div>

      {/* Phones: the filter panel folds away behind this, and opens right
          under it rather than above a toolbar you'd have to scroll back to. */}
      <button
        type="button"
        className={styles.filtersToggle}
        aria-expanded={filtersOpen}
        aria-controls="eating-out-filters"
        onClick={() => setFiltersOpen(v => !v)}
      >
        {filtersOpen ? 'Hide filters' : 'Filters'}{activeFilterCount > 0 ? ` · ${activeFilterCount}` : ''}
      </button>
      <div className={styles.layout}>
        <aside
          id="eating-out-filters"
          className={`${styles.filterPanel} ${filtersOpen ? styles.filterPanelOpen : ''}`}
          aria-label="Filters"
        >
          <div className={styles.filterPanelHead}>
            <h2 className={styles.filterPanelTitle}>Filters</h2>
            {activeFilterCount > 0 && (
              <button type="button" className={styles.linkBtn} onClick={resetFilters}>
                Reset
              </button>
            )}
          </div>

          <input
            type="search"
            className={styles.filterPanelInput}
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search restaurants, categories, dishes…"
            aria-label="Search restaurants"
          />
          <form className={styles.filterPanelNear} onSubmit={handleProximity}>
            <input
              type="text"
              className={styles.filterPanelInput}
              value={proximityQuery}
              onChange={e => setProximityQuery(e.target.value)}
              placeholder="Near a place or address…"
              aria-label="Sort by distance from a place or address"
            />
            <button type="submit" className={styles.secondaryBtn} disabled={proximityResolving}>
              {proximityResolving ? '…' : 'Go'}
            </button>
          </form>
          {proximityCenter && (
            <div className={styles.filterPanelNote}>
              Sorted by distance.{' '}
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => { setProximityCenter(null); setProximityQuery(''); }}
              >
                Clear
              </button>
            </div>
          )}
          {proximityCenter && geocodedCount === 0 && (
            <span className={styles.warn}>
              None of your restaurants have addresses yet — bulk import didn't include addresses, and Lookup wasn't run.
            </span>
          )}

          <fieldset className={styles.facet}>
            <legend className={styles.facetTitle}>Status</legend>
            {FILTERS.map(f => (
              <label key={f.key} className={`${styles.facetRow} ${filter === f.key ? styles.facetRowActive : ''}`}>
                <input
                  type="radio"
                  name="eating-out-status"
                  className={styles.facetRadio}
                  checked={filter === f.key}
                  onChange={() => setFilter(f.key)}
                />
                <span className={styles.facetName}>{f.label}</span>
                <span className={styles.facetCount}>
                  {f.key === 'all' ? facetCounts.status.all : (facetCounts.status[f.key] || 0)}
                </span>
              </label>
            ))}
          </fieldset>

          {/* One bucket and one neighborhood at a time, as before — Try Next's
              tabs and the ranking pop-out both read a single active bucket.
              Clicking the active row again clears it. */}
          <div className={styles.facet} role="group" aria-labelledby="facet-bucket">
            <div id="facet-bucket" className={styles.facetTitle}>Bucket</div>
            {BUCKETS.map(b => {
              const on = activeBucket === b.key;
              return (
                <button
                  key={`b-${b.key}`}
                  type="button"
                  aria-pressed={on}
                  className={`${styles.facetRow} ${on ? styles.facetRowActive : ''}`}
                  // A bucket only filters. It used to pop that bucket's
                  // ranking over the list as well, which got in the way of
                  // the thing the click was for — the Rankings tab is where
                  // the ranking lives, already narrowed to this bucket.
                  onClick={() => setActiveBucket(on ? null : b.key)}
                >
                  <span className={styles.facetName}>{b.icon} {b.label}</span>
                  <span className={styles.facetCount}>{facetCounts.buckets[b.key] || 0}</span>
                </button>
              );
            })}
            {(unsortedCount > 0 || activeBucket === 'unsorted') && (
              <button
                type="button"
                aria-pressed={activeBucket === 'unsorted'}
                className={`${styles.facetRow} ${activeBucket === 'unsorted' ? styles.facetRowActive : ''}`}
                onClick={() => setActiveBucket(activeBucket === 'unsorted' ? null : 'unsorted')}
                title="Spots not yet in a bucket — assign them below"
              >
                <span className={styles.facetName}>Unsorted</span>
                <span className={styles.facetCount}>{facetCounts.buckets.unsorted}</span>
              </button>
            )}
            <button
              type="button"
              className={`${styles.linkBtn} ${styles.facetMore}`}
              onClick={() => setBucketsOpen(true)}
              title="Add, rename, reorder or remove buckets"
            >
              Edit buckets
            </button>
          </div>

          {neighborhoods.length > 0 && (
            <div className={styles.facet} role="group" aria-labelledby="facet-neighborhood">
              <div id="facet-neighborhood" className={styles.facetTitle}>Neighborhood</div>
              {(showAllNeighborhoods ? neighborhoods : neighborhoods.slice(0, NEIGHBORHOODS_SHOWN)).map(l => {
                const on = !!activeLocation && activeLocation.toLowerCase() === l.name.toLowerCase();
                return (
                  <button
                    key={`loc-${l.name}`}
                    type="button"
                    aria-pressed={on}
                    className={`${styles.facetRow} ${on ? styles.facetRowActive : ''}`}
                    onClick={() => {
                      // Turning a neighborhood ON filters to it (and, in the list
                      // view, pops its ranking); the active one again clears it.
                      setActiveLocation(on ? null : l.name);
                      popRanking(on ? null : l.name);
                    }}
                  >
                    <span className={styles.facetName}>{l.name}</span>
                    <span className={styles.facetCount}>{l.count}</span>
                  </button>
                );
              })}
              {neighborhoods.length > NEIGHBORHOODS_SHOWN && (
                <button
                  type="button"
                  className={`${styles.linkBtn} ${styles.facetMore}`}
                  onClick={() => setShowAllNeighborhoods(v => !v)}
                >
                  {showAllNeighborhoods ? 'Show fewer' : `Show all ${neighborhoods.length}`}
                </button>
              )}
            </div>
          )}

          {(HEALTH_OPTIONS.some(h => healthCounts[h.key] > 0) || retiredCount > 0) && (
            <div className={styles.facet} role="group" aria-labelledby="facet-more">
              <div id="facet-more" className={styles.facetTitle}>More</div>
              {/* Only offered once something is actually tagged — until then the
                  filter can only ever return nothing. */}
              {HEALTH_OPTIONS.map(h => {
                if (!(healthCounts[h.key] > 0) && activeHealth !== h.key) return null;
                const on = activeHealth === h.key;
                return (
                  <button
                    key={`h-${h.key}`}
                    type="button"
                    aria-pressed={on}
                    className={`${styles.facetRow} ${on ? styles.facetRowActive : ''}`}
                    onClick={() => setActiveHealth(on ? null : h.key)}
                  >
                    <span className={styles.facetName}>{h.icon} {h.label}</span>
                    <span className={styles.facetCount}>{facetCounts.health[h.key] || 0}</span>
                  </button>
                );
              })}
              {retiredCount > 0 && (
                <button
                  type="button"
                  aria-pressed={showRetired}
                  className={`${styles.facetRow} ${showRetired ? styles.facetRowActive : ''}`}
                  onClick={() => setShowRetired(v => !v)}
                >
                  <span className={styles.facetName}>Show retired</span>
                  <span className={styles.facetCount}>{retiredCount}</span>
                </button>
              )}
            </div>
          )}
          <button type="button" className={styles.filterPanelDone} onClick={() => setFiltersOpen(false)}>
            Show {visible.length} spot{visible.length === 1 ? '' : 's'}
          </button>
        </aside>

        {/* The Categories menu moved into the ⚙ popup (header). The
            active filter is surfaced as a removable chip in the toolbar below. */}
        <main className={styles.main}>
          {geocodingProgress && (
            <div className={styles.geocodingBanner}>
              <span>
                Geocoding {geocodingProgress.current} of {geocodingProgress.total}…
                {' '}✓ {geocodingProgress.succeeded}
                {geocodingProgress.notFound > 0 && ` · ? ${geocodingProgress.notFound}`}
                {geocodingProgress.failed > 0 && ` · ✗ ${geocodingProgress.failed}`}
              </span>
              <button
                type="button"
                className={styles.geocodingBannerStop}
                onClick={() => { cancelGeocodeRef.current = true; }}
              >
                Stop
              </button>
            </div>
          )}
          <div className={styles.toolbar}>
            <span className={styles.resultCount}>
              {shown.length} spot{shown.length === 1 ? '' : 's'}
            </span>
            <div className={styles.filterRow}>
              <button
                type="button"
                className={`${styles.filterBtn} ${viewMode === 'list' ? styles.filterBtnActive : ''}`}
                onClick={() => setViewMode('list')}
              >
                List
              </button>
              <button
                type="button"
                className={`${styles.filterBtn} ${viewMode === 'table' ? styles.filterBtnActive : ''}`}
                onClick={() => setViewMode('table')}
              >
                Table
              </button>
              <button
                type="button"
                className={`${styles.filterBtn} ${viewMode === 'recent' ? styles.filterBtnActive : ''}`}
                onClick={() => setViewMode('recent')}
                title="Places you've been, most recent first"
              >
                Recent
              </button>
              <button
                type="button"
                className={`${styles.filterBtn} ${viewMode === 'map' ? styles.filterBtnActive : ''}`}
                onClick={() => setViewMode('map')}
              >
                Map
              </button>
              <button
                type="button"
                className={`${styles.filterBtn} ${viewMode === 'rankings' ? styles.filterBtnActive : ''}`}
                onClick={() => setViewMode('rankings')}
              >
                Rankings
              </button>
              {/* Sits next to Rankings because they are the same question from
                  two ends: where you have eaten well, and where you have not
                  eaten yet. */}
              <button
                type="button"
                className={`${styles.filterBtn} ${viewMode === 'try-next' ? styles.filterBtnActive : ''}`}
                onClick={() => setViewMode('try-next')}
              >
                Try Next
              </button>
              <button
                type="button"
                className={`${styles.filterBtn} ${viewMode === 'joanne' ? styles.filterBtnActive : ''}`}
                onClick={() => setViewMode('joanne')}
                title="Every place you haven't taken Joanne, by category"
              >
                Joanne
              </button>
              <button
                type="button"
                className={`${styles.filterBtn} ${viewMode === 'guys-night' ? styles.filterBtnActive : ''}`}
                onClick={() => setViewMode('guys-night')}
                title="Steakhouses: which ones you've done for guys night out"
              >
                🥩 Guys Night
              </button>
              <button
                type="button"
                className={`${styles.filterBtn} ${viewMode === 'healthy' ? styles.filterBtnActive : ''}`}
                onClick={() => setViewMode('healthy')}
                title="Places tagged Healthy, longest since you ate there first"
              >
                🥗 Healthy
              </button>
            </div>
            {drinksHideable && drinkingIds.size > 0 && (
              <div className={styles.filterRow} style={{ marginLeft: 8 }}>
                <button
                  type="button"
                  className={`${styles.filterBtn} ${hideDrinks ? styles.filterBtnActive : ''}`}
                  onClick={() => setHideDrinks(!hideDrinks)}
                  title="Bars, breweries and clubs — spots with no food category"
                  data-testid="hide-drinks"
                >
                  🍸 {hideDrinks ? `Drinks greyed (${drinkingIds.size})` : 'Grey out drinks'}
                </button>
              </div>
            )}
            {viewMode === 'list' && (
              <div className={styles.filterRow} style={{ marginLeft: 8 }}>
                <button
                  type="button"
                  className={`${styles.filterBtn} ${listDensity === 'compact' ? styles.filterBtnActive : ''}`}
                  onClick={() => setDensity('compact')}
                >
                  ☰ Compact
                </button>
                <button
                  type="button"
                  className={`${styles.filterBtn} ${listDensity === 'detailed' ? styles.filterBtnActive : ''}`}
                  onClick={() => setDensity('detailed')}
                >
                  ▦ Detailed
                </button>
              </div>
            )}
            {viewMode === 'list' && (
              <div className={styles.filterRow} style={{ marginLeft: 8 }}>
                <button
                  type="button"
                  className={`${styles.filterBtn} ${listGrouping === 'all' ? styles.filterBtnActive : ''}`}
                  onClick={() => setListGrouping('all')}
                >
                  All spots
                </button>
                <button
                  type="button"
                  className={`${styles.filterBtn} ${listGrouping === 'category' ? styles.filterBtnActive : ''}`}
                  onClick={() => setListGrouping('category')}
                >
                  By category
                </button>
              </div>
            )}
          </div>

          {activeCuisine && (
            <div className={styles.activeFilters}>
              <span className={styles.activeFiltersLabel}>Filtered:</span>
              <button
                type="button"
                className={styles.activeFilterChip}
                onClick={() => setActiveCuisine(null)}
                title="Clear category filter"
              >
                {activeCuisine} <span className={styles.activeFilterX}>✕</span>
              </button>
              <button
                type="button"
                className={styles.activeFiltersManage}
                onClick={() => setSettingsOpen(true)}
              >
                ⚙ Change
              </button>
            </div>
          )}

          {loading ? (
            <div className={styles.empty}>Loading…</div>
          ) : viewMode === 'map' ? (
            <RestaurantMapView items={visible} allItems={restaurants} onSelect={openSpot} />
          ) : viewMode === 'try-next' ? (
            <TryNextView
              items={shown}
              allItems={restaurants}
              onSelect={openSpot}
              buckets={BUCKETS}
              activeBucket={activeBucket}
              onBucketChange={setActiveBucket}
              bucketCounts={tryNextBucketCounts}
            />
          ) : viewMode === 'joanne' ? (
            <JoanneByCategoryView items={shown} allItems={restaurants} onSelect={openSpot} />
          ) : viewMode === 'guys-night' ? (
            <GuysNightView items={guysNightItems} inFilter={guysNightInFilter} onSelect={openSpot} onSetState={setGuysNight} onPatch={patchGuysNight} onPickNext={pickGuysNightNext} />
          ) : viewMode === 'recent' ? (
            <RecentPlacesView items={shown} statsFor={myVisitStats} isMine={isMySpot} ratingsBySpot={ratingsBySpot} userUid={user?.uid} onSelect={openSpot} />
          ) : viewMode === 'healthy' ? (
            <HealthyPlacesView items={shown} onSelect={openSpot} />
          ) : viewMode === 'rankings' ? (
            <RestaurantRankings
              items={shown}
              ratingsBySpot={ratingsBySpot}
              metric={rankMetric}
              onMetricChange={setRankMetric}
              grouped={rankGrouped}
              onGroupedChange={setRankGrouped}
              onSelect={openSpot}
            />
          ) : viewMode === 'table' ? (
            <RestaurantTable
              items={visible}
              allItems={restaurants}
              onRowClick={openSpot}
              myRestaurantIds={myRestaurantIds}
              bulkUpdate={bulkUpdate}
              bulkDelete={bulkDelete}
              cuisineSuggestions={cuisineSuggestions}
              locationSuggestions={locationSuggestions}
              rankCtx={!proximityCenter ? {
                active: true,
                label: 'your list',
                positionOf: rankPositionOf,
                onMove: handleRankMove,
              } : null}
            />
          ) : shown.length === 0 ? (
            <div className={styles.empty}>
              {restaurants.length === 0 ? (
                <>
                  <p className={styles.emptyTitle}>No restaurants yet</p>
                  <p className={styles.emptyText}>
                    Save Instagram videos and websites for places you want to eat at,
                    or paste your spreadsheet via Bulk import. The mobile app syncs both ways.
                  </p>
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                    <button type="button" className={styles.secondaryBtn} onClick={() => setBulkOpen(true)}>
                      Bulk import
                    </button>
                    <button type="button" className={styles.primaryBtn} onClick={() => setAdding(true)}>
                      + Add your first
                    </button>
                  </div>
                </>
              ) : (
                <p className={styles.emptyText}>Nothing matches. Try clearing filters or the search box.</p>
              )}
            </div>
          ) : (
            (() => {
              const showRank = !proximityCenter;
              const gridClass = listDensity === 'compact' ? styles.gridCompact : styles.grid;
              // Places you've been but never filed. Named, not just counted:
              // the whole job is small enough to finish in one sitting, and a
              // bare number tells you there's work without telling you where.
              const unfiled = visible.filter(r => missingCategories(r).length > 0);
              const labelStyle = { fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', opacity: 0.55, margin: '10px 2px 2px' };
              // rank == null → not numbered and not reorderable (Want-to-try, or
              // proximity mode). seq is the item's own group's per-owner sequence.
              const renderCard = (r, rank, seq) => {
                const oi = seq.indexOf(r.id);
                const canReorder = rank != null;
                return (
                  <RestaurantCard
                    key={`${r._ownerUid}:${r.id}`}
                    r={r}
                    ratingAgg={aggregateSpotRatings(ratingsBySpot[`${r._ownerUid}__${r.id}`] || [])}
                    // Same test SpotRatings uses to build its friend columns —
                    // somebody OTHER than me with an actual score. Without it a
                    // spot only I had rated would cover up my own number.
                    ratingHasOthers={(ratingsBySpot[`${r._ownerUid}__${r.id}`] || [])
                      .some(d => d.authorUid !== user?.uid && overallOfScores(d.scores) != null)}
                    compact={listDensity === 'compact'}
                    distanceMiles={r._distance}
                    rank={rank}
                    canMoveUp={canReorder && oi > 0}
                    canMoveDown={canReorder && oi >= 0 && oi < seq.length - 1}
                    onMoveUp={canReorder ? () => handleRankMove(r.id, 'up') : null}
                    onMoveDown={canReorder ? () => handleRankMove(r.id, 'down') : null}
                    drag={canReorder ? {
                      draggable: true,
                      dragging: dragId === r.id,
                      over: dragOverId === r.id && dragId && dragId !== r.id,
                      onDragStart: (e) => { setDragId(r.id); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', r.id); } catch { /* some browsers */ } },
                      onDragOver: (e) => { if (dragId && dragId !== r.id) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dragOverId !== r.id) setDragOverId(r.id); } },
                      onDrop: (e) => { e.preventDefault(); if (dragId) handleRankDrop(dragId, r.id); setDragId(null); setDragOverId(null); },
                      onDragEnd: () => { setDragId(null); setDragOverId(null); },
                    } : null}
                    onClick={() => openSpot(r)}
                    visitStats={myVisitStats(r)}
                  />
                );
              };
              if (listGrouping === 'category') {
                // The ★ Next spot leads the page on its own, then one section per
                // category. Inside a section: Want to try, then Visited in your
                // ranked order, then Hold off — the same order as All spots.
                // Unnumbered: a rank only means something in the one full list.
                const statusOrder = r => (r.status === 'want-to-try' ? 0 : r.status === 'hold-off' ? 2 : 1);
                // Proximity mode keeps nearest-first instead.
                const ordered = !showRank ? shown : shown
                  .map((r, i) => ({ r, i }))
                  .sort((a, b) => statusOrder(a.r) - statusOrder(b.r) || a.i - b.i)
                  .map(x => x.r);
                const next = ordered.filter(isNextSpot);
                const { groups, uncategorized } = groupSpotsByCategory(ordered, realCuisines, cuisineDisplayName);
                const sections = uncategorized.length > 0
                  ? [...groups, { key: '__none', label: 'No category', spots: uncategorized }]
                  : groups;
                return (
                  <>
                    {unfiledNotice(unfiled, setFilingQueue)}
                    {next.length > 0 && (
                      <>
                        <div style={labelStyle}>★ Next spot</div>
                        <div className={gridClass}>{next.map(r => renderCard(r, null, []))}</div>
                      </>
                    )}
                    {/* Laid out like Rankings → By category: one box per
                        category, three across, a slim row per spot — the
                        heading already names the category, so the rows don't. */}
                    <div className={styles.listCategoryGroups}>
                      {sections.map(g => (
                        <section key={g.key} className={styles.rankingGroup}>
                          <h3 className={styles.rankingGroupHead}>
                            <span className={styles.rankingGroupName}>{g.label}</span>
                            <span className={styles.rankingGroupCount}>{g.spots.length}</span>
                          </h3>
                          <ol className={styles.rankingList}>
                            {g.spots.map(r => (
                              <CategoryListRow
                                key={`${r._ownerUid}:${r.id}`}
                                r={r}
                                onSelect={openSpot}
                                days={lastVisitDays(r, { stats: myVisitStats(r), isMine: isMySpot(r) })}
                                ratingDocs={ratingsBySpot[`${r._ownerUid}__${r.id}`]}
                                userUid={user?.uid}
                              />
                            ))}
                          </ol>
                        </section>
                      ))}
                    </div>
                  </>
                );
              }
              if (!showRank) {
                return (
                  <>
                    {unfiledNotice(unfiled, setFilingQueue)}
                    <div className={gridClass}>{shown.map(r => renderCard(r, null, []))}</div>
                  </>
                );
              }
              // Want-to-try floats above, unnumbered; the numbered ranking below
              // is just the spots I've ranked (Visited).
              const wantGroup = shown.filter(r => r.status === 'want-to-try');
              const rankedGroup = shown.filter(r => r.status !== 'want-to-try' && r.status !== 'hold-off');
              const holdGroup = shown.filter(r => r.status === 'hold-off');
              const rankedSeqByOwner = {};
              for (const r of rankedGroup) (rankedSeqByOwner[r._ownerUid] = rankedSeqByOwner[r._ownerUid] || []).push(r.id);
              return (
                <>
                  {unfiledNotice(unfiled, setFilingQueue)}
                  {wantGroup.length > 0 && (
                    <>
                      <div style={labelStyle}>Want to try ({wantGroup.length})</div>
                      <div className={gridClass}>{wantGroup.map(r => renderCard(r, null, []))}</div>
                    </>
                  )}
                  {rankedGroup.length > 0 && (
                    <>
                      {wantGroup.length > 0 && <div style={labelStyle}>Ranked</div>}
                      <div className={gridClass}>{rankedGroup.map((r, i) => renderCard(r, i + 1, rankedSeqByOwner[r._ownerUid] || []))}</div>
                    </>
                  )}
                  {holdGroup.length > 0 && (
                    <>
                      <div style={labelStyle}>Hold off ({holdGroup.length})</div>
                      <div className={gridClass}>{holdGroup.map(r => renderCard(r, null, []))}</div>
                    </>
                  )}
                </>
              );
            })()
          )}
        </main>
      </div>

      {adding && (
        <EditModal
          initial={{ status: 'want-to-try', cuisines: [], locations: [], rating: null }}
          existingSpots={restaurants}
          onOpenExisting={(r) => { setAdding(false); openSpot(r); }}
          cuisineSuggestions={cuisineSuggestions}
          suggestCategories={suggestCategories}
          locationSuggestions={locationSuggestions}
          onSave={handleSave}
          onClose={() => setAdding(false)}
        />
      )}
      {filingQueue && filingQueue.length > 0 && (
        <FileSpotsModal
          queue={filingQueue}
          onApply={applyFiling}
          onClose={() => setFilingQueue(null)}
        />
      )}
      {/* Behind the filing modal in source order on purpose: if both somehow
          had a queue, the one the user explicitly asked for wins the screen. */}
      {categorizeQueue && !filingQueue && (
        <CategorizePrompt
          queue={categorizeQueue}
          cuisineSuggestions={cuisineSuggestions}
          suggestCategories={suggestCategories}
          onSave={applyCategorize}
          onRemove={(spot) => handleDelete({ ...spot, _ownerUid: spot._ownerUid || user?.uid })}
          onClose={() => setCategorizeQueue(null)}
          completion={categorizeCompletionStats}
        />
      )}

      {editing && (
        <EditModal
          initial={editing}
          cuisineSuggestions={cuisineSuggestions}
          suggestCategories={suggestCategories}
          locationSuggestions={locationSuggestions}
          onSave={handleSave}
          onClose={() => setEditing(null)}
          onDelete={() => handleDelete(editing)}
          user={user}
          visitStats={myVisitStats(editing)}
        />
      )}
      {viewing && (
        <SpotDetailModal
          spot={viewing}
          user={user}
          visitStats={myVisitStats(viewing)}
          onClose={() => setViewing(null)}
          onEdit={() => { setEditing(viewing); setViewing(null); }}
        />
      )}
      {rankingPopout && (
        <RankingPopout
          label={rankingPopout}
          items={visible}
          ratingsBySpot={ratingsBySpot}
          metric={rankMetric}
          onMetricChange={setRankMetric}
          grouped={rankGrouped}
          onGroupedChange={setRankGrouped}
          onSelect={(r) => { setRankingPopout(null); openSpot(r); }}
          onClose={() => setRankingPopout(null)}
        />
      )}
      {bulkOpen && (
        <BulkImportModal
          existing={ownerData[user?.uid]?.restaurants || []}
          onClose={() => setBulkOpen(false)}
          onImport={handleBulkImport}
        />
      )}
      {bucketsOpen && (
        <BucketSettingsModal
          buckets={bucketConfig}
          counts={myBucketCounts}
          onSave={persistBuckets}
          onClose={() => setBucketsOpen(false)}
        />
      )}
      {settingsOpen && (
        <MasterListSettingsModal
          cuisines={effectiveMasterCuisines}
          cuisineCounts={allCuisineCounts}
          activeCuisine={activeCuisine}
          // Filtering closes the popup so the results are visible immediately.
          onFilterCuisine={(name) => { setActiveCuisine(name); setSettingsOpen(false); }}
          // Managing auto-saves. The list edited is the effective (seeded +
          // merged) one, so a first edit keeps everything already shown.
          onSetCuisines={(next) => persistMasterLists(next)}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {friendsOpen && (
        <EatingOutFriendsPanel
          user={user}
          onClose={() => setFriendsOpen(false)}
          onFriendsChanged={onFriendsChanged}
        />
      )}
    </div>
    </DimmedSpotsContext.Provider>
    </RatingRevealContext.Provider>
  );
}
