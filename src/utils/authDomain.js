// Where the Google / Apple / Facebook sign-in hands back to.
//
// Firebase's default is sunday-routine.firebaseapp.com — a DIFFERENT site from
// prep-day.com. Safari (iPad and iPhone especially) partitions storage per
// site, so the sign-in window on firebaseapp.com can't see the state the app
// left for it and dies on "Unable to process request due to missing initial
// state". The fix Firebase recommends is to serve its handler from the app's
// own domain: vercel.json proxies /__/auth/* and /__/firebase/* to
// firebaseapp.com, and this points the SDK at the current host.
//
// Behind a flag because it needs the handler URL registered with each sign-in
// provider first (https://prep-day.com/__/auth/handler and the www. one) —
// flipping it before that turns every Google sign-in into
// redirect_uri_mismatch. Only on the production hosts: a Vercel preview url or
// localhost isn't registered anywhere and keeps the firebaseapp.com handler.
const SAME_ORIGIN_AUTH_HOSTS = ['prep-day.com', 'www.prep-day.com'];

export function pickAuthDomain(configured, flag, host) {
  if (String(flag) === 'true' && SAME_ORIGIN_AUTH_HOSTS.includes(String(host || '').toLowerCase())) {
    return String(host).toLowerCase();
  }
  return configured;
}
