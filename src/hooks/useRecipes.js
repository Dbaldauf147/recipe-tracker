import { useState, useEffect, useRef, useMemo } from 'react';
import { auth } from '../firebase';
import { saveField, backupRecipes, loadFriendRecipes } from '../utils/firestoreSync';
import { classifyMealType } from '../utils/classifyMealType';
import { splitSourcePhoto, applySourcePhoto } from '../utils/sourcePhoto';

// Merge a stub link recipe with its resolved owner data. Local id and link
// metadata always win so Joanne's app keeps using her own pointer.
function mergeLinkRecipe(stub, resolved) {
  if (!resolved) {
    return { ...stub, _linkUnavailable: true, title: stub.title || '(unavailable)' };
  }
  return {
    ...resolved,
    id: stub.id,
    source: 'shared-link',
    sharedFromUid: stub.sharedFromUid,
    sharedFromRecipeId: stub.sharedFromRecipeId,
    sharedFrom: stub.sharedFrom,
    createdAt: stub.createdAt,
  };
}

const STORAGE_KEY = 'recipe-tracker-recipes';

function emitRecipeChange(action, detail) {
  try {
    window.dispatchEvent(new CustomEvent('recipe-changed', { detail: { action, detail } }));
  } catch { /* noop */ }
}

function loadRecipes() {
  try {
    const data = localStorage.getItem(STORAGE_KEY);
    const recipes = data ? JSON.parse(data) : [];

    // One-time migration: mark recipes with "special" in description as rare
    const MIGRATION_KEY = 'recipe-tracker-migrated-special-rare';
    if (recipes.length > 0 && !localStorage.getItem(MIGRATION_KEY)) {
      let changed = false;
      for (const r of recipes) {
        if (r.description && r.description.toLowerCase().includes('special') && r.frequency !== 'rare') {
          r.frequency = 'rare';
          changed = true;
        }
      }
      if (changed) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(recipes));
      }
      localStorage.setItem(MIGRATION_KEY, '1');
    }

    // One-time migration: mark recipes with "regular" in description as common
    const MIGRATION_KEY_2 = 'recipe-tracker-migrated-regular-common';
    if (recipes.length > 0 && !localStorage.getItem(MIGRATION_KEY_2)) {
      let changed = false;
      for (const r of recipes) {
        if (r.description && r.description.toLowerCase().includes('regular') && r.frequency !== 'common') {
          r.frequency = 'common';
          changed = true;
        }
      }
      if (changed) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(recipes));
      }
      localStorage.setItem(MIGRATION_KEY_2, '1');
    }

    // One-time migration: tag recipes containing meat as mealType "meat"
    const MIGRATION_KEY_3 = 'recipe-tracker-migrated-meat-type-v2';
    if (recipes.length > 0 && !localStorage.getItem(MIGRATION_KEY_3)) {
      const MEAT_WORDS = [
        'chicken', 'beef', 'pork', 'lamb', 'turkey', 'steak', 'bacon',
        'sausage', 'ham', 'salami', 'pepperoni', 'prosciutto', 'pancetta',
        'ground beef', 'ground turkey', 'ground pork', 'ground chicken',
        'meatball', 'brisket', 'ribs', 'roast', 'veal', 'duck',
        'chorizo', 'hot dog', 'bratwurst', 'kielbasa',
      ];
      const meatPattern = new RegExp('\\b(' + MEAT_WORDS.join('|') + ')\\b', 'i');
      let changed = false;
      for (const r of recipes) {
        if (r.mealType) continue; // don't overwrite existing
        const ingredientText = (r.ingredients || []).map(ing => {
          if (typeof ing === 'string') return ing;
          return [ing.ingredient, ing.quantity, ing.measurement].filter(Boolean).join(' ');
        }).join(' ');
        const allText = [r.title || '', ingredientText].join(' ');
        if (meatPattern.test(allText)) {
          r.mealType = 'meat';
          changed = true;
        }
      }
      if (changed) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(recipes));
      }
      localStorage.setItem(MIGRATION_KEY_3, '1');
    }

    // One-time migration: auto-classify mealType for all recipes without one
    const MIGRATION_KEY_4 = 'recipe-tracker-migrated-auto-classify-mealtype';
    if (recipes.length > 0 && !localStorage.getItem(MIGRATION_KEY_4)) {
      let changed = false;
      for (const r of recipes) {
        if (r.mealType) continue;
        const classified = classifyMealType(r.ingredients || []);
        if (classified) {
          r.mealType = classified;
          changed = true;
        }
      }
      if (changed) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(recipes));
      }
      localStorage.setItem(MIGRATION_KEY_4, '1');
    }

    return recipes;
  } catch {
    return [];
  }
}

