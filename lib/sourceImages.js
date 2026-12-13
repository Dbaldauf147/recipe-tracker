// Photos a recipe's source offers, so an import can use one as the recipe's
// picture instead of leaving it blank or generating one.
//
//   - a recipe website: the Recipe JSON-LD `image`, og:image / twitter:image,
//     then the larger <img>s in the page
//   - TikTok: the video's cover frame (oEmbed / tikwm), or a photo post's slides
//   - Instagram: the post's image / the reel's cover frame, from the embed page
//   - YouTube: the video's thumbnail
//
// Used by api/source-images.js. Everything here throws nothing: a source that
// offers no photo just means the picker has nothing to show.

import { fetchPageHtml, BROWSER_HEADERS } from './fetchPage.js';
import { tiktokMedia } from './videoRecipe.js';

export const MAX_SOURCE_IMAGES = 12;

// Not food photos: logos, avatars, tracking pixels, UI chrome, ads.
const JUNK_IMAGE = /(logo|icon|avatar|sprite|badge|emoji|gravatar|pixel|spinner|placeholder|blank\.|loader|\/ads?\/|banner|facebook\.com\/tr|doubleclick|pinit|share[-_]?button|\.svg(\?|$)|\.gif(\?|$))/i;

const decodeEntities = s => String(s || '')
  .replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"')
  .replace(/&#0?39;/g, "'")
  .replace(/&#x2F;/gi, '/')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>');

/** Absolute http(s) URL for `src` on `pageUrl`, or '' when it isn't one. */
export function absoluteImageUrl(src, pageUrl) {
  const raw = decodeEntities(String(src || '').trim()).replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
  if (!raw || raw.startsWith('data:')) return '';
  try {
    const u = new URL(raw, pageUrl || undefined);
    return /^https?:$/.test(u.protocol) ? u.href : '';
  } catch {
    return '';
  }
}

/** One key per picture, so WordPress's -300x200 copies of a photo collapse into it. */
function imageKey(url) {
  return url.replace(/-\d{2,4}x\d{2,4}(?=\.(jpe?g|png|webp|avif)(\?|$))/i, '').replace(/^https?:/, '');
}

/** Ordered, de-duplicated, junk-free, capped. */
export function dedupeImages(urls, max = MAX_SOURCE_IMAGES) {
  const seen = new Set();
  const out = [];
  for (const url of urls) {
    if (!url || JUNK_IMAGE.test(url)) continue;
    const key = imageKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
    if (out.length >= max) break;
  }
  return out;
}

/** The `image` of a schema.org object: a string, an ImageObject, or a list of either. */
function ldImages(value) {
  if (!value) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(ldImages);
  if (typeof value === 'object') return [value.url, value.contentUrl].filter(v => typeof v === 'string').slice(0, 1);
  return [];
}

function isRecipeNode(node) {
  const t = node?.['@type'];
  return t === 'Recipe' || (Array.isArray(t) && t.includes('Recipe'));
}

/** Images of every Recipe in the page's JSON-LD (recipe photo first, then its video's thumbnail). */
export function jsonLdRecipeImages(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const stack = [data];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { stack.push(...node); continue; }
      if (isRecipeNode(node)) {
        out.push(...ldImages(node.image));
        if (node.video) out.push(...ldImages(node.video.thumbnailUrl || (Array.isArray(node.video) ? node.video.map(v => v?.thumbnailUrl) : null)));
      }
      if (node['@graph']) stack.push(node['@graph']);
    }
  }
  return out;
}

function metaContent(html, names) {
  const out = [];
  const re = /<meta\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const tag = m[0];
    const key = (tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!key || !names.includes(key.toLowerCase())) continue;
    const content = (tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (content) out.push(content);
  }
  return out;
}

/** The page's <img>s that could be a photo of the dish (lazy-loaded ones included). */
function contentImages(html) {
  const out = [];
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const tag = m[0];
    const attr = name => (tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i')) || [])[1] || '';
    const w = parseInt(attr('width'), 10);
    const h = parseInt(attr('height'), 10);
    if ((w && w < 200) || (h && h < 200)) continue;
    const src = attr('data-lazy-src') || attr('data-src') || attr('data-original') || attr('src');
    if (src) out.push(src);
  }
  return out;
}

