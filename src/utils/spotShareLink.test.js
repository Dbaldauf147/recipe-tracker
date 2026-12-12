import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spotShareToken, spotMapsUrl, spotWebsiteUrl, spotCategoryList } from './spotShareLink.js';

test('reads the token from ?spot=', () => {
  assert.equal(spotShareToken('?spot=Ab12Cd34Ef'), 'Ab12Cd34Ef');
  assert.equal(spotShareToken('?spot=Ab12Cd34Ef.'), 'Ab12Cd34Ef');
  assert.equal(spotShareToken('?spot=Ab12Cd34Ef**'), 'Ab12Cd34Ef');
  assert.equal(spotShareToken('?share=Ab12Cd34Ef'), null);
  assert.equal(spotShareToken(''), null);
  assert.equal(spotShareToken('?spot=<script>'), '');
});

test('maps link prefers a saved Google Maps link', () => {
  assert.equal(spotMapsUrl({ name: 'X', url: 'https://maps.app.goo.gl/abc' }), 'https://maps.app.goo.gl/abc');
  assert.equal(
    spotMapsUrl({ name: "Joe's", address: '1 Main St' }),
    `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent("Joe's, 1 Main St")}`,
  );
  assert.match(spotMapsUrl({ name: 'X', lat: 30.26, lng: -97.74 }), /query=30\.26%2C-97\.74$/);
  assert.match(spotMapsUrl({ name: 'X', locations: ['Soho'] }), /query=X%2C%20Soho$/);
  assert.equal(spotMapsUrl({}), '');
});

test('website link skips maps links and non-web schemes', () => {
  assert.equal(spotWebsiteUrl({ url: 'instagram.com/joes' }), 'https://instagram.com/joes');
  assert.equal(spotWebsiteUrl({ url: 'https://maps.app.goo.gl/abc' }), '');
  assert.equal(spotWebsiteUrl({ url: 'javascript:alert(1)' }), '');
});

test('categories merge the legacy field without duplicates', () => {
  assert.deepEqual(spotCategoryList({ cuisines: ['Sushi', ' '], categories: ['sushi', 'Bar'] }), ['Sushi', 'Bar']);
});
