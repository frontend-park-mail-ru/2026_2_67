import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost:8081/' });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'Element', 'Node', 'localStorage', 'sessionStorage']) globalThis[key] = dom.window[key];
globalThis.Handlebars = Handlebars;
let catalogObserver;
globalThis.IntersectionObserver = class {
  constructor(callback) { this.callback = callback; catalogObserver = this; }
  observe(target) { this.target = target; }
  unobserve() { this.target = null; }
  disconnect() { this.target = null; }
  trigger() { this.callback([{ isIntersecting: true }]); }
};
const { initSearch } = await import('../public/js/components/search/search.ts');
const { getCategories } = await import('../public/js/components/categories/categories.ts');
const { loadTemplates } = await import('../public/js/templates/templates.ts');
const { renderCatalogPage } = await import('../public/js/pages/catalog/catalog.ts');
const header = Handlebars.compile(readFileSync(new URL('../public/js/templates/site-header.hbs', import.meta.url), 'utf8'));
const app = document.querySelector('#app');
const close = initSearch(app);
const tick = () => new Promise((resolve) => setImmediate(resolve));
let requests;
let productResponse;
let categoriesFail = true;
let categoryRequests = 0;
globalThis.fetch = async (url, options = {}) => {
  const path = String(url);
  if (path.startsWith('file:')) return new Response(readFileSync(new URL(path), 'utf8'));
  if (path.startsWith('/api/v1/products/recommendations')) return Response.json({ products: [] });
  requests.push({ path, options });
  if (path === '/api/v1/categories/') {
    categoryRequests += 1;
    if (categoriesFail) return new Response(null, { status: 503 });
    return Response.json({ categories: ['Телефоны', 'Телевизоры', 'Телеаксессуары', 'Телекамеры']
      .map((category) => ({ category, pictureUrl: '' })) });
  }
  return productResponse(path);
};
await loadTemplates();

test.beforeEach(() => {
  close();
  window.history.replaceState({}, '', '/');
  app.innerHTML = header({});
  requests = [];
  productResponse = () => Response.json({ products: [] });
});

function input(value) {
  const field = app.querySelector('input[name="query"]');
  field.value = value;
  field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  return field;
}

test('suggestions show distinct sellers and reserve image slots', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  productResponse = (path) => Response.json(path.includes('/products/search')
    ? { products: [
      { id: 1, name: 'Куриное мясо', pictureUrl: '/one.jpg', sellerName: 'Первый' },
      { id: 2, name: 'Куриное мясо', pictureUrl: '', sellerName: 'Второй' },
    ] }
    : path.includes('/categories/search') ? { categories: [{ id: 3, category: 'Курица', pictureUrl: '/cat.jpg' }] }
      : { sellers: [{ id: 4, name: 'Продавец', avatarUrl: '/seller.jpg' }] });
  input('куриное');
  t.mock.timers.tick(400);
  await tick();
  const links = app.querySelectorAll('[aria-labelledby="search-products-title"] .site-header__suggestion');
  assert.equal(links.length, 2);
  assert.match(links[0].textContent, /Первый/);
  assert.match(links[1].textContent, /Второй/);
  assert.equal(links[0].querySelector('img')?.getAttribute('src'), '/one.jpg');
  assert.ok(links[1].querySelector('.site-header__suggestion-picture'));
});