/** Every likely dish photo on a recipe page, best first. */
export function extractPageImages(html, pageUrl) {
  if (!html) return [];
  const candidates = [
    ...jsonLdRecipeImages(html),
    ...metaContent(html, ['og:image', 'og:image:secure_url', 'og:image:url', 'twitter:image', 'twitter:image:src', 'image']),
    ...contentImages(html),
  ];
  return dedupeImages(candidates.map(src => absoluteImageUrl(src, pageUrl)));
}

/** Images in an Instagram embed page: the post's photos, or a reel's cover frame. */
export function instagramEmbedImages(html) {
  if (!html) return [];
  const out = [];
  const imgRe = /<img\b[^>]*class=["'][^"']*EmbeddedMediaImage[^"']*["'][^>]*>/gi;
  let m;
  while ((m = imgRe.exec(html)) !== null) {
    const src = (m[0].match(/\bsrc\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (src) out.push(src);
  }
  const jsonRe = /\\?"display_url\\?"\s*:\s*\\?"((?:https?:)?[^"\\]*(?:\\\/[^"\\]*)*)\\?"/g;
  while ((m = jsonRe.exec(html)) !== null) out.push(m[1]);
  out.push(...metaContent(html, ['og:image']));
  return dedupeImages(out.map(src => absoluteImageUrl(src, 'https://www.instagram.com/')));
}

/** YouTube video id from any of its URL shapes, or ''. */
export function youtubeId(url) {
  const m = String(url || '').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
  return m ? m[1] : '';
}

export function sourceKind(url) {
  const u = String(url || '').toLowerCase();
  if (u.includes('tiktok.com')) return 'tiktok';
  if (u.includes('instagram.com')) return 'instagram';
  if (youtubeId(url)) return 'youtube';
  return 'page';
}

async function fetchJson(fetchImpl, url, init) {
  try {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(10000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

async function fetchText(fetchImpl, url) {
  try {
    const res = await fetchImpl(url, { headers: BROWSER_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(10000) });
    return res.ok ? await res.text() : '';
  } catch {
    return '';
  }
}

/** All the photos `url` offers, best first. [] when it offers none or can't be reached. */
export async function findSourceImages(url, { fetchImpl = fetch } = {}) {
  const kind = sourceKind(url);
  const found = [];

  if (kind === 'tiktok') {
    const oembed = await fetchJson(fetchImpl, `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
    });
    if (oembed?.thumbnail_url) found.push(oembed.thumbnail_url);
    const tikwm = await fetchJson(fetchImpl, `https://tikwm.com/api/?url=${encodeURIComponent(url)}`);
    if (tikwm) {
      const media = tiktokMedia(tikwm);
      if (media.coverUrl) found.push(media.coverUrl);
      found.push(...media.imageUrls);
    }
  } else if (kind === 'instagram') {
    const shortcode = (url.match(/instagram\.com\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]+)/i) || [])[1];
    if (shortcode) {
      found.push(...instagramEmbedImages(await fetchText(fetchImpl, `https://www.instagram.com/p/${shortcode}/embed/captioned/`)));
    }
  } else if (kind === 'youtube') {
    const id = youtubeId(url);
    found.push(`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, `https://i.ytimg.com/vi/${id}/hqdefault.jpg`);
  }

  // Every source: the page itself (a social page's og:image is its cover frame).
  if (kind !== 'youtube') {
    const { html } = await fetchPageHtml(url, { fetchImpl });
    found.push(...extractPageImages(html, url));
  }

  return dedupeImages(found.map(src => absoluteImageUrl(src, url)));
}

// ── Image proxy safety ──────────────────────────────────────────────────────

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (h.includes(':')) return h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe80/.test(h) || h.startsWith('::ffff:');
  // A bare number (e.g. http://2130706433/) is an IPv4 address in disguise.
  return /^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h);
}

/** May the image proxy fetch this URL? Public http(s) hosts only. */
export function isProxyableImageUrl(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && !isPrivateHost(u.hostname);
  } catch {
    return false;
  }
}

// Raster types only. SVG is left out on purpose: served from our origin it
// could carry script.
const PROXY_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/avif', 'image/heic', 'image/heif'];

/** The content type to serve a proxied image as, or '' to refuse it. */
export function proxyImageType(contentType) {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (ct === 'image/jpg') return 'image/jpeg';
  return PROXY_TYPES.includes(ct) ? ct : '';
}
