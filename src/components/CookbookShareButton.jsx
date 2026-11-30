import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createCookbookShareLink, getCookbookShareToken, revokeCookbookShareLink } from '../utils/firestoreSync';
import styles from './CookbookShareButton.module.css';

/**
 * "Share cookbook" on the Recipes page: one public, no-login link to every
 * recipe you have. Same lifecycle as the air fryer link — opening the panel
 * creates the link the first time, the link always serves your current
 * recipes, and turning it off kills every copy.
 */
export function CookbookShareButton({ user }) {
  const uid = user?.uid;
  const [token, setToken] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!uid) return undefined;
    let cancelled = false;
    getCookbookShareToken(uid)
      .then(t => { if (!cancelled) setToken(t); })
      .catch(() => { /* the button just reads "Share cookbook" */ });
    return () => { cancelled = true; };
  }, [uid]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = e => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    const onKey = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const url = token ? `${window.location.origin}/cookbook/${token}` : '';

  const toggle = useCallback(async () => {
    if (open) { setOpen(false); return; }
    setOpen(true);
    setError('');
    if (token || !uid || busy) return;
    setBusy(true);
    try {
      setToken(await createCookbookShareLink(uid, user?.displayName || ''));
    } catch (err) {
      console.error('cookbook share link:', err);
      setError('Couldn’t create the link. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }, [open, token, uid, busy, user?.displayName]);

  const copy = useCallback(async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Copying isn’t allowed here — select the link and copy it.');
    }
  }, [url]);

  const stop = useCallback(async () => {
    if (!uid || busy) return;
    if (!window.confirm('Turn off your cookbook link? Anyone you sent it to will stop seeing your recipes. Sharing again makes a new link.')) return;
    setBusy(true);
    setError('');
    try {
      await revokeCookbookShareLink(uid);
      setToken('');
      setOpen(false);
    } catch (err) {
      console.error('cookbook revoke:', err);
      setError('Couldn’t turn the link off. Try again.');
    } finally {
      setBusy(false);
    }
  }, [uid, busy]);

  if (!uid) return null;

  return (
    <div className={styles.wrap} ref={wrapRef}>
      <button
        type="button"
        className={token ? styles.btnOn : styles.btn}
        onClick={toggle}
        aria-expanded={open}
        title={token ? 'Your cookbook has a public link' : 'Make a public, no-login link to all your recipes'}
      >
        {token ? 'Cookbook link on' : 'Share cookbook'}
      </button>
      {open && (
        <div className={styles.panel} role="dialog" aria-label="Share your cookbook">
          <div className={styles.title}>Your cookbook — no login needed</div>
          <p className={styles.blurb}>
            Anyone with this link can browse all your recipes (except retired ones).
            It always shows your current recipes, so there’s nothing to re-send after an edit.
          </p>
          {url ? (
            <>
              <div className={styles.row}>
                <input
                  className={styles.input}
                  value={url}
                  readOnly
                  onFocus={e => e.target.select()}
                  aria-label="Public link to your cookbook"
                />
                <button type="button" className={styles.copy} onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
              </div>
              <div className={styles.actions}>
                <a className={styles.openLink} href={url} target="_blank" rel="noreferrer">Open it</a>
                <button type="button" className={styles.off} onClick={stop} disabled={busy}>Turn the link off</button>
              </div>
            </>
          ) : (
            <div className={styles.blurb}>{busy ? 'Making the link…' : 'No link yet.'}</div>
          )}
          {error && <div className={styles.error}>{error}</div>}
        </div>
      )}
    </div>
  );
}