test('debounce, minimum length, errors and retry across suggestion endpoints', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  input('т');
  t.mock.timers.tick(400);
  assert.equal(requests.length, 0);
  productResponse = () => new Response(null, { status: 503 });
  input('те');
  t.mock.timers.tick(399);
  assert.equal(requests.length, 0);
  input('тел');
  t.mock.timers.tick(400);
  await tick();
  assert.match(app.textContent, /Не удалось загрузить товары/);
  assert.match(app.textContent, /Не удалось загрузить категории/);
  assert.equal(requests[0].path, '/api/v1/products/search?query=%D1%82%D0%B5%D0%BB&limit=5');
  assert.equal(requests[0].options.credentials, 'include');
  categoriesFail = false;
  productResponse = (path) => Response.json(path.includes('/categories/search')
    ? { categories: ['Телефоны', 'Телевизоры', 'Телеаксессуары'].map((category, i) => ({ id: i + 1, category })) }
    : { products: Array.from({ length: 5 }, (_, i) => ({ id: i + 1, name: '<img src=x>' })) });
  input('теле');
  t.mock.timers.tick(400);
  await tick();
  assert.equal(app.querySelectorAll('[data-product-link]').length, 5);
  assert.equal(app.querySelectorAll('[data-category]').length, 3);
  assert.equal(app.querySelector('[data-product-link]').textContent, '<img src=x>');
  assert.equal(app.querySelector('.site-header__suggestions img'), null);
  assert.equal(app.querySelector('[data-product-link]').getAttribute('href'), '/products/1/img-src-x');
  assert.equal(app.querySelector('[data-category]').dataset.category, 'Телефоны');
  await getCategories();
  await getCategories();
  assert.equal(categoryRequests, 1);
});

test('late responses cannot replace a newer query or reopen a dismissed panel', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let resolveOld;
  productResponse = (path) => path.includes('/products/search')
    ? new Promise((resolve) => { resolveOld = resolve; }) : Response.json({ categories: [], sellers: [] });
  input('старый');
  t.mock.timers.tick(400);
  await tick();
  productResponse = () => Response.json({ products: [{ id: 9, name: 'Новый' }], categories: [], sellers: [] });
  const field = input('новый');
  assert.equal(requests[0].options.signal.aborted, true);
  t.mock.timers.tick(400);
  await tick();
  resolveOld(Response.json({ products: [{ id: 1, name: 'Старый' }] }));
  await tick();
  assert.equal(app.querySelector('[data-product-link]').textContent, 'Новый');
  assert.equal(app.querySelector('[aria-labelledby="search-categories-title"]').hidden, true);
  field.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(app.querySelector('.site-header__suggestions').hidden, true);
  input('ещё');
  document.body.click();
  t.mock.timers.tick(400);
  assert.equal(app.querySelector('.site-header__suggestions').hidden, true);
  input('');
  assert.equal(app.querySelector('.site-header__suggestions').hidden, true);
});

test('empty results and late response after Escape', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  input('нет');
  t.mock.timers.tick(400);
  await tick();
  assert.match(app.textContent, /Товары не найдены/);
  let resolvePending;
  productResponse = () => new Promise((resolve) => { resolvePending = resolve; });
  const field = input('запрос');
  t.mock.timers.tick(400);
  field.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  resolvePending(Response.json({ products: [{ id: 1, name: 'Поздний' }] }));
  await tick();
  assert.equal(app.querySelector('.site-header__suggestions').hidden, true);
  assert.equal(app.querySelector('[data-product-link]'), null);
});

test('pending search hides empty sections and categories can appear before products', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  categoriesFail = false;
  let resolveProducts;
  productResponse = (path) => path.includes('/products/search')
    ? new Promise((resolve) => { resolveProducts = resolve; })
    : Response.json({ categories: [{ id: 1, category: 'Телефоны' }], sellers: [] });
  input('тел');
  const panel = app.querySelector('.site-header__suggestions');
  assert.equal(panel.hidden, true);
  assert.doesNotMatch(panel.textContent, /Загрузка товаров|Загрузка категорий/);
  t.mock.timers.tick(400);
  await tick();
  assert.equal(panel.hidden, false);
  assert.equal(app.querySelector('[aria-labelledby="search-products-title"]').hidden, true);
  assert.equal(app.querySelector('[aria-labelledby="search-categories-title"]').hidden, false);
  resolveProducts(Response.json({ products: [] }));
  await tick();
  assert.match(panel.textContent, /Товары не найдены/);
});

