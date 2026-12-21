/**
 * Side-effect module; must stay the FIRST import in main.jsx.
 *
 * Swaps in the preview's own storage before any other module can touch the
 * real one (several read localStorage while they load). Does nothing anywhere
 * but /new-user. See newUserPreview.js.
 */
import { IS_NEW_USER_PREVIEW, PREVIEW_PATH, PREVIEW_PREFIX, RESET_FLAG, createScopedStorage } from './newUserPreview.js';

let realSession = null;

if (IS_NEW_USER_PREVIEW) {
  const local = createScopedStorage(window.localStorage, PREVIEW_PREFIX);
  realSession = window.sessionStorage;
  const session = createScopedStorage(realSession, PREVIEW_PREFIX);

  // The wipe happens here, on the way back up, rather than in the button: a
  // save still in flight on the old page can't then outlive it.
  if (realSession.getItem(RESET_FLAG)) {
    realSession.removeItem(RESET_FLAG);
    local.clear();
    session.clear();
  }

  // If a browser refused this, falling through would run the "new user" on the
  // real account's data, so let it throw and stop the page instead.
  Object.defineProperty(window, 'localStorage', { value: local, configurable: true });
  Object.defineProperty(window, 'sessionStorage', { value: session, configurable: true });
}

/** Back to the very first screen, as if the app had never been opened. */
export function resetNewUserPreview() {
  if (!IS_NEW_USER_PREVIEW) return;
  realSession.setItem(RESET_FLAG, '1');
  window.history.replaceState(null, '', PREVIEW_PATH);
  window.location.reload();
}
