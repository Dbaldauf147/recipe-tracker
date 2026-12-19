// Tests for amazonCart — shopping-list links → one Amazon add-to-cart URL.
// Run with `npm test`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildAmazonCartUrl, extractAsin, MAX_CART_LINES, planAmazonCart } from './amazonCart.js';

describe('extractAsin', () => {
  it('reads the common Amazon product URL shapes', () => {
    assert.equal(extractAsin('https://www.amazon.com/365-Everyday-Value-Organic-Milk/dp/B074H5QZQK/ref=sr_1_1?x=1'), 'B074H5QZQK');
    assert.equal(extractAsin('https://www.amazon.com/dp/b074h5qzqk'), 'B074H5QZQK');
    assert.equal(extractAsin('https://www.amazon.com/gp/product/B074H5QZQK?almBrandId=abc'), 'B074H5QZQK');
    assert.equal(extractAsin('https://www.amazon.com/gp/aw/d/B074H5QZQK'), 'B074H5QZQK');
    assert.equal(extractAsin('amazon.com/dp/B074H5QZQK'), 'B074H5QZQK');
    assert.equal(extractAsin('https://www.amazon.com/something?asin=B074H5QZQK'), 'B074H5QZQK');
  });

  it('reads the ASIN off the end of a Whole Foods product slug', () => {
    assert.equal(
      extractAsin('https://www.wholefoodsmarket.com/product/365-by-whole-foods-market-organic-whole-milk-b074h5qzqk'),
      'B074H5QZQK',
    );
  });

  it('accepts a bare ASIN', () => {
    assert.equal(extractAsin(' B074H5QZQK '), 'B074H5QZQK');
  });

  it('rejects everything else', () => {
    assert.equal(extractAsin(''), null);
    assert.equal(extractAsin(undefined), null);
    assert.equal(extractAsin('https://www.traderjoes.com/home/products/pdp/milk-074650'), null);
    assert.equal(extractAsin('https://a.co/d/abc1234'), null);
    assert.equal(extractAsin('https://www.amazon.com/s?k=milk'), null);
    assert.equal(extractAsin('https://www.wholefoodsmarket.com/product/organic-strawberries'), null);
    assert.equal(extractAsin('https://notamazon.com/dp/B074H5QZQK'), null);
    assert.equal(extractAsin('STRAWBERRY'), null);
  });
});

describe('buildAmazonCartUrl', () => {
  it('numbers ASIN/Quantity pairs from 1', () => {
    assert.equal(
      buildAmazonCartUrl([{ asin: 'B000000001', quantity: 2 }, { asin: 'B000000002', quantity: 1 }]),
      'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B000000001&Quantity.1=2&ASIN.2=B000000002&Quantity.2=1',
    );
  });

  it('returns null for an empty cart', () => {
    assert.equal(buildAmazonCartUrl([]), null);
  });

  it('caps the number of lines', () => {
    const lines = Array.from({ length: MAX_CART_LINES + 5 }, (_, i) => ({
      asin: `B${String(i).padStart(9, '0')}`, quantity: 1,
    }));
    const url = buildAmazonCartUrl(lines);
    assert.ok(url.includes(`ASIN.${MAX_CART_LINES}=`));
    assert.ok(!url.includes(`ASIN.${MAX_CART_LINES + 1}=`));
  });
});

describe('planAmazonCart', () => {
  it('splits linked items from missing ones and merges duplicate products', () => {
    const plan = planAmazonCart([
      { name: 'Milk', link: 'https://www.amazon.com/dp/B074H5QZQK' },
      { name: 'Whole milk', link: 'https://www.amazon.com/gp/product/B074H5QZQK' },
      { name: 'Eggs', link: 'https://www.amazon.com/dp/B07FBXPFSF', quantity: 2 },
      { name: 'Scallions', link: '' },
      { name: 'Coffee', link: 'https://www.traderjoes.com/coffee' },
    ]);
    assert.deepEqual(plan.lines, [
      { asin: 'B074H5QZQK', quantity: 2, names: ['Milk', 'Whole milk'] },
      { asin: 'B07FBXPFSF', quantity: 2, names: ['Eggs'] },
    ]);
    assert.deepEqual(plan.missing, ['Scallions', 'Coffee']);
    assert.equal(
      plan.url,
      'https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=B074H5QZQK&Quantity.1=2&ASIN.2=B07FBXPFSF&Quantity.2=2',
    );
  });

  it('has no URL when nothing is linked', () => {
    assert.equal(planAmazonCart([{ name: 'Salt', link: '' }]).url, null);
  });
});
