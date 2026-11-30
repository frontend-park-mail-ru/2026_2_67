import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost:8081/catalog?category=Books' });
for (const name of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'Element', 'Node', 'localStorage', 'sessionStorage']) globalThis[name] = dom.window[name];
globalThis.Handlebars = Handlebars;
const { productUrl } = await import('../public/js/shared/product-url.ts');
Handlebars.registerHelper('productUrl', productUrl);
const { loadTemplates } = await import('../public/js/templates/templates.ts');
const { renderCatalogPage } = await import('../public/js/pages/catalog/catalog.ts');
const app = document.querySelector('#app');
const requests = [];
const product = { id: 1, name: 'Book', pictureUrls: ['/book.png'], price: 1000, discount: 20,
  priceResult: 800, rating: 5, reviewsCount: 1 };
let productMax = 1980;
globalThis.fetch = async (url) => {
  const path = String(url);
  if (path.startsWith('file:')) return new Response(readFileSync(new URL(path), 'utf8'));
  requests.push(path);
  if (path.startsWith('/api/v1/sellers')) return Response.json({ sellers: Array.from({ length: 9 }, (_, i) => ({ id: i + 1, name: `Seller ${i + 1}` })) });
  if (path.startsWith('/api/v1/categories')) {
    const query = new URL(path, 'http://localhost').searchParams.get('query');
    const names = query === 'water' ? ['Water', 'Drinks'] : Array.from({ length: 8 }, (_, i) => `Category ${i + 1}`);
    return Response.json({ categories: names.map((category, i) => ({ id: i + 1, category })) });
  }
  return Response.json({ products: [product], nextCursor: '',
    priceResultMin: 100, priceResultMax: path.includes('priceMin=') ? 900 : productMax });
};
await loadTemplates();
const tick = () => new Promise((resolve) => setImmediate(resolve));
test.beforeEach(() => { window.history.replaceState({}, '', '/?category=Books'); productMax = 1980; });

test('home catalog has no filters or category sorting', async () => {
  window.history.replaceState({}, '', '/?priceMin=100000&priceMax=200000');
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[data-catalog-filters]'), null);
  assert.equal(app.querySelector('.catalog-page__sort'), null);
  assert.equal(app.querySelectorAll('.product-card').length, 1);
  assert.equal(new URL(requests.at(-1), 'http://localhost').searchParams.has('priceMin'), false);
});

test('catalog filters send rubles, retain selections when collapsed, and reset', async () => {
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  assert.equal(app.querySelector('[data-price-min-range]').min, '100');
  assert.equal(app.querySelector('[data-price-max-range]').max, '1980');
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 6);
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 9);
  const last = app.querySelectorAll('[data-sellers] input')[8];
  last.checked = true;
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(last.checked, true);
  form.elements.namedItem('priceMin').value = '120';
  form.elements.namedItem('priceMin').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(app.querySelector('[data-price-min-range]').value, '120');
  app.querySelector('[data-price-min-range]').value = '120';
  app.querySelector('[data-price-min-range]').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(form.elements.namedItem('priceMin').value, '120');
  form.elements.namedItem('priceMin').value = '120';
  form.elements.namedItem('priceMax').value = '900';
  const layout = app.querySelector('.catalog-page__layout');
  const header = app.querySelector('.site-header');
  const card = app.querySelector('.product-card');
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(app.querySelector('.product-card'), card);
  assert.equal(app.querySelector('.catalog-page__layout'), layout);
  assert.equal(app.querySelector('.site-header'), header);
  await tick();
  const filtered = new URL(requests.at(-1), 'http://localhost');
  assert.equal(filtered.searchParams.get('priceMin'), '120');
  assert.equal(filtered.searchParams.get('priceMax'), '900');
  assert.equal(filtered.searchParams.get('seller'), 'Seller 9');
  assert.equal(app.querySelector('[data-price-max-range]').max, '1980');
  assert.match(app.querySelector('[data-product-count]').textContent, /Показано 1 товар/);
  assert.match(window.location.search, /priceMin=120/);
  assert.ok(app.querySelector('.catalog-page__sort'));
  form.reset();
  assert.equal(app.querySelector('.catalog-page__layout'), layout);
  assert.equal(app.querySelector('.site-header'), header);
  await tick();
  assert.equal(new URL(requests.at(-1), 'http://localhost').searchParams.has('priceMin'), false);
  assert.equal(new URL(window.location.href).searchParams.get('category'), 'Books');
  assert.equal(new URL(window.location.href).searchParams.has('priceMin'), false);
  assert.equal(app.querySelector('[data-price-max-range]').max, '1980');
  assert.equal(last.checked, false);
});

