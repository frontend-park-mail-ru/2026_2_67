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
const { renderCategories } = await import('../public/js/components/categories/categories.ts');
const app = document.querySelector('#app');
const requests = [];
const product = { id: 1, name: 'Book', pictureUrls: ['/book.png'], price: 1000, discount: 20,
  priceResult: 800, rating: 5, reviewsCount: 1 };
let productMax = 1980;
globalThis.fetch = async (url) => {
  const path = String(url);
  if (path.startsWith('file:')) return new Response(readFileSync(new URL(path), 'utf8'));
  if (path.startsWith('/api/v1/products/recommendations')) return Response.json({ products: [] });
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

test('sorting announces refresh, retains cards and ignores a late superseded response', async () => {
  window.history.replaceState({}, '', '/?category=Books');
  renderCatalogPage(app);
  await tick();
  const originalFetch = globalThis.fetch;
  const pending = [];
  globalThis.fetch = (url, options) => String(url).startsWith('/api/v1/products')
    ? new Promise((resolve) => pending.push(resolve)) : originalFetch(url, options);
  try {
    app.querySelector('[data-sort-by="asc-price"]').click();
    assert.match(app.querySelector('[data-product-count]').textContent, /Обновление/);
    assert.equal(app.querySelectorAll('[data-product-card]').length, 1);
    app.querySelector('[data-sort-by="desc-price"]').click();
    pending[1](Response.json({ products: [{ ...product, id: 3 }], nextCursor: '' }));
    await tick();
    pending[0](Response.json({ products: [{ ...product, id: 2 }], nextCursor: '' }));
    await tick();
    assert.equal(app.querySelector('[data-product-id]').dataset.productId, '3');
  } finally {
    globalThis.fetch = originalFetch;
    app.replaceChildren();
  }
});
test.beforeEach(() => { window.history.replaceState({}, '', '/?category=Books'); productMax = 1980; });

test('mobile checkboxes update results without closing the panel or requiring Apply', async () => {
  window.matchMedia = () => ({ matches: true });
  try {
    renderCatalogPage(app);
    await tick();
    const form = app.querySelector('[data-catalog-filters]');
    const option = form.querySelector('input[name="category"]:not(:checked)');
    assert.ok(option);
    const before = requests.length;
    const mobileButton = app.querySelector('[data-mobile-filters]');
    mobileButton.click();
    option.click();
    await tick();
    assert.equal(mobileButton.getAttribute('aria-expanded'), 'true');
    assert.equal(new URL(window.location.href).searchParams.getAll('category').includes(option.value), true);
    assert.ok(requests.length > before);
    const afterUpdate = requests.length;
    app.querySelector('[data-close-filters]').click();
    assert.equal(mobileButton.getAttribute('aria-expanded'), 'false');
    assert.equal(new URL(window.location.href).searchParams.getAll('category').includes(option.value), true);
    assert.equal(requests.length, afterUpdate);
  } finally {
    delete window.matchMedia;
  }
});

test('mobile numeric filters update on input, and Apply or closing flushes pending input', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  window.matchMedia = () => ({ matches: true });
  try {
    renderCatalogPage(app);
    await tick();
    const mobileButton = app.querySelector('[data-mobile-filters]');
    const form = app.querySelector('[data-catalog-filters]');
    const price = form.elements.namedItem('priceMax');
    const rating = form.elements.namedItem('ratingMin');
    mobileButton.click();

    price.value = '1200';
    price.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    t.mock.timers.tick(399);
    assert.equal(new URL(window.location.href).searchParams.has('priceMax'), false);
    t.mock.timers.tick(1);
    await tick();
    assert.equal(new URL(window.location.href).searchParams.get('priceMax'), '1200');
    assert.equal(mobileButton.getAttribute('aria-expanded'), 'true');

    rating.value = '3';
    rating.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    form.querySelector('[type=submit]').click();
    await tick();
    assert.equal(new URL(window.location.href).searchParams.get('ratingMin'), '3');
    assert.equal(mobileButton.getAttribute('aria-expanded'), 'false');

    mobileButton.click();
    price.value = '1300';
    price.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    app.querySelector('[data-close-filters]').click();
    await tick();
    assert.equal(new URL(window.location.href).searchParams.get('priceMax'), '1300');
    assert.equal(mobileButton.getAttribute('aria-expanded'), 'false');
    const before = requests.length;
    t.mock.timers.tick(400);
    await tick();
    assert.equal(requests.length, before);
  } finally {
    app.replaceChildren();
    delete window.matchMedia;
  }
});

