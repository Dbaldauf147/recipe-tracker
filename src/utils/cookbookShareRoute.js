/**
 * Is this url the public cookbook link, and with what token / recipe?
 *
 * Returns null when it isn't, else `{ token, recipeId }` — token is '' when the
 * url is the cookbook link but the token is unreadable (shows "expired" rather
 * than the login page), recipeId is '' for the cookbook's index.
 *
 *   /cookbook/<token>             the whole cookbook
 *   /cookbook/<token>/<recipeId>  one recipe in it, so a single recipe can be
 *                                 linked to directly
 *   /?cookbook=<token>            same as the first, survives being retyped
 *
 * Forgiving like airFryerShareRoute: a pasted link that drags a `**`, `.` or
 * `)` along still lands on the page.
 */
export function cookbookShareRoute(pathname = '', search = '') {
  let path = String(pathname || '');
  try { path = decodeURIComponent(path); } catch { /* keep it raw */ }
  const m = path.match(/^\/cookbook(?:\/(.*))?$/i);
  if (m) {
    const [rawToken = '', rawRecipe = ''] = String(m[1] || '').split('/');
    const token = (rawToken.match(/^[A-Za-z0-9]{6,32}/) || [''])[0];
    const recipeId = (rawRecipe.match(/^[A-Za-z0-9_-]{1,80}/) || [''])[0];
    return { token, recipeId };
  }
  const q = new URLSearchParams(search || '').get('cookbook');
  if (q != null) return { token: (q.match(/^[A-Za-z0-9]{6,32}/) || [''])[0], recipeId: '' };
  return null;
}