test('invalid prices stay in the form and never reach the API', async () => {
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  const before = requests.length;
  form.elements.namedItem('priceMin').value = '18930';
  form.elements.namedItem('priceMin').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  form.elements.namedItem('priceMax').value = '1980';
  form.elements.namedItem('priceMax').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.match(app.querySelector('[data-price-error]').textContent, /не может превышать/);
  assert.equal(requests.length, before);
  assert.equal(form.elements.namedItem('priceMin').value, '18930');
  assert.ok(Number(app.querySelector('[data-price-min-range]').value) <= Number(app.querySelector('[data-price-max-range]').value));
});

test('category change recalculates the unfiltered price scale', async () => {
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[data-price-max-range]').max, '1980');
  productMax = 279999;
  window.history.replaceState({}, '', '/?category=Furniture');
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[data-price-max-range]').max, '279999');
});

test('search without category keeps filters, sorting, query and unfiltered bounds', async () => {
  requests.length = 0;
  window.history.replaceState({}, '', '/?query=Book&priceMin=20&seller=Seller+9');
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  assert.ok(form);
  assert.ok(app.querySelector('.catalog-page__layout--category'));
  assert.equal(form.elements.namedItem('priceMin').value, '20');
  assert.equal(app.querySelector('[data-price-max-range]').max, '1980');
  assert.equal(form.querySelectorAll('input[type="range"]').length, 4);
  assert.equal(form.querySelector('input[value="Seller 9"]').checked, true);
  const paths = requests.map((path) => new URL(path, 'http://localhost'));
  for (const url of paths) {
    assert.equal(url.searchParams.get('query'), 'Book');
    assert.equal(url.searchParams.has('category'), false);
  }
  assert.ok(paths.some((url) => url.pathname.endsWith('/sellers')));
  assert.equal(form.querySelectorAll('[data-sellers] input').length, 9);
  assert.equal(form.querySelector('[data-sellers] input[value="Seller 9"]').checked, true);
  assert.deepEqual([...form.querySelectorAll('[data-sellers] label:not([hidden]) input')].map((input) => input.value), ['Seller 9']);
  assert.ok(paths.some((url) => url.pathname.includes('/categories/') && url.searchParams.get('query') === 'Book'));
  assert.ok(paths.some((url) => url.pathname.endsWith('/products') && url.searchParams.get('limit') === '1'
    && !url.searchParams.has('priceMin') && !url.searchParams.has('seller')));
  app.querySelector('[data-sort-by="asc-price"]').click();
  await tick();
  assert.equal(new URL(requests.at(-1), 'http://localhost').searchParams.get('sortBy'), 'asc-price');
  assert.equal(new URL(window.location.href).searchParams.get('sortBy'), 'asc-price');
  form.reset();
  await tick();
  const reset = new URL(requests.at(-1), 'http://localhost');
  assert.equal(reset.searchParams.get('query'), 'Book');
  assert.equal(reset.searchParams.has('seller'), false);
  assert.equal(reset.searchParams.has('priceMin'), false);
  assert.equal(new URL(window.location.href).searchParams.get('query'), 'Book');
});

test('search inside category keeps category in product and seller requests', async () => {
  requests.length = 0;
  window.history.replaceState({}, '', '/?category=Books&query=Book');
  renderCatalogPage(app);
  await tick();
  assert.ok(app.querySelector('[data-catalog-filters]'));
  assert.ok(requests.filter((path) => path.includes('/products') || path.includes('/sellers'))
    .every((path) => new URL(path, 'http://localhost').searchParams.get('category') === 'Books'));
});