test('home catalog has no filters or category sorting', async () => {
  window.history.replaceState({}, '', '/?priceMin=100000&priceMax=200000');
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[data-catalog-filters]'), null);
  assert.equal(app.querySelector('.catalog-page__sort'), null);
  assert.equal(app.querySelectorAll('.product-card').length, 1);
  assert.equal(new URL(requests.at(-1), 'http://localhost').searchParams.has('priceMin'), false);
});

for (const [sort, expected] of [
  ['asc-price', [2, 1, 3]],
  ['desc-price', [3, 1, 2]],
]) {
  test(`${sort} sorts displayed sale prices across loaded pages`, async () => {
    const originalFetch = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (url, options) => {
      const path = String(url);
      if (!path.startsWith('/api/v1/products')) return originalFetch(url, options);
      const params = new URL(path, 'http://localhost').searchParams;
      seen.push(params);
      return Response.json({
        products: params.has('cursor')
          ? [{ ...product, id: 3, name: 'Expensive', price: 12000, priceResult: 10000 }]
          : [{ ...product, id: 1, name: 'Middle', price: 9000, priceResult: 8091 },
            { ...product, id: 2, name: 'Cheap', price: 4990, priceResult: 4740.5 }],
        nextCursor: params.has('cursor') ? '' : 'next-page',
        priceResultMin: 4740.5, priceResultMax: 10000,
      });
    };
    try {
      window.history.replaceState({}, '', '/?category=Books&query=Book&priceMin=100&ratingMin=3');
      renderCatalogPage(app);
      await tick();
      app.querySelector(`[data-sort-by="${sort}"]`).click();
      await tick();
      const ids = () => [...app.querySelectorAll('.catalog-page__grid [data-product-card]')]
        .map((card) => Number(card.closest('[data-product-id]')?.dataset.productId ?? card.dataset.productId));
      assert.deepEqual(ids(), expected.filter((id) => id !== 3));
      app.querySelector('.catalog-page__load-more-wrap button').click();
      await tick();
      assert.deepEqual(ids(), expected);
      assert.equal(seen.at(-1).get('sortBy'), sort);
      assert.equal(seen.at(-1).get('cursor'), 'next-page');
      assert.equal(seen.at(-1).get('query'), 'Book');
      assert.equal(seen.at(-1).get('priceMin'), '100');
      assert.equal(seen.at(-1).get('ratingMin'), '3');
      assert.equal(app.querySelector('[data-product-count]'), null);
      app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
      await tick();
      assert.equal(new URL(window.location.href).searchParams.get('sortBy'), sort);
      assert.deepEqual(ids(), expected);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}

test('catalog filters send rubles, retain selections when collapsed, and reset', async () => {
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  assert.equal(app.querySelector('[name="priceMax"]').placeholder, '1980');
  assert.equal(form.elements.namedItem('priceMin').placeholder, '100');
  assert.equal(form.elements.namedItem('priceMax').placeholder, '1980');
  assert.equal(form.elements.namedItem('ratingMin').placeholder, '0');
  assert.equal(form.elements.namedItem('ratingMax').placeholder, '5');
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 6);
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 9);
  const last = app.querySelectorAll('[data-sellers] input')[8];
  last.checked = true;
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(last.checked, true);
  form.elements.namedItem('priceMin').value = '120';
  form.elements.namedItem('priceMin').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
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
  const filtered = new URL(requests.findLast((path) => path.startsWith('/api/v1/products?') && !path.includes('limit=1')), 'http://localhost');
  assert.equal(filtered.searchParams.get('priceMin'), '120');
  assert.equal(filtered.searchParams.get('priceMax'), '900');
  assert.equal(filtered.searchParams.get('seller'), 'Seller 9');
  assert.equal(app.querySelector('[name="priceMax"]').placeholder, '1980');
  assert.equal(app.querySelector('[data-product-count]'), null);
  assert.match(window.location.search, /priceMin=120/);
  assert.ok(app.querySelector('.catalog-page__sort'));
  form.reset();
  assert.equal(app.querySelector('.catalog-page__layout'), layout);
  assert.equal(app.querySelector('.site-header'), header);
  await tick();
  assert.equal(new URL(requests.at(-1), 'http://localhost').searchParams.has('priceMin'), false);
  assert.equal(new URL(window.location.href).searchParams.has('category'), false);
  assert.equal(new URL(window.location.href).searchParams.has('priceMin'), false);
  assert.equal(app.querySelector('[name="priceMax"]').placeholder, '1980');
  assert.equal(last.checked, false);
});

for (const filter of ['category', 'seller']) {
  test(`header categories remain populated after clearing ${filter}`, async () => {
    window.history.replaceState({}, '', filter === 'category' ? '/?category=Books' : '/?seller=Seller+9');
    renderCatalogPage(app);
    await renderCategories(app);
    await tick();
    const header = app.querySelector('.site-header');
    assert.ok(header.querySelector('.site-header__categories [data-category]'));
    const form = app.querySelector('[data-catalog-filters]');
    form.querySelector(`input[name="${filter}"]:checked`).checked = false;
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    assert.equal(app.querySelector('.site-header'), header);
    assert.equal(new URL(window.location.href).searchParams.has(filter), false);
    assert.ok(app.querySelector('.site-header__categories [data-category]'));
  });
}

test('invalid prices preserve entered values and never reach the API', async () => {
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
  assert.equal(form.elements.namedItem('priceMax').value, '1980');
});

test('category change recalculates the unfiltered price scale', async () => {
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[name="priceMax"]').placeholder, '1980');
  productMax = 279999;
  window.history.replaceState({}, '', '/?category=Furniture');
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[name="priceMax"]').placeholder, '279999');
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
  assert.equal(app.querySelector('[name="priceMax"]').placeholder, '1980');
  assert.equal(form.querySelectorAll('input[type="range"]').length, 0);
  assert.equal(form.querySelector('input[value="Seller 9"]').checked, true);
  const paths = requests.map((path) => new URL(path, 'http://localhost'));
  for (const url of paths) {
    assert.equal(url.searchParams.get('query'), 'Book');
    assert.equal(url.searchParams.has('category'), false);
  }
  assert.ok(paths.some((url) => url.pathname.endsWith('/sellers')));
  assert.equal(form.querySelectorAll('[data-sellers] input').length, 9);
  assert.equal(form.querySelector('[data-sellers] input[value="Seller 9"]').checked, true);
  assert.deepEqual([...form.querySelectorAll('[data-sellers] label:not([hidden]) input')].map((input) => input.value), ['Seller 9', 'Seller 1', 'Seller 2', 'Seller 3', 'Seller 4', 'Seller 5']);
  assert.ok(paths.some((url) => url.pathname.includes('/categories/') && url.searchParams.get('query') === 'Book'));
  assert.ok(paths.some((url) => url.pathname.endsWith('/products') && url.searchParams.get('limit') === '1'
    && !url.searchParams.has('priceMin') && url.searchParams.get('seller') === 'Seller 9'));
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
  assert.equal(app.querySelector('[data-category-toggle]').textContent, 'Скрыть');
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 8);
  app.querySelector('[data-category-toggle]').click();
  assert.deepEqual([...app.querySelectorAll('[data-filter-categories] label:not([hidden]) input')].map((input) => input.value), Array.from({ length: 6 }, (_, index) => `Category ${index + 1}`));
  app.querySelector('[data-category-toggle]').click();
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 8);
});