test('suggestions highlight text and keyboard navigation works across independent sections', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  categoriesFail = false;
  productResponse = () => Response.json({ products: [{ id: 9, name: 'Телефон' }], categories: [{ id: 1, category: 'Телефоны' }], sellers: [] });
  const field = input('тел');
  field.focus();
  t.mock.timers.tick(400);
  await tick();
  const product = app.querySelector('[data-product-link]');
  const category = app.querySelector('[data-category]');
  assert.equal(product.querySelector('mark').textContent, 'Тел');
  assert.equal(category.querySelector('mark').textContent, 'Тел');
  field.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, product);
  product.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, category);
  category.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, product);
  product.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, field);
});

test('catalog sends query with category, cursor and retry, without local filtering', async () => {
  window.history.replaceState({}, '', '/?query=телефон&category=Электроника');
  const product = { id: 9, name: 'Смартфон', pictureUrls: [], priceResult: 100, rating: 0, reviewsCount: 0 };
  productResponse = () => Response.json({ products: [product], nextCursor: 'next' });
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelectorAll('[data-product-card]').length, 1);
  const beforeNextPage = requests.length;
  app.querySelector('.catalog-page__load-more').click();
  await tick();
  const nextPageRequest = requests.slice(beforeNextPage).find(({ path }) => path.includes('/products?') && path.includes('cursor=next'));
  assert.ok(nextPageRequest, JSON.stringify(requests.slice(beforeNextPage)));
  const params = new URL(nextPageRequest.path, window.location.origin).searchParams;
  assert.equal(params.get('query'), 'телефон');
  assert.equal(params.get('category'), 'Электроника');
  assert.equal(params.get('cursor'), 'next');
  productResponse = () => new Response(null, { status: 503 });
  renderCatalogPage(app);
  await tick();
  productResponse = () => Response.json({ products: [], nextCursor: '' });
  const requestsBeforeRetry = requests.length;
  app.querySelector('[data-retry-products]').click();
  await tick();
  assert.ok(requests.slice(requestsBeforeRetry).some(({ path }) =>
    new URL(path, window.location.origin).searchParams.get('query') === 'телефон'));
  assert.match(app.querySelector('.catalog-page__grid').textContent, /Товары не найдены.*Сбросить фильтры/);
});

test('empty search shows popular products separately from the empty results', async () => {
  window.history.replaceState({}, '', '/?query=missing');
  productResponse = (path) => Response.json({ products: path.includes('sortBy=buy-count')
    ? [{ id: 8, name: 'Популярный', pictureUrls: [], priceResult: 100, availableCount: 2, rating: 0, reviewsCount: 0 },
      { id: 9, name: 'Недоступный', pictureUrls: [], priceResult: 100, availableCount: 0, rating: 0, reviewsCount: 0 }]
    : [], nextCursor: '' });
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelectorAll('.catalog-page__popular [data-product-card]').length, 1);
  assert.match(app.querySelector('.catalog-page__popular').textContent, /Популярный/);
  assert.equal(app.querySelector('[data-product-count]'), null);
  assert.equal(app.querySelectorAll('.catalog-page__results > .catalog-page__grid [data-product-card]').length, 0);
  assert.equal(requests.filter(({ path }) => path.includes('sortBy=buy-count')).length, 1);
});