function save(recipes) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(recipes));
  } catch {
    // storage full or unavailable
  }
  const user = auth.currentUser;
  if (!user) {
    window.__recipeSyncStatus = 'error';
    window.__recipeSyncError = 'Not signed in — changes saved locally only';
    window.dispatchEvent(new Event('recipe-sync-status'));
    return;
  }
  window.__recipesLocalEdit = true;
  window.__recipeSyncStatus = 'syncing';
  window.dispatchEvent(new Event('recipe-sync-status'));
  syncToFirestore(user.uid, recipes);
}

// ── Deleted-recipe graveyard ────────────────────────────────────────────
// Soft-delete log so a deleted recipe can be viewed / restored later.
// Stored in localStorage under the `recipe-tracker-` prefix (so it's swept
// into full backups for free) and mirrored to the Firestore user doc field
// `deletedRecipes`. Newest first; capped so it can't grow without bound.
const DELETED_KEY = 'recipe-tracker-deleted';
const MAX_DELETED = 200;

// Synced deletion tombstones — the id list is the cross-device source of truth
// that suppresses resurrection. The full-object graveyard above (`deletedRecipes`)
// powers the restore UI; this lean id list is what every merge path consults so a
// delete on ANY device (web or the PrepDay mobile app) sticks everywhere and can't
// be re-added by a stale copy still held by another device. Mirrored to the
// Firestore user-doc field `deletedRecipeIds`.
const DELETED_IDS_KEY = 'recipe-tracker-deleted-ids';
const MAX_DELETED_IDS = 1000;

