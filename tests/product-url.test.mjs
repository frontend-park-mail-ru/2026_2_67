import assert from 'node:assert/strict';
import test from 'node:test';
import { productRouteFromPath, productSlug, productUrl } from '../public/js/shared/product-url.ts';

test('product URLs transliterate real Cyrillic names', () => {
  const name = 'Сухой корм для кошек';
  assert.equal(productSlug(name), 'suhoy-korm-dlya-koshek');
  assert.equal(productUrl(28, name), '/products/28/suhoy-korm-dlya-koshek');
  assert.deepEqual(productRouteFromPath(productUrl(28, name)), { id: 28, slug: 'suhoy-korm-dlya-koshek' });
});

test('legacy ID-only links open a product and malformed routes do not', () => {
  assert.deepEqual(productRouteFromPath('/products/29'), { id: 29, slug: undefined });
  assert.equal(productRouteFromPath('/products/29/'), null);
  assert.equal(productRouteFromPath('/products/0/name'), null);
  assert.equal(productRouteFromPath('/products/28/name/extra'), null);
  assert.equal(productRouteFromPath('/products/9007199254740992/name'), null);
  assert.equal(productRouteFromPath('/products/01/name'), null);
});

test('a name without letters or digits still produces a route with a matching slug', () => {
  const name = '★';
  assert.deepEqual(productRouteFromPath(productUrl(29, name)), { id: 29, slug: productSlug(name) });
});