test('query shows only backend categories and reveals more after six', async () => {
  window.history.replaceState({}, '', '/?query=water');
  renderCatalogPage(app);
  await tick();
  assert.deepEqual([...app.querySelectorAll('[data-filter-categories] input')].map((input) => input.value), ['Water', 'Drinks']);
  assert.equal(app.querySelector('[data-category-toggle]').hidden, true);

  window.history.replaceState({}, '', '/?query=Book');
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 6);
  app.querySelector('[data-category-toggle]').click();
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 8);
  app.querySelector('[data-filter-categories] input[value="Category 3"]').click();
  app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.equal(new URL(window.location.href).searchParams.get('category'), 'Category 3');
  assert.deepEqual([...app.querySelectorAll('[data-filter-categories] label:not([hidden]) input')].map((input) => input.value), ['Category 3']);
  app.querySelector('[data-category-toggle]').click();
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 8);
});

test('multiple applied sellers stay visible while other sellers move under more', async () => {
  window.history.replaceState({}, '', '/?query=Book');
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 6);
  app.querySelector('[data-seller-toggle]').click();
  form.querySelector('[data-sellers] input[value="Seller 2"]').click();
  form.querySelector('[data-sellers] input[value="Seller 8"]').click();
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.deepEqual([...form.querySelectorAll('[data-sellers] label:not([hidden]) input')].map((input) => input.value), ['Seller 2', 'Seller 8']);
  assert.equal(app.querySelector('[data-seller-toggle]').textContent, 'Показать ещё');
  assert.deepEqual(new URL(window.location.href).searchParams.getAll('seller'), ['Seller 2', 'Seller 8']);
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 9);
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 2);
});

test('category and seller entry show one option and put alternatives under more', async () => {
  window.history.replaceState({}, '', '/?category=Books');
  requests.length = 0;
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 1);
  assert.equal(app.querySelector('[data-filter-categories] input').value, 'Books');
  assert.equal(app.querySelector('[data-category-toggle]').hidden, false);
  assert.equal(app.querySelectorAll('[data-filter-categories] input').length, 9);
  app.querySelector('[data-category-toggle]').click();
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 9);
  const newCategory = app.querySelector('[data-filter-categories] input[value="Category 2"]');
  newCategory.click();
  assert.equal(app.querySelector('[data-filter-categories] input[value="Books"]').checked, false);
  app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.equal(new URL(window.location.href).searchParams.get('category'), 'Category 2');
  assert.equal(app.querySelector('h1').textContent, 'Category 2');
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 1);

  window.history.replaceState({}, '', '/?seller=Seller+9');
  requests.length = 0;
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 1);
  assert.equal(app.querySelector('[data-sellers] input').value, 'Seller 9');
  assert.equal(app.querySelector('[data-seller-toggle]').hidden, false);
  assert.ok(requests.some((path) => path.startsWith('/api/v1/sellers')));
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 9);
  app.querySelector('[data-sellers] input[value="Seller 2"]').click();
  assert.equal(app.querySelector('[data-sellers] input[value="Seller 9"]').checked, true);
  app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.deepEqual(new URL(window.location.href).searchParams.getAll('seller'), ['Seller 9', 'Seller 2']);
  assert.equal(app.querySelector('h1').textContent, 'Товары продавца: Seller 9, Seller 2');
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 2);
});