test('applied sellers stay visible while other sellers move under more', async () => {
  window.history.replaceState({}, '', '/?query=Book');
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 6);
  app.querySelector('[data-seller-toggle]').click();
  form.querySelector('[data-sellers] input[value="Seller 2"]').click();
  form.querySelector('[data-sellers] input[value="Seller 8"]').click();
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 9);
  assert.equal(app.querySelector('[data-seller-toggle]').textContent, 'Скрыть');
  app.querySelector('[data-seller-toggle]').click();
  assert.deepEqual([...form.querySelectorAll('[data-sellers] label:not([hidden]) input')].map((input) => input.value), ['Seller 1', 'Seller 2', 'Seller 3', 'Seller 4', 'Seller 5', 'Seller 6', 'Seller 8']);
  assert.equal(app.querySelector('[data-seller-toggle]').textContent, 'Показать ещё');
  assert.deepEqual(new URL(window.location.href).searchParams.getAll('seller'), ['Seller 2', 'Seller 8']);
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 9);
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 7);
});

test('category and seller entry keep the selected option and show six options before expanding', async () => {
  window.history.replaceState({}, '', '/?category=Books');
  requests.length = 0;
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 6);
  assert.equal(app.querySelector('[data-filter-categories] input').value, 'Books');
  assert.equal(app.querySelector('[data-category-toggle]').hidden, false);
  assert.equal(app.querySelectorAll('[data-filter-categories] input').length, 9);
  app.querySelector('[data-category-toggle]').click();
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 9);
  const newCategory = app.querySelector('[data-filter-categories] input[value="Category 2"]');
  newCategory.click();
  assert.equal(app.querySelector('[data-filter-categories] input[value="Books"]').checked, true);
  app.querySelector('[data-filter-categories] input[value="Books"]').click();
  assert.equal(app.querySelector('[data-filter-categories] input[value="Books"]').checked, false);
  app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.equal(new URL(window.location.href).searchParams.get('category'), 'Category 2');
  assert.equal(app.querySelector('h1').textContent, 'Category 2');
  assert.equal(app.querySelector('[data-category-toggle]').textContent, 'Скрыть');
  app.querySelector('[data-category-toggle]').click();
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 6);

  window.history.replaceState({}, '', '/?seller=Seller+9');
  requests.length = 0;
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 6);
  assert.equal(app.querySelector('[data-sellers] input').value, 'Seller 9');
  assert.equal(app.querySelector('[data-seller-toggle]').hidden, false);
  assert.ok(requests.some((path) => path.startsWith('/api/v1/sellers')));
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 9);
  app.querySelector('[data-sellers] input[value="Seller 2"]').click();
  assert.equal(app.querySelector('[data-sellers] input[value="Seller 9"]').checked, true);
  app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.deepEqual(new URL(window.location.href).searchParams.getAll('seller').sort(), ['Seller 2', 'Seller 9']);
  assert.equal(app.querySelector('h1').textContent, 'Каталог товаров');
  assert.match(document.title, /Каталог товаров$/);
  app.querySelector('[data-sellers] input[value="Seller 9"]').click();
  app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.equal(new URL(window.location.href).searchParams.get('seller'), 'Seller 2');
  assert.equal(app.querySelector('h1').textContent, 'Каталог товаров');
  assert.equal(app.querySelector('[data-seller-toggle]').textContent, 'Скрыть');
  app.querySelector('[data-seller-toggle]').click();
  assert.equal(app.querySelectorAll('[data-sellers] label:not([hidden])').length, 6);
});

