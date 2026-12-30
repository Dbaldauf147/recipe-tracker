import { useState, useEffect, useCallback } from 'react';
import { loadField } from '../utils/firestoreSync';
import { loadOuraLinks, saveOuraLink } from '../utils/ouraClient';
import { ouraLinkKey } from '../utils/ouraLinks';

/** Links from logged cardio to Oura workouts. `enabled` once Oura is connected. */
export function useOuraLinks(user) {
  const uid = user?.uid;
  const [links, setLinks] = useState(null); // null until read
  useEffect(() => {
    if (!uid) return undefined;
    let cancelled = false;
    (async () => {
      if (!await loadField(uid, 'ouraConnected')) return;
      const saved = await loadOuraLinks(uid);
      if (!cancelled) setLinks(saved);
    })().catch(err => console.warn('Oura links unavailable:', err.message));
    return () => { cancelled = true; setLinks(null); };
  }, [uid]);

  const linkFor = useCallback((date, exercise) => links?.[ouraLinkKey(date, exercise)] || null, [links]);

  // Shown at once, and put back if the save fails (which rejects).
  const setLink = useCallback(async (date, exercise, ouraId) => {
    const key = ouraLinkKey(date, exercise);
    if (!key) return;
    const before = links?.[key] || null;
    setLinks(l => ({ ...l, [key]: ouraId }));
    try {
      await saveOuraLink(uid, key, ouraId);
    } catch (err) {
      setLinks(l => ({ ...l, [key]: before }));
      throw err;
    }
  }, [uid, links]);

  return { enabled: links != null, linkFor, setLink };
}
