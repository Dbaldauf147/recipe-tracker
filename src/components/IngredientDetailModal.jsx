import React, { useEffect, useState } from 'react';
import { INGREDIENT_FIELDS } from '../utils/ingredientsStore.js';
import { formatDateAdded } from '../utils/ingredientDates.js';
import styles from './IngredientsPage.module.css';

const LABELS = Object.fromEntries(INGREDIENT_FIELDS.map(f => [f.key, f.label]));

// What the popup shows, grouped. Empty values are skipped, and a group with
// nothing in it isn't drawn at all.
const SECTIONS = [
  { title: 'Serving', keys: ['grams', 'measurement', 'calories'] },
  { title: 'Macros', keys: ['protein', 'carbs', 'fat', 'fiber', 'sugar', 'addedSugar', 'saturatedFat'] },
  {
    title: 'Micros',
    keys: ['sodium', 'potassium', 'calcium', 'iron', 'magnesium', 'zinc', 'vitaminB12', 'vitaminC', 'leucine', 'omega3'],
  },
  { title: 'Ratios', keys: ['proteinPerCal', 'fiberPerCal'] },
  { title: 'Shopping & storage', keys: ['store', 'grocerySection', 'lastBought', 'storage', 'minShelf', 'maxShelf', 'processed'] },
];

function has(v) {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

/**
 * The popup behind an ingredient's name on the Ingredients Database page.
 *
 * Read-only for everyone but the admin, who owns the shared database and so
 * is the only one whose edits can be saved: they can rename the ingredient
 * and write its storage notes. Both are kept as drafts and handed to
 * `onChange(key, value)` on blur and on close — one write per edit rather
 * than one per keystroke, because each write uploads the whole database.
 *
 * `storageNotes` is its own field: free text on how to keep the thing, apart
 * from the short `storage` location ("Fridge") and the general `notes`.
 */
export function IngredientDetailModal({ row, canEdit, inSeason, onChange, onClose }) {
  const [name, setName] = useState(row.ingredient || '');
  const [storageNotes, setStorageNotes] = useState(row.storageNotes || '');

  function commitName() {
    const next = name.trim();
    if (!next) { setName(row.ingredient || ''); return; }
    if (next !== (row.ingredient || '')) onChange('ingredient', next);
  }

  function commitStorageNotes() {
    const next = storageNotes.trim();
    if (next !== (row.storageNotes || '')) onChange('storageNotes', next);
  }

  function close() {
    if (canEdit) { commitName(); commitStorageNotes(); }
    onClose();
  }

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') close(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const sections = SECTIONS
    .map(s => ({ ...s, keys: s.keys.filter(k => has(row[k])) }))
    .filter(s => s.keys.length > 0);
  const added = formatDateAdded(row.dateAdded);
  const components = Array.isArray(row.components) ? row.components : [];
  const link = has(row.link) ? String(row.link).trim() : '';

  return (
    <div className={styles.modalOverlay} onClick={close}>
      <div
        className={styles.addModal}
        style={{ maxWidth: 560 }}
        role="dialog"
        aria-modal="true"
        aria-label={row.ingredient || 'Ingredient'}
        onClick={e => e.stopPropagation()}
      >
        <div className={styles.modalHeader}>
          {canEdit ? (
            <input
              className={styles.detailNameInput}
              aria-label="Ingredient name"
              value={name}
              onChange={e => setName(e.target.value)}
              onBlur={commitName}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            />
          ) : (
            <h3>{row.ingredient || 'Unnamed ingredient'}</h3>
          )}
          <button className={styles.modalCloseBtn} onClick={close} aria-label="Close">&times;</button>
        </div>

        <div className={styles.modalBody}>
          {(has(row.brand) || inSeason || added) && (
            <div className={styles.detailMeta}>
              {has(row.brand) && <span>{row.brand}</span>}
              {inSeason && <span className={styles.seasonBadge}>In Season</span>}
              {added && <span>Added {added}</span>}
            </div>
          )}

          <div className={styles.detailSection}>
            <label className={styles.detailSectionTitle} htmlFor="ingredient-storage-notes">
              Storage notes
            </label>
            {canEdit ? (
              <textarea
                id="ingredient-storage-notes"
                className={styles.detailTextarea}
                rows={3}
                placeholder="How to keep it — e.g. airtight jar in the pantry; freeze what you won't use in a month."
                value={storageNotes}
                onChange={e => setStorageNotes(e.target.value)}
                onBlur={commitStorageNotes}
              />
            ) : (
              <p className={has(row.storageNotes) ? styles.detailText : styles.detailEmpty}>
                {has(row.storageNotes) ? row.storageNotes : 'No storage notes yet.'}
              </p>
            )}
          </div>

          {sections.map(s => (
            <div className={styles.detailSection} key={s.title}>
              <div className={styles.detailSectionTitle}>{s.title}</div>
              <dl className={styles.detailGrid}>
                {s.keys.map(k => (
                  <div className={styles.detailItem} key={k}>
                    <dt>{LABELS[k] || k}</dt>
                    <dd>{String(row[k])}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}

          {components.length > 0 && (
            <div className={styles.detailSection}>
              <div className={styles.detailSectionTitle}>Combined from</div>
              <p className={styles.detailText}>
                {components.map(c => [c.quantity, c.measurement, c.ingredient].filter(Boolean).join(' ')).join(', ')}
              </p>
            </div>
          )}

          {has(row.notes) && (
            <div className={styles.detailSection}>
              <div className={styles.detailSectionTitle}>Notes</div>
              <p className={styles.detailText}>{row.notes}</p>
            </div>
          )}

          {link && (
            <div className={styles.detailSection}>
              <div className={styles.detailSectionTitle}>Link</div>
              {/^https?:\/\//i.test(link)
                ? <a className={styles.link} href={link} target="_blank" rel="noopener noreferrer">{link}</a>
                : <p className={styles.detailText}>{link}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
