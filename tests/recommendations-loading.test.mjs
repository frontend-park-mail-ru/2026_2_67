import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/recommendations' });
for (const name of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'Element', 'Node', 'localStorage', 'sessionStorage']) globalThis[name] = dom.window[name];
globalThis.Handlebars = Handlebars;
let resolveFeed;
const paths = [];
globalThis.fetch = async (url) => {
  if (String(url).startsWith('file:')) return new Response(readFileSync(new URL(url), 'utf8'));
  paths.push(String(url));
  return new Promise((resolve) => { resolveFeed = resolve; });
};
const { loadTemplates } = await import('../public/js/templates/templates.ts');
const { renderRecommendationsPage } = await import('../public/js/components/recommendations/recommendations.ts');
await loadTemplates();
const app = document.querySelector('#app');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const products = Array.from({ length: 20 }, (_, id) => ({ id: id + 1, name: `Product ${id}`,
  sellerName: 'Seller', pictureUrls: [], priceResult: 100, rating: 4, reviewsCount: 1 }));

test('initial skeletons are inert, replaced once, and not recreated during pagination', async () => {
  renderRecommendationsPage(app);
  assert.equal(app.querySelectorAll('[data-rec-skeleton]').length, 20);
  assert.equal(app.querySelectorAll('[data-product-card]').length, 0);
  assert.ok([...app.querySelectorAll('[data-rec-skeleton]')].every((card) => card.inert && card.getAttribute('aria-hidden') === 'true'));
  resolveFeed(Response.json({ products, nextCursor: 'next' }));
  await tick();
  assert.equal(app.querySelectorAll('[data-rec-skeleton]').length, 0);
  assert.equal(app.querySelectorAll('[data-product-card]').length, 20);
  app.querySelector('.recommendations__more').click();
  assert.equal(app.querySelectorAll('[data-product-card]').length, 20);
  assert.equal(app.querySelectorAll('[data-rec-skeleton]').length, 0);
  assert.match(paths.at(-1), /cursor=next/);
  resolveFeed(Response.json({ products: products.map((p) => ({ ...p, id: p.id + 20 })), nextCursor: '' }));
  await tick();
  assert.equal(app.querySelectorAll('[data-product-card]').length, 40);
});

for (const failure of [false, true]) {
  test(failure ? 'error clears skeletons and allows retry' : 'empty response clears skeletons and shows a message', async () => {
    renderRecommendationsPage(app);
    resolveFeed(failure ? new Response(null, { status: 503 }) : Response.json({ products: [], nextCursor: '' }));
    await tick();
    assert.equal(app.querySelectorAll('[data-rec-skeleton]').length, 0);
    assert.equal(app.querySelector('.recommendations__feed').getAttribute('aria-busy'), 'false');
    assert.match(app.querySelector('.recommendations__page > [role=status]').textContent, failure ? /недоступны/ : /пока нет/);
    assert.equal(app.querySelector('.recommendations__more').disabled, false);
    if (failure) {
      assert.equal(app.querySelector('.recommendations__more').hidden, false);
      app.querySelector('.recommendations__more').click();
      resolveFeed(Response.json({ products, nextCursor: '' }));
      await tick();
      assert.equal(app.querySelectorAll('[data-product-card]').length, 20);
    }
  });
}