test('expanded categories survive apply and option refresh; collapsing keeps selections', async () => {
  window.history.replaceState({}, '', '/?query=Book');
  renderCatalogPage(app);
  await tick();
  const toggle = app.querySelector('[data-category-toggle]');
  toggle.click();
  app.querySelector('[data-filter-categories] input[value="Category 2"]').click();
  await tick();
  assert.equal(toggle.textContent, 'Скрыть');
  assert.equal(app.querySelectorAll('[data-filter-categories] label:not([hidden])').length, 8);
  app.querySelector('[data-filter-categories] input[value="Category 3"]').click();
  await tick();
  assert.equal(toggle.textContent, 'Скрыть');
  toggle.click();
  assert.deepEqual([...app.querySelectorAll('[data-filter-categories] label:not([hidden]) input')].map(input => input.value), Array.from({ length: 6 }, (_, index) => `Category ${index + 1}`));
  assert.deepEqual([...app.querySelectorAll('[data-filter-categories] input:checked')].map(input => input.value), ['Category 2', 'Category 3']);
});

for (const [name, listSelector, toggleSelector] of [
  ['categories', '[data-filter-categories]', '[data-category-toggle]'],
  ['sellers', '[data-sellers]', '[data-seller-toggle]'],
]) {
  test(`selecting ${name} preserves expanded order and focus`, async () => {
    window.history.replaceState({}, '', '/?query=Book');
    renderCatalogPage(app);
    await tick();
    app.querySelector(toggleSelector).click();
    const list = app.querySelector(listSelector);
    const before = [...list.querySelectorAll('input')].map((input) => input.value);
    const chosen = list.querySelectorAll('input')[4];
    chosen.focus();
    chosen.click();
    await tick();
    assert.deepEqual([...list.querySelectorAll('input')].map((input) => input.value), before);
    assert.equal(document.activeElement, chosen);
    app.querySelector(toggleSelector).click();
    assert.equal(chosen.closest('label').hidden, false);
  });
}

