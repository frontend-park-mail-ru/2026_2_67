import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';

test('known zero stock prevents adding or increasing from a catalog card', async () => {
  const dom = new JSDOM('<div></div>', { url: 'http://localhost/' });
  globalThis.Handlebars = Handlebars;
  globalThis.fetch = async (url) => new Response(readFileSync(new URL(url), 'utf8'));
  const { loadTemplates } = await import('../public/js/templates/templates.ts');
  await loadTemplates();
  const { createProductCard } = await import('../public/js/components/product-card/product-card.ts');
  const product = { id: 8, title: 'Tea', price: '1500', images: [], rating: 0, reviewsCount: 0, availableCount: 0 };
  const container = dom.window.document.querySelector('div');
  container.innerHTML = createProductCard(product, true);
  assert.equal(container.querySelector('.product-card__add-to-cart'), null);
  assert.match(container.textContent, /Нет в наличии/);
  container.innerHTML = createProductCard(product, true, 1);
  assert.equal(container.querySelector('.product-card__increase').disabled, true);
  container.innerHTML = createProductCard({ ...product, availableCount: 2 }, true);
  assert.equal(container.querySelector('.product-card__add-to-cart').disabled, false);
  dom.window.close();
});