function loadDeleted() {
  try {
    const data = localStorage.getItem(DELETED_KEY);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

function saveDeleted(list) {
  try {
    localStorage.setItem(DELETED_KEY, JSON.stringify(list));
  } catch { /* storage full or unavailable */ }
  const user = auth.currentUser;
  if (user) saveField(user.uid, 'deletedRecipes', list).catch(err => console.error('[deletedRecipes] sync failed', err));
}

function loadDeletedIds() {
  try {
    const data = localStorage.getItem(DELETED_IDS_KEY);
    const arr = data ? JSON.parse(data) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// Add an id to the synced tombstone list (newest first, capped). Called for
// EVERY delete — including `shared-link` stubs that are skipped by the graveyard —
// so nothing a stale device holds can silently re-add it.
function addTombstone(id) {
  if (!id) return;
  const next = [id, ...loadDeletedIds().filter(x => x !== id)].slice(0, MAX_DELETED_IDS);
  try {
    localStorage.setItem(DELETED_IDS_KEY, JSON.stringify(next));
  } catch { /* storage full or unavailable */ }
  const user = auth.currentUser;
  if (user) saveField(user.uid, 'deletedRecipeIds', next).catch(err => console.error('[deletedRecipeIds] sync failed', err));
}

// Drop an id from the tombstone list (used when a recipe is intentionally
// restored so a same-id copy would no longer be suppressed).
function removeTombstone(id) {
  if (!id) return;
  const cur = loadDeletedIds();
  if (!cur.includes(id)) return;
  const next = cur.filter(x => x !== id);
  try {
    localStorage.setItem(DELETED_IDS_KEY, JSON.stringify(next));
  } catch { /* storage full or unavailable */ }
  const user = auth.currentUser;
  if (user) saveField(user.uid, 'deletedRecipeIds', next).catch(err => console.error('[deletedRecipeIds] sync failed', err));
}

// The set of recipe ids that must never be resurrected on this device: the
// synced id list plus, for backward-compat, any ids still in the object graveyard
// (deletions made before deletedRecipeIds existed).
function tombstonedIdSet() {
  const ids = new Set(loadDeletedIds());
  for (const d of loadDeleted()) if (d && d.id) ids.add(d.id);
  return ids;
}

function makeDeletionId() {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  } catch { /* fall through */ }
  return `del-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function syncToFirestore(uid, recipes, retryCount = 0) {
  try {
    await saveField(uid, 'recipes', recipes);
    setTimeout(() => { window.__recipesLocalEdit = false; }, 10000);
    window.__recipeSyncStatus = 'synced';
    window.dispatchEvent(new Event('recipe-sync-status'));
  } catch (err) {
    if (retryCount < 3) {
      window.__recipeSyncStatus = 'retrying';
      window.dispatchEvent(new Event('recipe-sync-status'));
      setTimeout(() => syncToFirestore(uid, recipes, retryCount + 1), 1000 * Math.pow(2, retryCount));
    } else {
      window.__recipeSyncStatus = 'error';
      window.__recipeSyncError = err?.message || 'Sync failed';
      window.dispatchEvent(new Event('recipe-sync-status'));
      console.error('Recipe sync failed after 3 retries:', err);
    }
  }
}

export function useRecipes() {
  // rawRecipes = exactly what's in storage (link stubs stay as stubs).
  // The exported `recipes` is rawRecipes with link stubs merged with their
  // live data from the owner's Firestore.
  const [rawRecipes, setRecipes] = useState(loadRecipes);
  // Graveyard of soft-deleted recipes (newest first).
  const [deletedRecipes, setDeletedRecipes] = useState(loadDeleted);
  // ownerUid -> Map<recipeId, recipeObj | null>. null means "fetched, not found".
  const [linkCache, setLinkCache] = useState(() => new Map());
  const backupDone = useRef(false);

  // Whenever rawRecipes changes, find link stubs whose owners we haven't
  // fetched yet, and prefetch all that owner's recipes in one round trip.
  useEffect(() => {
    const stubs = rawRecipes.filter(r => r?.source === 'shared-link' && r.sharedFromUid && r.sharedFromRecipeId);
    if (stubs.length === 0) return;
    const ownersToFetch = new Set();
    for (const s of stubs) {
      if (!linkCache.has(s.sharedFromUid)) ownersToFetch.add(s.sharedFromUid);
    }
    if (ownersToFetch.size === 0) return;
    let cancelled = false;
    (async () => {
      const updates = new Map();
      await Promise.all([...ownersToFetch].map(async (ownerUid) => {
        try {
          const r = await loadFriendRecipes(ownerUid);
          const byId = new Map((r.recipes || []).map(rec => [rec.id, rec]));
          updates.set(ownerUid, byId);
        } catch {
          updates.set(ownerUid, new Map()); // empty → resolutions return null
        }
      }));
      if (cancelled) return;
      setLinkCache(prev => {
        const next = new Map(prev);
        for (const [k, v] of updates) next.set(k, v);
        return next;
      });
    })();
    return () => { cancelled = true; };
    // linkCache is intentionally NOT a dependency: we only want this to fire
    // when rawRecipes changes (adding more deps would loop).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawRecipes]);

  // Refresh linked-recipe data when the tab regains focus, so owner edits
  // propagate without a full reload. Uses the same visibility hook the
  // own-recipes fetch already uses below.
  useEffect(() => {
    function refreshLinks() {
      if (document.visibilityState !== 'visible') return;
      const owners = new Set();
      for (const r of rawRecipes) {
        if (r?.source === 'shared-link' && r.sharedFromUid) owners.add(r.sharedFromUid);
      }
      if (owners.size === 0) return;
      (async () => {
        const updates = new Map();
        await Promise.all([...owners].map(async (ownerUid) => {
          try {
            const r = await loadFriendRecipes(ownerUid);
            updates.set(ownerUid, new Map((r.recipes || []).map(rec => [rec.id, rec])));
          } catch { /* keep stale cache */ }
        }));
        setLinkCache(prev => {
          const next = new Map(prev);
          for (const [k, v] of updates) next.set(k, v);
          return next;
        });
      })();
    }
    document.addEventListener('visibilitychange', refreshLinks);
    return () => document.removeEventListener('visibilitychange', refreshLinks);
  }, [rawRecipes]);

  // Merged view used everywhere outside this hook.
  const recipes = useMemo(() => {
    return rawRecipes.map(r => {
      if (r?.source !== 'shared-link') return r;
      const ownerMap = linkCache.get(r.sharedFromUid);
      if (!ownerMap) return mergeLinkRecipe(r, null); // not loaded yet
      const resolved = ownerMap.get(r.sharedFromRecipeId);
      return mergeLinkRecipe(r, resolved || null);
    });
  }, [rawRecipes, linkCache]);

  // Auto-backup recipes once per day. Uses rawRecipes so link stubs stay as
  // pointers in backups (not denormalized snapshots of friends' recipes).
  useEffect(() => {
    if (backupDone.current || rawRecipes.length === 0) return;
    const user = auth.currentUser;
    if (!user) return;
    const today = new Date().toISOString().slice(0, 10);
    const lastBackup = localStorage.getItem('sunday-last-recipe-backup');
    if (lastBackup === today) { backupDone.current = true; return; }
    backupDone.current = true;
    backupRecipes(user.uid, rawRecipes).then(() => {
      localStorage.setItem('sunday-last-recipe-backup', today);
      console.log(`[Backup] Saved ${rawRecipes.length} recipes for ${today}`);
    }).catch(err => console.error('[Backup] Failed:', err));
  }, [rawRecipes]);

  // Re-read localStorage when remote Firestore data is synced
  useEffect(() => {
    function handleSync() {
      setRecipes(loadRecipes());
      setDeletedRecipes(loadDeleted());
    }
    window.addEventListener('firestore-sync', handleSync);
    return () => window.removeEventListener('firestore-sync', handleSync);
  }, []);

  // Fetch latest recipes from Firestore on mount and when tab becomes visible again
  // (Safari on iPad suspends background tabs, killing the onSnapshot WebSocket)
  useEffect(() => {
    function fetchAndMerge() {
      const user = auth.currentUser;
      if (!user) return;
      import('../utils/firestoreSync').then(({ loadRecipesFromFirestore }) => {
        loadRecipesFromFirestore(user.uid).then(remoteRecipes => {
          if (!remoteRecipes || remoteRecipes.length === 0) return;
          if (window.__recipesLocalEdit) return; // don't clobber active edits
          const localRecipes = loadRecipes();
          const localMap = new Map(localRecipes.filter(r => r.id).map(r => [r.id, r]));
          const merged = new Map();
          for (const r of remoteRecipes) {
            if (!r.id) continue;
            const local = localMap.get(r.id);
            if (!local) { merged.set(r.id, r); continue; }
            const lt = local.updatedAt || local.createdAt || '';
            const rt = r.updatedAt || r.createdAt || '';
            merged.set(r.id, rt >= lt ? r : local);
          }
          for (const [id, local] of localMap) {
            if (!merged.has(id)) merged.set(id, local);
          }
          // Deduplicate by title — keep the one with more data
          const byTitle = new Map();
          for (const r of merged.values()) {
            const key = (r.title || '').toLowerCase().trim();
            if (!key) continue;
            if (byTitle.has(key)) {
              const existing = byTitle.get(key);
              const es = (existing.ingredients || []).length + (existing.instructions ? 1 : 0);
              const ns = (r.ingredients || []).length + (r.instructions ? 1 : 0);
              if (ns > es || (ns === es && (r.updatedAt || '') > (existing.updatedAt || ''))) {
                merged.delete(existing.id);
                byTitle.set(key, r);
              } else {
                merged.delete(r.id);
              }
            } else {
              byTitle.set(key, r);
            }
          }
          // Drop anything that's been deleted (on this or any other device).
          // Without this, a recipe still held remotely by another device would
          // be treated as "remote-only" and re-added here.
          const tombstoned = tombstonedIdSet();
          const result = Array.from(merged.values()).filter(r => !tombstoned.has(r.id));
          localStorage.setItem(STORAGE_KEY, JSON.stringify(result));
          setRecipes(result);
        }).catch(() => {});
      });
    }

    fetchAndMerge(); // on mount

    function handleVisibility() {
      if (document.visibilityState === 'visible') fetchAndMerge();
    }
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  function addRecipe(recipeIn) {
    // A photo picked from the import source is stored as the meal image once
    // the recipe has an id, never on the recipe itself.
    const [recipeRaw, sourcePhoto] = splitSourcePhoto(recipeIn);
    // A new recipe starts as Work in progress unless it arrives with a stage
    // of its own. The mobile app's addRecipe does the same.
    const recipe = recipeRaw ? { ...recipeRaw, devStage: recipeRaw.devStage || 'wip' } : recipeRaw;
    // Link stubs are just pointers — skip ingredient/step processing entirely.
    if (recipe?.source === 'shared-link') {
      const now = new Date().toISOString();
      const newRecipe = {
        ...recipe,
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
      };
      setRecipes(prev => {
        const next = [newRecipe, ...prev];
        save(next);
        return next;
      });
      emitRecipeChange('added', newRecipe.title || 'shared recipe');
      return newRecipe;
    }
    // Auto-assign ingredients to instruction steps based on name matching
    if (recipe.instructions && recipe.ingredients?.length > 0 && !recipe.stepIngredients) {
      const steps = (recipe.stepsArray && recipe.stepsArray.length > 0)
        ? recipe.stepsArray
        : recipe.instructions.replace(/\.\s+(\d+[.)]\s+)/g, '.\n$1').split('\n').map(s => s.replace(/^\d+[.)]\s*/, '').trim()).filter(Boolean);

      if (steps.length > 0) {
        const stepIngredients = {};
        steps.forEach((stepText, si) => {
          const stepLower = (stepText || '').replace(/<[^>]*>/g, '').toLowerCase();
          const matched = [];
          recipe.ingredients.forEach((ing, ii) => {
            const name = (ing.ingredient || '').trim().toLowerCase()
              .replace(/_/g, ' ');
            if (!name) return;
            // Match full ingredient name or individual words (>3 chars)
            const words = name.split(/\s+/);
            if (stepLower.includes(name) || words.some(w => w.length > 3 && stepLower.includes(w))) {
              matched.push(ii);
            }
          });
          if (matched.length > 0) stepIngredients[si] = matched;
        });
        if (Object.keys(stepIngredients).length > 0) {
          recipe.stepIngredients = stepIngredients;
        }
      }
    }

    const now = new Date().toISOString();
    const newRecipe = {
      ...recipe,
      id: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    setRecipes(prev => {
      const next = [newRecipe, ...prev];
      save(next);
      return next;
    });
    emitRecipeChange('added', newRecipe.title);
    applySourcePhoto(newRecipe.id, sourcePhoto);
    return newRecipe;
  }

  function updateRecipe(id, updates) {
    setRecipes(prev => {
      const next = prev.map(r => (r.id === id ? { ...r, ...updates, updatedAt: new Date().toISOString() } : r));
      save(next);
      return next;
    });
    emitRecipeChange('updated');
  }

  function deleteRecipe(id) {
    const removed = rawRecipes.find(r => r.id === id);
    setRecipes(prev => {
      const next = prev.filter(r => r.id !== id);
      save(next);
      return next;
    });
    // Record a synced tombstone for EVERY delete so the deletion is durable
    // across devices (a delete here can't be undone by a stale copy on the phone
    // or another browser). Done even for shared-link stubs, which the graveyard skips.
    addTombstone(id);
    // Log to the graveyard so it can be viewed / restored from Meal History.
    // Link stubs are pointers, not owned recipes — don't archive those.
    if (removed && removed.source !== 'shared-link') {
      setDeletedRecipes(prevDel => {
        const entry = { ...removed, deletedAt: new Date().toISOString(), deletionId: makeDeletionId() };
        const nextDel = [entry, ...prevDel].slice(0, MAX_DELETED);
        saveDeleted(nextDel);
        return nextDel;
      });
    }
    emitRecipeChange('removed');
  }

  // Re-add a graveyard entry as a live recipe (fresh id + timestamps via
  // addRecipe) and drop it from the deleted list.
  function restoreDeletedRecipe(deletionId) {
    const entry = deletedRecipes.find(d => d.deletionId === deletionId);
    if (!entry) return null;
    // eslint-disable-next-line no-unused-vars
    const { deletedAt, deletionId: _dropId, id: _oldId, createdAt: _c, updatedAt: _u, ...recipe } = entry;
    // Lift the tombstone on the old id so a restore isn't re-suppressed. (addRecipe
    // mints a fresh id anyway, but keep the list clean.)
    removeTombstone(_oldId);
    const restored = addRecipe(recipe);
    setDeletedRecipes(prevDel => {
      const nextDel = prevDel.filter(d => d.deletionId !== deletionId);
      saveDeleted(nextDel);
      return nextDel;
    });
    return restored;
  }

  // Permanently remove a single entry from the graveyard.
  function purgeDeletedRecipe(deletionId) {
    setDeletedRecipes(prevDel => {
      const nextDel = prevDel.filter(d => d.deletionId !== deletionId);
      saveDeleted(nextDel);
      return nextDel;
    });
  }

  function getRecipe(id) {
    return recipes.find(r => r.id === id) || null;
  }

  // Force-refresh link cache for all friends Joanne has linked recipes from.
  // Call before opening a linked recipe so she sees the owner's latest edits.
  async function refreshLinkedRecipes() {
    const owners = new Set();
    for (const r of rawRecipes) {
      if (r?.source === 'shared-link' && r.sharedFromUid) owners.add(r.sharedFromUid);
    }
    if (owners.size === 0) return;
    const updates = new Map();
    await Promise.all([...owners].map(async (ownerUid) => {
      try {
        const r = await loadFriendRecipes(ownerUid);
        updates.set(ownerUid, new Map((r.recipes || []).map(rec => [rec.id, rec])));
      } catch { /* keep stale cache */ }
    }));
    setLinkCache(prev => {
      const next = new Map(prev);
      for (const [k, v] of updates) next.set(k, v);
      return next;
    });
  }

  function importRecipes(newRecipes) {
    let addedCount = 0;
    setRecipes(prev => {
      const existingTitles = new Set(prev.map(r => r.title.toLowerCase()));
      const now = new Date().toISOString();
      const toAdd = newRecipes
        .filter(r => !existingTitles.has(r.title.toLowerCase()))
        .map(r => ({
          ...r,
          id: crypto.randomUUID(),
          createdAt: now,
          updatedAt: now,
        }));
      addedCount = toAdd.length;
      const next = [...toAdd, ...prev];
      save(next);
      return next;
    });
    if (addedCount > 0) emitRecipeChange('imported', `${addedCount} recipe${addedCount === 1 ? '' : 's'}`);
  }

  async function importInstructions() {
    const INSTRUCTIONS_CSV_URL =
      'https://docs.google.com/spreadsheets/d/e/2PACX-1vRg2H-pU53B_n0WCG3f_vz3ye-8IicvsqvTM2xohwVaEitNIZr6PbrgRn8-5qlTn-cSwnt2m3FjXIae/pub?gid=1736368634&single=true&output=csv';

    const resp = await fetch(INSTRUCTIONS_CSV_URL);
    const csv = await resp.text();
    const lines = csv.split('\n');

    // Parse CSV into recipe name -> instruction steps
    const parsed = new Map();
    let currentRecipe = null;
    let inSteps = false;

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed === '' || /^,+$/.test(trimmed)) { currentRecipe = null; inSteps = false; continue; }
      if (trimmed.startsWith('http')) continue;
      const idx = trimmed.indexOf(',');
      if (idx === -1) {
        // No comma — treat as a bare recipe-name row before an Instructions block.
        if (!inSteps) currentRecipe = trimmed;
        continue;
      }
      const name = trimmed.substring(0, idx).trim();
      let instruction = trimmed.substring(idx + 1).trim();
      if (instruction.startsWith('"') && instruction.endsWith('"')) {
        instruction = instruction.slice(1, -1).replace(/""/g, '"');
      }
      const instructionLower = instruction.toLowerCase();
      const isHeader = name.startsWith('!') || instructionLower === 'instructions' || instructionLower === 'steps';
      if (isHeader) {
        // Some rows encode the recipe name in the same row as the Instructions
        // marker (e.g. "Mediterranean Protein Pasta,Instructions"). Capture it
        // here so the step rows that follow aren't orphaned.
        if (name && !name.startsWith('!')) currentRecipe = name;
        inSteps = true;
        continue;
      }
      if (!inSteps) { if (name && !currentRecipe) currentRecipe = name; continue; }
      if (!instruction) continue;
      const recipeName = currentRecipe || name;
      if (!recipeName) continue;
      if (!parsed.has(recipeName)) parsed.set(recipeName, []);
      parsed.get(recipeName).push(instruction);
    }

    // Build case-insensitive lookup
    const lookup = new Map();
    for (const [name, steps] of parsed) {
      lookup.set(name.toLowerCase().trim(), steps);
    }

    // Track which recipes matched and which didn't
    const unmatched = [];
    const updatedTitles = [];
    for (const r of recipes) {
      const key = (r.title || '').toLowerCase().trim();
      if (!key) continue;
      if (lookup.has(key)) updatedTitles.push(r.title);
      else unmatched.push(r.title);
    }

    // Apply updates
    setRecipes(prev => {
      const next = prev.map(r => {
        const steps = lookup.get((r.title || '').toLowerCase().trim());
        if (steps && steps.length > 0) {
          return { ...r, instructions: steps.join('\n') };
        }
        return r;
      });
      save(next);
      return next;
    });

    return { total: parsed.size, updated: updatedTitles.length, updatedTitles, unmatched, csvRecipeNames: [...parsed.keys()] };
  }

  return { recipes, addRecipe, updateRecipe, deleteRecipe, getRecipe, importRecipes, importInstructions, refreshLinkedRecipes, deletedRecipes, restoreDeletedRecipe, purgeDeletedRecipe };
}
