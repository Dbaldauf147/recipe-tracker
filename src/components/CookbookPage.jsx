import React, { useEffect, useMemo, useState } from 'react';
import { loadSharedCookbook } from '../utils/firestoreSync';
import { displayMeasurement } from './SharedRecipePage';
import shared from './SharedRecipePage.module.css';
import styles from './CookbookPage.module.css';
import { buildXlsx, downloadBlob, fileSafe } from '../utils/xlsx';
import { recipeSheets, cookbookSheets } from '../utils/cookbookExport';

const CATEGORIES = [
  { key: 'breakfast', label: 'Breakfast' },
  { key: 'lunch-dinner', label: 'Lunch & Dinner' },
  { key: 'snacks', label: 'Snacks' },
  { key: 'desserts', label: 'Desserts' },
  { key: 'drinks', label: 'Drinks' },
];
const plural = (n, word) => `${n} ${word}${String(n).trim() === '1' ? '' : 's'}`;
/** The url of a recipe's photo, or '' when it has none. */
const photoUrl = (token, r) => (r?.photo
  ? `/api/cookbook-photo?token=${encodeURIComponent(token)}&id=${encodeURIComponent(r.id)}&v=${r.photo}`
  : '');

/** An <img> that removes itself if the photo fails, rather than a broken icon. */
function Photo({ src, className, alt = '', eager = false, fallback = null }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return fallback;
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

/** Build and download a workbook; the button shows progress while it builds. */
function ExportButton({ sheets, filename, label = 'Export to Excel' }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function run() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      downloadBlob(await buildXlsx(sheets()), `${fileSafe(filename)}.xlsx`);
    } catch (err) {
      console.error('cookbook export:', err);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className={styles.actionBtn} onClick={run} disabled={busy}>
      <span className={styles.actionIcon} aria-hidden="true">⤓</span>
      {busy ? 'Preparing…' : failed ? 'Export failed — try again' : label}
    </button>
  );
}

const categoryLabel = key => CATEGORIES.find(c => c.key === key)?.label || 'Other';

/**
 * The public cookbook: every recipe of one person, no login.
 *
 * Rendered from App before the auth gate (like the air fryer link), so it works
 * for someone who has never heard of Prep Day. Recipes come from
 * /api/cookbook-share, which serves the owner's live, allow-listed recipes.
 *
 * Opening a recipe pushes /cookbook/<token>/<id>, so the back button returns
 * to the index and a single recipe can be linked to directly.
 */
