// Keeps the screen on for as long as something is holding it — the stretch
// player's countdown, for one.
//
// A single navigator.wakeLock.request() isn't enough on a phone: the browser
// releases the lock every time the page is hidden (a notification shade, the
// app switcher, a half-second screen lock) and iOS also drops it on its own.
// Once that happens nothing re-takes it, and the phone goes to sleep mid-hold.
// So this re-requests whenever the page becomes visible again or the lock is
// released out from under us, until the caller lets go.
//
// Kept free of React and takes its globals as arguments so it can be tested
// under node --test. Progressive enhancement: with no Wake Lock API it is a
// no-op.

/**
 * Hold a screen wake lock until the returned function is called.
 * @returns {() => void} release
 */
export function holdScreenWakeLock(nav = globalThis.navigator, doc = globalThis.document) {
  const api = nav?.wakeLock;
  if (!api?.request) return () => {};

  let active = true;
  let lock = null;
  let pending = false;

  const acquire = () => {
    // Only a visible document may take a lock; the visibility listener will
    // try again when it comes back.
    if (!active || pending || lock || doc?.visibilityState === 'hidden') return;
    pending = true;
    Promise.resolve()
      .then(() => api.request('screen'))
      .then((l) => {
        pending = false;
        if (!active) { l?.release?.().catch?.(() => {}); return; }
        lock = l;
        l?.addEventListener?.('release', () => {
          if (lock === l) lock = null;
          acquire();
        });
      })
      .catch(() => { pending = false; });
  };

  const onVisible = () => { if (doc?.visibilityState === 'visible') acquire(); };
  doc?.addEventListener?.('visibilitychange', onVisible);
  acquire();

  return () => {
    if (!active) return;
    active = false;
    doc?.removeEventListener?.('visibilitychange', onVisible);
    const l = lock;
    lock = null;
    l?.release?.()?.catch?.(() => {});
  };
}