for (const [name, valid, invalid] of [
  ['priceMin', '150', '99999999999999999999'],
  ['ratingMin', '2', '6'],
]) {
  test(`${name} restores the last confirmed value without another request`, async () => {
    renderCatalogPage(app);
    await tick();
    const form = app.querySelector('[data-catalog-filters]');
    const field = form.elements.namedItem(name);
    field.value = valid;
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    const before = requests.length;
    field.value = invalid;
    field.dispatchEvent(new dom.window.Event('blur'));
    await tick();
    assert.equal(field.value, name === 'priceMin' ? invalid : valid);
    assert.equal(requests.length, before);
  });

  test(`${name} clears an invalid value with no confirmed predecessor`, async () => {
    renderCatalogPage(app);
    await tick();
    const field = app.querySelector(`[name="${name}"]`);
    const before = requests.length;
    field.value = invalid;
    field.dispatchEvent(new dom.window.Event('blur'));
    await tick();
    assert.equal(field.value, name === 'priceMin' ? invalid : '');
    assert.equal(requests.length, before);
  });
}

test('a value outside new price bounds cannot be restored', async () => {
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  const field = form.elements.namedItem('priceMin');
  field.value = '150';
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  productMax = 120;
  form.querySelector('[data-filter-categories] input[value="Category 2"]').click();
  await tick();
  field.value = '999';
  field.dispatchEvent(new dom.window.Event('blur'));
  await tick();
  assert.equal(field.value, '999');
  assert.equal(new URL(window.location.href).searchParams.get('priceMin'), '150');
});

test('multiple categories survive apply, sorting, removal, and reset', async () => {
  window.history.replaceState({}, '', '/?category=Books');
  renderCatalogPage(app);
  await tick();
  app.querySelector('[data-category-toggle]').click();
  app.querySelector('[data-filter-categories] input[value="Category 2"]').click();
  assert.equal(app.querySelector('[data-filter-categories] input[value="Books"]').checked, true);
  requests.length = 0;
  app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  const selected = () => [...app.querySelectorAll('[data-filter-categories] input:checked')].map((input) => input.value).sort();
  assert.deepEqual(selected(), ['Books', 'Category 2']);
  assert.deepEqual(new URL(window.location.href).searchParams.getAll('category'), ['Books', 'Category 2']);
  const paths = requests.filter((path) => /\/products|\/sellers/.test(path));
  assert.equal(paths.some((path) => new URL(path, 'http://localhost').pathname === '/api/v1/products'), false);
  for (const path of paths) assert.deepEqual(new URL(path, 'http://localhost').searchParams.getAll('category'), ['Books', 'Category 2']);
  app.querySelector('[data-sort-by="asc-price"]').click();
  await tick();
  const sorted = new URL(requests.at(-1), 'http://localhost');
  assert.equal(sorted.searchParams.get('sortBy'), 'asc-price');
  assert.deepEqual(sorted.searchParams.getAll('category'), ['Books', 'Category 2']);
  app.querySelector('[data-catalog-filters]').reset();
  await tick();
  assert.deepEqual(selected(), []);
  app.querySelector('[data-category-toggle]').click();
  app.querySelector('[data-filter-categories] input[value="Category 2"]').click();
  app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.deepEqual(selected(), ['Category 2']);
  assert.equal(app.querySelector('h1').textContent, 'Category 2');
  assert.ok(app.querySelector('.site-header__categories [data-category]'));
});

