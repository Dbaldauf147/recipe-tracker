// Vercel serverless function: the photos a recipe's source offers, for the
// import screen's photo picker.
//
//   GET /api/source-images?url=<recipe page / TikTok / Instagram / YouTube>
//       -> { images: [url, ...] }   best first, [] when there are none
//   GET /api/source-images?img=<image url>
//       -> the image's bytes, so the browser can show it (Instagram's CDN
//          refuses cross-site embeds) and read it into a canvas (CORS) to
//          save it as the recipe's photo.

import { findSourceImages, isProxyableImageUrl, proxyImageType } from '../lib/sourceImages.js';
import { Buffer } from 'node:buffer';
import { BROWSER_HEADERS } from '../lib/fetchPage.js';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

async function proxyImage(req, res, imgUrl) {
  if (!isProxyableImageUrl(imgUrl)) return res.status(400).json({ error: 'Not an image URL we can fetch' });
  let upstream;
  try {
    upstream = await fetch(imgUrl, {
      headers: { ...BROWSER_HEADERS, Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return res.status(502).json({ error: 'Could not reach that image' });
  }
  // A redirect must not land somewhere the first URL wasn't allowed to go.
  if (upstream.url && !isProxyableImageUrl(upstream.url)) return res.status(400).json({ error: 'Not an image URL we can fetch' });
  if (!upstream.ok) return res.status(502).json({ error: `Image returned ${upstream.status}` });
  const type = proxyImageType(upstream.headers.get('content-type'));
  if (!type) return res.status(415).json({ error: 'Not a photo' });
  if (Number(upstream.headers.get('content-length')) > MAX_IMAGE_BYTES) return res.status(413).json({ error: 'Image too large' });
  const buf = Buffer.from(await upstream.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) return res.status(413).json({ error: 'Image too large' });
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
  return res.status(200).send(buf);
}

export default async function handler(req, res) {
  const imgUrl = req.query.img;
  if (imgUrl) return proxyImage(req, res, String(imgUrl));

  const url = req.query.url;
  if (!url || !/^https?:\/\//i.test(String(url))) return res.status(400).json({ error: 'Missing url parameter' });
  try {
    const images = await findSourceImages(String(url));
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.status(200).json({ images });
  } catch (err) {
    return res.status(200).json({ images: [], error: err.message });
  }
}