export function CookbookPage({ token, recipeId: initialRecipeId = '', user = null, authLoading = false }) {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState(token ? 'loading' : 'missing');
  const [recipeId, setRecipeId] = useState(initialRecipeId);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    loadSharedCookbook(token)
      .then(d => {
        if (cancelled) return;
        if (!d) { setStatus('missing'); return; }
        setData(d);
        setStatus('ready');
      })
      .catch(() => { if (!cancelled) setStatus('error'); });
    return () => { cancelled = true; };
  }, [token]);

  useEffect(() => {
    const onPop = () => {
      const parts = window.location.pathname.split('/');
      setRecipeId(parts[3] || '');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const recipes = useMemo(() => data?.recipes || [], [data]);
  const sharedBy = String(data?.sharedByName || '').trim();
  const bookTitle = sharedBy ? `${sharedBy.split(/\s+/)[0]}’s Cookbook` : 'Cookbook';

  const open = recipeId ? recipes.find(r => r.id === recipeId) : null;

  useEffect(() => {
    document.title = open ? `${open.title} · ${bookTitle}` : bookTitle;
  }, [open, bookTitle]);

  function go(id) {
    const url = `/cookbook/${token}${id ? `/${encodeURIComponent(id)}` : ''}`;
    window.history.pushState({}, '', url);
    setRecipeId(id);
    window.scrollTo(0, 0);
  }

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hits = recipes.filter(r => {
      if (category && r.category !== category) return false;
      if (!q) return true;
      return r.title.toLowerCase().includes(q)
        || r.cuisine.toLowerCase().includes(q)
        || r.ingredients.some(i => i.ingredient.toLowerCase().includes(q));
    });
    const order = [...CATEGORIES.map(c => c.key)];
    const byCat = new Map();
    for (const r of hits) {
      const k = order.includes(r.category) ? r.category : 'other';
      if (!byCat.has(k)) byCat.set(k, []);
      byCat.get(k).push(r);
    }
    return [...order, 'other'].filter(k => byCat.has(k)).map(k => ({ key: k, label: categoryLabel(k), recipes: byCat.get(k) }));
  }, [recipes, query, category]);

  // Once any recipe has a photo every card gets a picture slot, so the grid
  // stays even; a recipe without one shows its initial instead.
  const anyPhotos = useMemo(() => recipes.some(r => r.photo), [recipes]);

  const presentCats = useMemo(
    () => CATEGORIES.filter(c => recipes.some(r => r.category === c.key)),
    [recipes],
  );

  const frame = body => (
    <div className={shared.page}>
      <header className={shared.brandBar}>
        <a className={shared.brandLink} href={`/cookbook/${token}`} onClick={e => { if (token) { e.preventDefault(); go(''); } }}>
          <img className={shared.brandLogo} src="/prep-day-logo.png" alt="" />
          <span className={shared.brandName}>{status === 'ready' ? bookTitle : 'Prep Day'}</span>
        </a>
        <a className={shared.brandCta} href={window.location.origin}>Made with Prep Day</a>
      </header>
      {body}
      <footer className={shared.footer}>
        <img className={shared.footerLogo} src="/prep-day-logo.png" alt="" />
        <span>Prep Day · <a href={window.location.origin}>prep-day.com</a></span>
      </footer>
    </div>
  );

  if (status === 'loading') return frame(<div className={shared.loading}>Loading cookbook…</div>);
  if (status === 'missing') return frame(<div className={shared.error}>This cookbook link has been turned off or doesn’t exist.</div>);
  if (status === 'error') return frame(<div className={shared.error}>Couldn’t load the cookbook. Check your connection and refresh.</div>);

  if (recipeId) {
    if (!open) {
      return frame(
        <div className={shared.container}>
          <button className={styles.back} onClick={() => go('')}>← All recipes</button>
          <div className={shared.error}>That recipe isn’t in this cookbook anymore.</div>
        </div>,
      );
    }
    return frame(
      <RecipeView
        recipe={open}
        photo={photoUrl(token, open)}
        onBack={() => go('')}
        token={token}
        sharedByName={sharedBy}
        user={user}
        authLoading={authLoading}
      />,
    );
  }

  return frame(
    <div className={styles.container}>
      <div className={styles.hero}>
        <h1 className={styles.bookTitle}>{bookTitle}</h1>
        <div className={styles.heroRow}>
          <p className={styles.count}>{recipes.length} {recipes.length === 1 ? 'recipe' : 'recipes'}</p>
          {recipes.length > 0 && (
            <ExportButton
              sheets={() => cookbookSheets(recipes)}
              filename={bookTitle.replace('’', "'")}
              label="Export cookbook to Excel"
            />
          )}
        </div>
      </div>

      {recipes.length === 0 ? (
        <p className={styles.empty}>No recipes here yet.</p>
      ) : (
        <>
          <input
            className={styles.search}
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search recipes or ingredients…"
            aria-label="Search recipes"
          />
          {presentCats.length > 1 && (
            <div className={styles.chips}>
              <button className={`${styles.chip} ${!category ? styles.chipOn : ''}`} onClick={() => setCategory('')}>All</button>
              {presentCats.map(c => (
                <button
                  key={c.key}
                  className={`${styles.chip} ${category === c.key ? styles.chipOn : ''}`}
                  onClick={() => setCategory(category === c.key ? '' : c.key)}
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}
          {groups.length === 0 && <p className={styles.empty}>No recipes match “{query}”.</p>}
          {groups.map(g => (
            <section key={g.key} className={styles.group}>
              <h2 className={styles.groupTitle}>{g.label}</h2>
              <ul className={styles.list}>
                {g.recipes.map(r => (
                  <li key={r.id}>
                    <a
                      className={styles.card}
                      href={`/cookbook/${token}/${encodeURIComponent(r.id)}`}
                      onClick={e => { e.preventDefault(); go(r.id); }}
                    >
                      {anyPhotos && (
                        <Photo
                          className={styles.thumb}
                          src={photoUrl(token, r)}
                          fallback={<span className={styles.thumbEmpty} aria-hidden="true">{r.title.charAt(0)}</span>}
                        />
                      )}
                      <span className={styles.cardTitle}>{r.title}</span>
                      <span className={styles.cardMeta}>
                        {[r.cuisine, r.servings && plural(r.servings, 'serving'), r.ingredients.length && plural(r.ingredients.length, 'ingredient')]
                          .filter(Boolean).join(' · ')}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>,
  );
}

function RecipeView({ recipe, photo, onBack, token, sharedByName, user, authLoading }) {
  // idle | saving | added | exists | error
  const [saveState, setSaveState] = useState('idle');

  async function addToPrepDay() {
    if (saveState === 'saving' || authLoading) return;
    const opts = { token, sharedByName, photoUrl: photo };
    const { addCookbookRecipe, addCookbookRecipeAfterLogin } = await import('../utils/cookbookSave');
    if (!user) {
      addCookbookRecipeAfterLogin(recipe, opts);
      return;
    }
    setSaveState('saving');
    try {
      setSaveState(await addCookbookRecipe(user.uid, recipe, opts));
    } catch (err) {
      console.error('cookbook add:', err);
      setSaveState('error');
    }
  }

  const steps = (recipe.instructions || '')
    .split('\n')
    .map(s => s.replace(/^\d+[.)]\s*/, '').trim())
    .filter(Boolean);

  return (
    <div className={shared.container}>
      <button className={styles.back} onClick={onBack}>← All recipes</button>
      <Photo className={styles.heroPhoto} src={photo} alt={recipe.title} eager />
      <div className={shared.header}>
        <h1 className={shared.title}>{recipe.title}</h1>
        <div className={shared.meta}>
          {recipe.servings && <span className={shared.metaItem}><strong>{recipe.servings}</strong> servings</span>}
          {recipe.prepTime && <span className={shared.metaItem}>Prep: <strong>{recipe.prepTime}</strong></span>}
          {recipe.cookTime && <span className={shared.metaItem}>Cook: <strong>{recipe.cookTime}</strong></span>}
          {recipe.cuisine && <span className={shared.metaItem}>{recipe.cuisine}</span>}
        </div>
        {recipe.sourceUrl && (
          <a className={styles.source} href={recipe.sourceUrl} target="_blank" rel="noopener noreferrer nofollow">
            Original source ↗
          </a>
        )}
      </div>

      <div className={styles.actions}>
        {saveState === 'added' || saveState === 'exists' ? (
          <span className={styles.added}>
            ✓ {saveState === 'added' ? 'Added to your Prep Day' : 'Already in your recipes'}
            {' · '}
            <a href={window.location.origin}>Open Prep Day</a>
          </span>
        ) : (
          <button
            type="button"
            className={styles.addBtn}
            onClick={addToPrepDay}
            disabled={saveState === 'saving' || authLoading}
            title={user ? 'Save a copy of this recipe to your recipes' : 'Log in or sign up to save this recipe to your Prep Day'}
          >
            {saveState === 'saving' ? 'Adding…' : user ? '+ Add to my Prep Day' : '+ Add to my Prep Day (log in)'}
          </button>
        )}
        <ExportButton sheets={() => recipeSheets(recipe)} filename={recipe.title} />
      </div>
      {saveState === 'error' && (
        <p className={styles.addError}>Couldn’t add it to your recipes. Check your connection and try again.</p>
      )}

      {recipe.ingredients.length > 0 && (
        <div className={shared.section}>
          <h3>Ingredients</h3>
          <table className={shared.ingredientTable}>
            <thead>
              <tr><th>Amount</th><th>Ingredient</th><th>Notes</th></tr>
            </thead>
            <tbody>
              {recipe.ingredients.map((row, i) => (
                <tr key={i}>
                  <td>{[row.quantity, displayMeasurement(row.measurement, row.ingredient, row.quantity)].filter(Boolean).join(' ')}</td>
                  <td>{row.ingredient}</td>
                  <td>{row.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {steps.length > 0 && (
        <div className={shared.section}>
          <h3>Instructions</h3>
          <ol className={shared.stepsList}>
            {steps.map((step, i) => (
              <li key={i} className={shared.stepItem}>
                <span className={shared.stepNumber}>{i + 1}</span>
                <span className={shared.stepText}>{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