test('multiple categories retain search, sellers, filters and cursor pagination', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const path = String(url);
    if (!path.startsWith('/api/v1/products')) return originalFetch(url, options);
    requests.push(path);
    const params = new URL(path, 'http://localhost').searchParams;
    return Response.json({
      products: [{ ...product, id: params.has('cursor') ? 2 : 1 }],
      nextCursor: params.get('limit') === '1' || params.has('cursor') ? '' : 'next-page',
      priceResultMin: 100, priceResultMax: 1980,
    });
  };
  try {
    window.history.replaceState({}, '', '/?category=Books&category=Category+2&query=Book&seller=Seller+2&seller=Seller+8&priceMin=120&ratingMin=3&sortBy=asc-price');
    renderCatalogPage(app);
    await tick();
    assert.equal(app.querySelectorAll('[data-filter-categories] input:checked').length, 2);
    assert.equal(app.querySelectorAll('[data-sellers] input:checked').length, 2);
    app.querySelector('.catalog-page__load-more-wrap button').click();
    await tick();
    const next = new URL(requests.at(-1), 'http://localhost').searchParams;
    assert.deepEqual(next.getAll('category'), ['Books', 'Category 2']);
    assert.deepEqual(next.getAll('seller'), ['Seller 2', 'Seller 8']);
    assert.equal(next.get('query'), 'Book');
    assert.equal(next.get('priceMin'), '120');
    assert.equal(next.get('ratingMin'), '3');
    assert.equal(next.get('sortBy'), 'asc-price');
    assert.equal(next.get('cursor'), 'next-page');
    assert.equal(app.querySelectorAll('[data-product-card]').length, 2);
    requests.length = 0;
    app.querySelector('[data-filter-categories] input[value="Books"]').click();
    app.querySelector('[data-catalog-filters]').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    assert.ok(requests.filter((path) => path.startsWith('/api/v1/products'))
      .every((path) => !new URL(path, 'http://localhost').searchParams.has('cursor')));
    assert.equal(app.querySelectorAll('[data-product-card]').length, 1);
    assert.deepEqual(new URL(window.location.href).searchParams.getAll('category'), ['Category 2']);
    assert.equal(new URL(window.location.href).searchParams.get('query'), 'Book');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('price input refreshes all results after debounce and retains focus', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const path = String(url);
    if (path.startsWith('/api/v1/categories/') && path.includes('query=water')) {
      requests.push(path);
      const limited = new URL(path, 'http://localhost').searchParams.get('priceMax') === '100';
      return Response.json({ categories: (limited ? ['Water'] : ['Water', 'Pet supplies']).map((category) => ({ category })) });
    }
    return originalFetch(url, options);
  };
  try {
    window.history.replaceState({}, '', '/?query=water');
    renderCatalogPage(app);
    await tick();
    const form = app.querySelector('[data-catalog-filters]');
    const field = form.elements.namedItem('priceMax');
    field.focus();
    field.value = '100';
    requests.length = 0;
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    t.mock.timers.tick(399);
    assert.equal(requests.length, 0);
    t.mock.timers.tick(1);
    await tick();
    const urls = requests.map((path) => new URL(path, 'http://localhost'));
    for (const endpoint of ['/api/v1/products', '/api/v1/sellers', '/api/v1/categories/']) {
      assert.ok(urls.some((url) => url.pathname === endpoint && url.searchParams.get('priceMax') === '100'
        && url.searchParams.get('query') === 'water'));
    }
    assert.deepEqual([...form.querySelectorAll('[data-filter-categories] input')].map((input) => input.value), ['Water']);
    assert.equal(app.querySelector('[data-catalog-filters]'), form);
    assert.equal(document.activeElement, field);
    requests.length = 0;
    form.querySelector('[data-sellers] input[value="Seller 2"]').click();
    await tick();
    const categories = requests.map((path) => new URL(path, 'http://localhost')).find((url) => url.pathname === '/api/v1/categories/');
    assert.equal(categories.searchParams.get('seller'), 'Seller 2');
    assert.equal(categories.searchParams.get('priceMax'), '100');
  } finally {
    app.replaceChildren();
    globalThis.fetch = originalFetch;
  }
});

test('late filter options cannot replace newer categories or sellers', async () => {
  const originalFetch = globalThis.fetch;
  const pending = [];
  globalThis.fetch = async (url, options) => {
    const path = String(url);
    if ((path.startsWith('/api/v1/categories/') || path.startsWith('/api/v1/sellers')) && path.includes('priceMax=')) {
      return new Promise((resolve) => pending.push({ path, resolve }));
    }
    return originalFetch(url, options);
  };
  try {
    window.history.replaceState({}, '', '/?query=water');
    renderCatalogPage(app);
    await tick();
    const form = app.querySelector('[data-catalog-filters]');
    for (const value of ['100', '200']) {
      form.elements.namedItem('priceMax').value = value;
      form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    }
    for (const limit of ['200', '100']) {
      for (const request of pending.filter((item) => new URL(item.path, 'http://localhost').searchParams.get('priceMax') === limit)) {
        request.resolve(Response.json(request.path.includes('/categories/')
          ? { categories: [{ category: 'Category ' + limit }] }
          : { sellers: [{ id: Number(limit), name: 'Seller ' + limit }] }));
      }
      await tick();
    }
    assert.deepEqual([...form.querySelectorAll('[data-filter-categories] input')].map((input) => input.value), ['Category 200']);
    assert.deepEqual([...form.querySelectorAll('[data-sellers] input')].map((input) => input.value), ['Seller 200']);
  } finally {
    app.replaceChildren();
    globalThis.fetch = originalFetch;
  }
});

