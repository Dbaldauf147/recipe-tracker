/**
 * The New User preview: /new-user runs the real app as a brand-new account.
 *
 * It exists so the first-run experience can be looked at (and redesigned) from
 * a home-screen icon without signing out or making throwaway accounts. It's the
 * same bundle and the same components, with three things swapped out:
 *
 *  1. Storage. localStorage/sessionStorage are replaced by views that prefix
 *     every key (installNewUserPreview.js), so the preview starts empty and
 *     can't read or overwrite the real account's data in the same browser.
 *  2. Auth. firebase.js uses in-memory auth under its own app name, so the
 *     real session is neither seen nor disturbed, and AuthContext stands in a
 *     local account for every sign-up / sign-in button.
 *  3. The account has no uid. Everything that syncs is gated on `user?.uid`,
 *     so nothing the preview does reaches Firestore.
 */

export const PREVIEW_PATH = '/new-user';
export const PREVIEW_PREFIX = 'new-user-preview:';
// In the REAL sessionStorage: "wipe the preview before the next boot".
export const RESET_FLAG = 'new-user-preview-reset';
const SESSION_KEY = 'preview-session';

export function isNewUserPreviewPath(pathname = '') {
  return /^\/new-user(\.html)?\/?$/i.test(String(pathname || ''));
}

/** Constant for the life of the page: the app only ever navigates by #hash. */
export const IS_NEW_USER_PREVIEW =
  typeof window !== 'undefined' && isNewUserPreviewPath(window.location.pathname);

/** A Storage look-alike over `base` that only sees keys under `prefix`. */
export function createScopedStorage(base, prefix) {
  const ownKeys = () => {
    const keys = [];
    for (let i = 0; i < base.length; i++) {
      const k = base.key(i);
      if (k != null && k.startsWith(prefix)) keys.push(k.slice(prefix.length));
    }
    return keys;
  };
  return {
    get length() { return ownKeys().length; },
    key: (i) => ownKeys()[i] ?? null,
    getItem: (k) => base.getItem(prefix + k),
    setItem: (k, v) => { base.setItem(prefix + k, String(v)); },
    removeItem: (k) => { base.removeItem(prefix + k); },
    clear: () => { ownKeys().forEach(k => base.removeItem(prefix + k)); },
  };
}

/**
 * The stand-in account. No uid on purpose (see 3 above). The email is fixed
 * rather than whatever was typed: the owner's address switches on owner-only
 * pages, which is exactly what this preview must not show.
 */
export function previewUser({ name = '', provider = 'password', createdAt } = {}) {
  return {
    uid: null,
    displayName: String(name || '').trim() || 'New User',
    email: 'new.user@example.com',
    photoURL: null,
    providerData: [{ providerId: provider }],
    metadata: { creationTime: createdAt, lastSignInTime: createdAt },
  };
}

/** Where the preview got to, so reopening the icon resumes like an account would. */
export function loadPreviewSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY)) || {};
  } catch {
    return {};
  }
}

export function savePreviewSession(session) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch { /* quota / private mode: it just won't resume */ }
}