test('popular products paginate independently without duplicate requests or cards', async () => {
  window.history.replaceState({}, '', '/?query=missing');
  const item = (id) => ({ id, name: `Товар ${id}`, pictureUrls: [], priceResult: 100, availableCount: 2, rating: 0, reviewsCount: 0 });
  productResponse = (path) => Response.json(path.includes('sortBy=buy-count')
    ? path.includes('cursor=next') ? { products: [item(1), item(2)], nextCursor: '' }
      : { products: [item(1)], nextCursor: 'next' }
    : { products: [], nextCursor: '' });
  renderCatalogPage(app);
  await tick();
  const before = requests.filter(({ path }) => path.includes('sortBy=buy-count')).length;
  const more = app.querySelector('[data-popular-more]');
  more.click();
  more.click();
  await tick();
  const popularRequests = requests.filter(({ path }) => path.includes('sortBy=buy-count'));
  assert.equal(popularRequests.length, before + 1);
  assert.equal(new URL(popularRequests.at(-1).path, window.location.origin).searchParams.get('cursor'), 'next');
  assert.equal(app.querySelectorAll('.catalog-page__popular [data-product-card]').length, 2);
  assert.equal(more.hidden, true);
  assert.equal(app.querySelector('[data-product-count]'), null);
  assert.equal(app.querySelectorAll('.catalog-page__results > .catalog-page__grid [data-product-card]').length, 0);
  app.querySelector('[data-sort-by="asc-price"]').click();
  await tick();
  assert.equal(requests.filter(({ path }) => path.includes('sortBy=buy-count')).length, popularRequests.length);
  assert.equal(app.querySelectorAll('.catalog-page__popular [data-product-card]').length, 2);
});

test('empty-search title safely shortens a long query and keeps the full input', async () => {
  const query = '<img src=x onerror=alert(1)>' + 'x'.repeat(80);
  window.history.replaceState({}, '', `/?${new URLSearchParams({ query })}`);
  productResponse = () => Response.json({ products: [], nextCursor: '' });
  renderCatalogPage(app);
  await tick();
  const title = app.querySelector('.catalog-page__empty h2');
  assert.match(title.textContent, /^По запросу „<img/);
  assert.ok(title.textContent.length < query.length);
  assert.equal(title.querySelector('img'), null);
  assert.equal(app.querySelector('input[name="query"]').value, query);
});

test('catalog observer appends once, deduplicates ids and stops at a repeated cursor', async () => {
  const product = (id) => ({ id, name: `Товар ${id}`, pictureUrls: [], priceResult: 100, rating: 0, reviewsCount: 0 });
  productResponse = (path) => Response.json(path.includes('cursor=')
    ? { products: [product(1), product(2), product(2)], nextCursor: 'next' }
    : { products: [product(1)], nextCursor: 'next' });
  renderCatalogPage(app);
  await tick();
  catalogObserver.trigger();
  catalogObserver.trigger();
  await tick();
  assert.equal(requests.filter((request) => request.path.includes('cursor=')).length, 1);
  assert.equal(app.querySelectorAll('[data-product-card]').length, 2);
  assert.equal(app.querySelector('.catalog-page__load-more-wrap').hidden, true);
  catalogObserver.trigger();
  await tick();
  assert.equal(requests.filter((request) => request.path.includes('cursor=')).length, 1);
});

test('focus stays within suggestions, Escape preserves input, and a replaced header works', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  productResponse = () => Response.json({ products: [{ id: 9, name: 'Телефон' }], categories: [{ id: 1, category: 'Телефоны' }], sellers: [] });
  const field = input('тел');
  field.focus();
  t.mock.timers.tick(400);
  await tick();
  const link = app.querySelector('[data-product-link]');
  link.focus();
  assert.equal(app.querySelector('.site-header__suggestions').hidden, false);
  const escape = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  link.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(field.value, 'тел');
  assert.equal(document.activeElement, field);
  assert.equal(app.querySelector('.site-header__suggestions').hidden, true);
  input('старый');
  app.innerHTML = header({});
  const replacement = app.querySelector('input');
  replacement.value = 'новый';
  replacement.focus();
  t.mock.timers.tick(400);
  await tick();
  assert.equal(app.querySelector('.site-header__suggestions').hidden, false);
  assert.equal(new URL(requests.at(-1).path, window.location.origin).searchParams.get('query'), 'новый');
  app.querySelector('[data-catalog-toggle]').focus();
  assert.equal(app.querySelector('.site-header__suggestions').hidden, true);
});