test('price bounds remain visible after live category and seller changes', async () => {
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  const minimum = form.elements.namedItem('priceMin');
  const maximum = form.elements.namedItem('priceMax');
  minimum.value = '150';
  productMax = 2799;
  app.querySelector('[data-category-toggle]').click();
  form.querySelector('[data-filter-categories] input[value="Category 2"]').click();
  await tick();
  assert.equal(maximum.placeholder, '2799');
  assert.equal(minimum.value, '150');
  assert.equal(maximum.value, '');
  productMax = 999;
  form.querySelector('[data-sellers] input[value="Seller 2"]').click();
  await tick();
  assert.equal(maximum.placeholder, '999');
  assert.equal(app.querySelector('[name="priceMax"]').placeholder, '999');
  assert.equal(minimum.value, '150');
  assert.equal(form.elements.namedItem('ratingMin').placeholder, '0');
  assert.equal(form.elements.namedItem('ratingMax').placeholder, '5');
});

test('filtered results never replace unfiltered price bounds in either response order', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const filteredFirst of [true, false]) {
      window.history.replaceState({}, '', '/?query=water');
      renderCatalogPage(app);
      await tick();
      const form = app.querySelector('[data-catalog-filters]');
      const pending = [];
      globalThis.fetch = async (url, options) => {
        const path = String(url);
        if (path.startsWith('/api/v1/products?') && (path.includes('limit=1') || path.includes('priceMin=150'))) {
          return new Promise((resolve) => pending.push({ path, resolve }));
        }
        return originalFetch(url, options);
      };
      form.elements.namedItem('priceMin').value = '150';
      form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
      assert.equal(pending.length, 2);
      const filtered = pending.find(({ path }) => path.includes('priceMin=150'));
      const bounds = pending.find(({ path }) => path.includes('limit=1'));
      const finish = (request) => request.resolve(Response.json({ products: [product], nextCursor: '',
        priceResultMin: request === filtered ? 150 : 100,
        priceResultMax: request === filtered ? 160 : 1980 }));
      finish(filteredFirst ? filtered : bounds);
      await tick();
      if (filteredFirst) assert.equal(form.elements.namedItem('priceMax').placeholder, 'До');
      finish(filteredFirst ? bounds : filtered);
      await tick();
      assert.equal(form.elements.namedItem('priceMax').placeholder, '1980');
      globalThis.fetch = originalFetch;
      app.replaceChildren();
    }
  } finally {
    globalThis.fetch = originalFetch;
    app.replaceChildren();
  }
});

test('one product does not lock price or rating controls', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const path = String(url);
    if (!path.startsWith('/api/v1/products')) return originalFetch(url, options);
    requests.push(path);
    const params = new URL(path, 'http://localhost').searchParams;
    const found = Number(params.get('priceMax') ?? 1500) >= 1500
      && Number(params.get('ratingMax') ?? 5) >= 5;
    return Response.json({ products: found ? [{ ...product, priceResult: 1500 }] : [],
      priceResultMin: found ? 1500 : 0, priceResultMax: found ? 1500 : 0, nextCursor: '' });
  };
  try {
    renderCatalogPage(app);
    await tick();
    const form = app.querySelector('[data-catalog-filters]');
    const maximum = form.elements.namedItem('priceMax');
    assert.equal(form.querySelectorAll('input[type="range"]').length, 0);
    assert.equal(maximum.placeholder, '1500');
    assert.equal(maximum.disabled, false);
    assert.equal(maximum.readOnly, false);
    maximum.value = '500';
    maximum.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    const requestsBeforeInvalid = requests.length;
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    assert.equal(maximum.value, '500');
    assert.equal(form.closest('aside').hidden, false);
    assert.match(app.querySelector('[data-price-error]').textContent, /от 1500 до 1500/);
    assert.equal(requests.length, requestsBeforeInvalid);
    maximum.value = '1500';
    const ratingRange = form.elements.namedItem('ratingMax');
    ratingRange.value = '1';
    ratingRange.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    assert.equal(form.elements.namedItem('ratingMax').value, '1');
    assert.equal(form.elements.namedItem('ratingMax').disabled, false);
    assert.equal(form.closest('aside').hidden, false);
    assert.match(app.querySelector('.catalog-page__grid').textContent, /Товары не найдены/);
  } finally {
    app.replaceChildren();
    globalThis.fetch = originalFetch;
  }
});

