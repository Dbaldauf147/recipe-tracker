import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractPageImages, instagramEmbedImages, youtubeId, sourceKind,
  isProxyableImageUrl, proxyImageType, findSourceImages, dedupeImages,
} from '../../lib/sourceImages.js';

const PAGE = `<html><head>
<meta property="og:image" content="https://cdn.site.com/wp/chili-1200x800.jpg" />
<meta name="twitter:image" content="https://cdn.site.com/wp/chili-twitter.jpg">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[
  {"@type":"WebPage","name":"x"},
  {"@type":"Recipe","name":"Chili","image":["https://cdn.site.com/wp/chili.jpg",{"@type":"ImageObject","url":"https://cdn.site.com/wp/chili-square.jpg"}],
   "video":{"@type":"VideoObject","thumbnailUrl":"https://cdn.site.com/wp/chili-video.jpg"}}
]}</script>
</head><body>
<img src="/images/logo.png" width="300">
<img src="/images/step-1.jpg?w=600&amp;h=400" width="600" height="400">
<img data-lazy-src="https://cdn.site.com/wp/chili-300x200.jpg" src="data:image/gif;base64,R0lG">
<img src="https://cdn.site.com/tiny.jpg" width="40" height="40">
<img src="https://cdn.site.com/spinner.gif">
</body></html>`;

test('extractPageImages: recipe JSON-LD first, then meta, then content images', () => {
  const got = extractPageImages(PAGE, 'https://site.com/recipes/chili/');
  assert.deepEqual(got, [
    'https://cdn.site.com/wp/chili.jpg',
    'https://cdn.site.com/wp/chili-square.jpg',
    'https://cdn.site.com/wp/chili-video.jpg',
    'https://cdn.site.com/wp/chili-twitter.jpg',
    'https://site.com/images/step-1.jpg?w=600&h=400',
  ]);
});

test('extractPageImages: nothing on an empty page', () => {
  assert.deepEqual(extractPageImages('', 'https://x.com'), []);
  assert.deepEqual(extractPageImages('<html></html>', 'https://x.com'), []);
});

test('dedupeImages collapses WordPress size variants and caps the list', () => {
  assert.deepEqual(dedupeImages(['https://a.com/p-150x150.jpg', 'https://a.com/p.jpg']), ['https://a.com/p-150x150.jpg']);
  const many = Array.from({ length: 30 }, (_, i) => `https://a.com/${i}.jpg`);
  assert.equal(dedupeImages(many).length, 12);
});

test('instagramEmbedImages reads the embed image and JSON display_url', () => {
  const html = `<img class="EmbeddedMediaImage" alt="x" src="https://scontent.cdninstagram.com/v/a.jpg?stp=1&amp;_nc=2">
    <script>{"display_url":"https:\\/\\/scontent.cdninstagram.com\\/v\\/b.jpg"}</script>`;
  assert.deepEqual(instagramEmbedImages(html), [
    'https://scontent.cdninstagram.com/v/a.jpg?stp=1&_nc=2',
    'https://scontent.cdninstagram.com/v/b.jpg',
  ]);
});

test('youtubeId / sourceKind', () => {
  assert.equal(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3'), 'dQw4w9WgXcQ');
  assert.equal(youtubeId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(youtubeId('https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(sourceKind('https://www.tiktok.com/@a/video/1'), 'tiktok');
  assert.equal(sourceKind('https://www.instagram.com/reel/ABC/'), 'instagram');
  assert.equal(sourceKind('https://youtu.be/dQw4w9WgXcQ'), 'youtube');
  assert.equal(sourceKind('https://site.com/chili'), 'page');
});

test('isProxyableImageUrl refuses private and non-http targets', () => {
  assert.equal(isProxyableImageUrl('https://cdn.site.com/a.jpg'), true);
  for (const bad of [
    'http://localhost/a.jpg', 'http://127.0.0.1/a.jpg', 'http://10.1.2.3/a.jpg', 'http://192.168.0.1/a.jpg',
    'http://172.20.0.1/a.jpg', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/a.jpg',
    'http://2130706433/a.jpg', 'file:///etc/passwd', 'ftp://a.com/a.jpg', 'http://user:pw@a.com/a.jpg', 'not a url',
  ]) assert.equal(isProxyableImageUrl(bad), false, bad);
});

test('proxyImageType serves raster photos only', () => {
  assert.equal(proxyImageType('image/jpeg; charset=binary'), 'image/jpeg');
  assert.equal(proxyImageType('image/jpg'), 'image/jpeg');
  assert.equal(proxyImageType('image/webp'), 'image/webp');
  assert.equal(proxyImageType('image/svg+xml'), '');
  assert.equal(proxyImageType('text/html'), '');
  assert.equal(proxyImageType(''), '');
});

const jsonRes = body => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
const htmlRes = html => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => html });

test('findSourceImages: TikTok cover from oEmbed + tikwm, then the page og:image', async () => {
  const fetchImpl = async url => {
    if (url.startsWith('https://www.tiktok.com/oembed')) return jsonRes({ thumbnail_url: 'https://p16.tiktokcdn.com/cover.jpeg' });
    if (url.startsWith('https://tikwm.com/')) return jsonRes({ data: { cover: 'https://tikwm.com/cover2.jpeg', images: [] } });
    return htmlRes('<meta property="og:image" content="https://p16.tiktokcdn.com/og.jpeg">');
  };
  assert.deepEqual(await findSourceImages('https://www.tiktok.com/@chef/video/123', { fetchImpl }), [
    'https://p16.tiktokcdn.com/cover.jpeg', 'https://tikwm.com/cover2.jpeg', 'https://p16.tiktokcdn.com/og.jpeg',
  ]);
});

test('findSourceImages: TikTok photo post lists its slides', async () => {
  const fetchImpl = async url => {
    if (url.startsWith('https://tikwm.com/')) return jsonRes({ data: { cover: 'https://t.com/c.jpeg', images: ['https://t.com/1.jpeg', 'https://t.com/2.jpeg'] } });
    return { ok: false, status: 404, headers: { get: () => null } };
  };
  assert.deepEqual(await findSourceImages('https://www.tiktok.com/@chef/photo/9', { fetchImpl }), [
    'https://t.com/c.jpeg', 'https://t.com/1.jpeg', 'https://t.com/2.jpeg',
  ]);
});

test('findSourceImages: YouTube thumbnails without fetching', async () => {
  const fetchImpl = async () => { throw new Error('should not fetch'); };
  assert.deepEqual(await findSourceImages('https://youtu.be/dQw4w9WgXcQ', { fetchImpl }), [
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg', 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
  ]);
});

test('findSourceImages: an unreachable page offers nothing, without throwing', async () => {
  const fetchImpl = async () => { throw new Error('network down'); };
  assert.deepEqual(await findSourceImages('https://site.com/chili', { fetchImpl }), []);
});