test('seller selections survive reload, sorting, search and infinite loading; uncheck and reset clear them', async () => {
  const originalFetch = globalThis.fetch;
  const originalObserver = globalThis.IntersectionObserver;
  let observer;
  globalThis.IntersectionObserver = class {
    constructor(callback) { observer = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.fetch = (url, options) => {
    if (String(url).startsWith('/api/v1/products')) {
      requests.push(String(url));
      const next = new URL(url, window.location.origin).searchParams.has('cursor');
      return Promise.resolve(Response.json({ products: [{ ...product, id: next ? 2 : 1 }], nextCursor: next ? '' : 'next', priceResultMin: 100, priceResultMax: 1980 }));
    }
    return originalFetch(url, options);
  };
  const selected = () => [...app.querySelectorAll('[name=seller]:checked')].map(input => input.value);
  try {
    window.history.replaceState({}, '', '/?seller=Seller+2&seller=Missing&seller=Seller+8');
    renderCatalogPage(app);
    await tick();
    assert.deepEqual(selected(), ['Seller 2', 'Missing', 'Seller 8']);
    assert.ok([...app.querySelectorAll('[name=seller]')].every(input => input.type === 'checkbox'));
    assert.ok([...app.querySelectorAll('[name=category]')].every(input => input.type === 'radio'));
    renderCatalogPage(app);
    await tick();
    assert.deepEqual(selected(), ['Seller 2', 'Missing', 'Seller 8']);
    app.querySelector('[data-sort-by="asc-price"]').click();
    await tick();
    assert.deepEqual(new URL(requests.at(-1), window.location.origin).searchParams.getAll('seller'), selected());
    const url = new URL(window.location.href);
    url.searchParams.set('query', 'Book');
    window.history.replaceState({}, '', url);
    renderCatalogPage(app);
    await tick();
    observer([{ isIntersecting: true }]);
    await tick();
    const params = new URL(requests.at(-1), window.location.origin).searchParams;
    assert.equal(params.get('cursor'), 'next');
    assert.equal(params.get('query'), 'Book');
    assert.equal(params.get('sortBy'), 'asc-price');
    assert.deepEqual(params.getAll('seller'), ['Seller 2', 'Missing', 'Seller 8']);
    app.querySelector('[name=seller][value="Missing"]').click();
    app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    assert.deepEqual(new URL(window.location.href).searchParams.getAll('seller'), ['Seller 2', 'Seller 8']);
    app.querySelector('[data-catalog-filters]').reset();
    await tick();
    assert.deepEqual(selected(), []);
    assert.deepEqual(new URL(window.location.href).searchParams.getAll('seller'), []);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.IntersectionObserver = originalObserver;
  }
});

test('price slider uses backend maximum above 300000', async () => {
  productMax = 720000;
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[data-price-min-range]').min, '100');
  assert.equal(app.querySelector('[data-price-max-range]').max, '720000');
});

test('discount card uses backend prices and plain card has no sale markup', async () => {
  renderCatalogPage(app);
  await tick();
  assert.match(app.querySelector('.product-card__discount').textContent, /-20%/);
  assert.match(app.querySelector('.product-card__old-price').textContent, /1\s?000/);
  product.discount = 0;
  product.priceResult = 1000;
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('.product-card__discount'), null);
  assert.equal(app.querySelector('.product-card__old-price'), null);
});

test('seller pagination skips duplicate IDs and stops on a repeated batch', async () => {
  const originalFetch = globalThis.fetch;
  const offsets = [];
  globalThis.fetch = async (url, options) => {
    const path = String(url);
    if (!path.startsWith('/api/v1/sellers')) return originalFetch(url, options);
    const offset = Number(new URL(path, 'http://localhost').searchParams.get('offset'));
    offsets.push(offset);
    if (offsets.length > 3) throw new Error('Pagination did not stop');
    const start = offset === 0 ? 1 : 16;
    return Response.json({
      sellers: Array.from({ length: 30 }, (_, index) => ({
        id: start + index, name: 'Seller ' + (start + index),
      })),
    });
  };
  try {
    renderCatalogPage(app);
    for (let attempt = 0; attempt < 10; attempt += 1) await tick();
    assert.deepEqual(offsets, [0, 30, 60]);
    const values = [...app.querySelectorAll('[data-sellers] input')].map(input => input.value);
    assert.equal(values.length, 45);
    assert.equal(new Set(values).size, 45);
    assert.ok(values.includes('Seller 45'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