for (const initialFilters of ['', '&category=Books&priceMax=100']) {
  test(`empty search keeps controls for active filters ${initialFilters}`, async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      if (String(url).startsWith('/api/v1/products')) {
        return Response.json({ products: [], priceResultMin: 0, priceResultMax: 0, nextCursor: '' });
      }
      return originalFetch(url, options);
    };
    try {
      window.history.replaceState({}, '', '/?query=missing' + initialFilters);
      renderCatalogPage(app);
      await tick();
      assert.equal(app.querySelector('.catalog-page__filters').hidden, !initialFilters);
      assert.equal(app.querySelector('.catalog-page__sort').hidden, !initialFilters);
      assert.equal(app.querySelector('.catalog-page__layout').classList.contains('catalog-page__layout--category'), Boolean(initialFilters));
      assert.match(app.querySelector('.catalog-page__grid').textContent, initialFilters
        ? /Сбросить фильтры/ : /Проверьте написание или попробуйте другой запрос/);
    } finally {
      app.replaceChildren();
      globalThis.fetch = originalFetch;
    }
  });
}

test('empty filtered search keeps filters when the query alone has products', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const path = String(url);
    if (path.startsWith('/api/v1/products')) {
      const params = new URL(path, 'http://localhost').searchParams;
      return Response.json({ products: params.has('priceMax') ? [] : [product],
        priceResultMin: 100, priceResultMax: 1980, nextCursor: '' });
    }
    return originalFetch(url, options);
  };
  try {
    window.history.replaceState({}, '', '/?query=water&priceMax=50');
    renderCatalogPage(app);
    await tick();
    assert.equal(app.querySelector('.catalog-page__filters').hidden, false);
    assert.match(app.querySelector('.catalog-page__grid').textContent, /Измените параметры или сбросьте фильтры/);
    app.querySelector('.catalog-page__grid button').click();
    await tick();
    assert.equal(new URL(window.location.href).searchParams.get('query'), 'water');
    assert.equal(new URL(window.location.href).searchParams.has('priceMax'), false);
    assert.equal(app.querySelectorAll('[data-product-card]').length, 1);
    assert.equal(app.querySelector('.catalog-page__filters').hidden, false);
  } finally {
    app.replaceChildren();
    globalThis.fetch = originalFetch;
  }
});

test('overflowing prices are rejected before reaching the API or URL', async () => {
  const price = '1000000000000000000000';
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  const maximum = form.elements.namedItem('priceMax');
  assert.equal(maximum.hasAttribute('max'), false);
  maximum.value = price;
  const requestsBeforeInvalid = requests.length;
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.equal(app.querySelector('[data-price-error]').hidden, false);
  assert.match(app.querySelector('[data-price-error]').textContent, /слишком большая/);
  assert.equal(new URL(window.location.href).searchParams.has('priceMax'), false);
  assert.equal(requests.length, requestsBeforeInvalid);
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[name="priceMax"]').value, '');
});

test('price hints use backend maximum above 300000', async () => {
  productMax = 720000;
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[name="priceMax"]').placeholder, '720000');
});

test('fractional price reaches API and survives a fresh render', async () => {
  renderCatalogPage(app);
  await tick();
  const form = app.querySelector('[data-catalog-filters]');
  form.elements.namedItem('priceMin').value = '100.25';
  form.elements.namedItem('priceMax').value = '1979.50';
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.equal(new URL(window.location.href).searchParams.get('priceMin'), '100.25');
  assert.equal(new URL(window.location.href).searchParams.get('priceMax'), '1979.50');
  assert.ok(requests.some((path) => path.includes('priceMin=100.25') && path.includes('priceMax=1979.50')));
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('[name="priceMin"]').value, '100.25');
  assert.equal(app.querySelector('[name="priceMax"]').value, '1979.50');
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
