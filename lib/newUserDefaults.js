/** The appDefaults fields the /new-user preview may read without signing in. */
export const APP_DEFAULT_KEYS = ['pageAccess', 'catLayout'];

/** An allow-list, so a field added to that doc later doesn't become public. */
export function publicAppDefaults(data) {
  const out = {};
  for (const key of APP_DEFAULT_KEYS) {
    if (data?.[key] != null) out[key] = data[key];
  }
  return out;
}
