import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost:8081/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLAnchorElement',
  'HTMLInputElement', 'HTMLImageElement', 'Element', 'Node', 'localStorage', 'sessionStorage']) {
  globalThis[key] = dom.window[key];
}
globalThis.Handlebars = Handlebars;
let reducedMotion = false;
const animations = [];
window.matchMedia = () => ({ matches: reducedMotion });
HTMLElement.prototype.animate = function (frames, duration) { animations.push({ element: this, frames, duration }); };
const token = `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, UserID: 42 })).toString('base64url')}.x`;

let basket = [];
let basketFails = false;
let patchFails = false;
let patchStatus;
let validityUnavailable = [];
let validityFails = false;
let pendingValidity = null;
let patchStock;
let pendingPost = null;
let rejectedPost;
let pendingPatch = null;
let detailProduct = null;
let pendingDetail = null;
let detailFails = false;
let catalogPages = null;
const requests = [];
const product = { id: 9, name: 'Speaker', pictureUrls: ['/one.jpg', '/two.jpg'], priceResult: 85.49,
  sellerName: 'AppleVibe', rating: 0, reviewsCount: 0 };
globalThis.fetch = async (url, options = {}) => {
  const path = String(url);
  if (path.startsWith('file:')) return new Response(readFileSync(new URL(path), 'utf8'));
  if (/\/(recommendations|similar|together)\?/.test(path)) return Response.json({ products: [] });
  requests.push({ path, options });
  if (path.endsWith('/auth/login')) return Response.json({ accessToken: token, userId: 42 });
  if (path.endsWith('/profile')) return Response.json({ name: 'Покупатель' });
  if (path.endsWith('/basket/is_valid')) {
    if (pendingValidity) await pendingValidity;
    if (validityFails) return new Response(null, { status: 503 });
    if (validityUnavailable.length) {
      return new Response(JSON.stringify({ products: validityUnavailable.map((item) => typeof item === 'number' ? { id: item, newAvailableCount: 0 } : item) }), { status: 422 });
    }
    return Response.json({});
  }
  if (path.endsWith('/basket')) {
    if (basketFails) return new Response(null, { status: 502 });
    return Response.json({ basketProducts: basket, basketSum: 0, basketSumResult: 0 });
  }
  if (path.endsWith('/basket/products') && options.method === 'POST') {
    if (pendingPost) await pendingPost;
    if (rejectedPost !== undefined) return new Response(rejectedPost, { status: 422 });
    const body = JSON.parse(options.body);
    basket = [{ id: body.productId, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
      price: product.priceResult, discount: 0, priceResult: product.priceResult, count: body.count }];
    return new Response(null, { status: 200 });
  }
  if (/\/basket\/products\/(9|10)$/.test(path) && options.method === 'PATCH') {
    const id = Number(path.split('/').at(-1));
    if (patchStatus !== undefined) return new Response(null, { status: patchStatus });
    if (patchFails) return new Response(null, { status: 422 });
    if (pendingPatch) await pendingPatch;
    const count = JSON.parse(options.body).count;
    if (patchStock !== undefined && count > patchStock) {
      return Response.json({ availableCount: patchStock }, { status: 422 });
    }
    if (count === 0) basket = basket.filter((item) => item.id !== id);
    else basket.find((item) => item.id === id).count = count;
    return new Response(null, { status: 200 });
  }
  if (path.endsWith('/products/9')) {
    if (pendingDetail) await pendingDetail;
    if (detailFails) return new Response(null, { status: 503 });
    if (detailProduct) return Response.json({ product: detailProduct });
  }
  if (path.startsWith('/api/v1/products') && catalogPages) {
    return Response.json(path.includes('cursor=') ? catalogPages[1] : catalogPages[0]);
  }
  if (path.startsWith('/api/v1/products')) return Response.json({ products: [product], nextCursor: '' });
  throw new Error(`Unexpected request: ${path}`);
};

const { productUrl } = await import('../public/js/shared/product-url.ts');
Handlebars.registerHelper('productUrl', productUrl);
const { loadTemplates } = await import('../public/js/templates/templates.ts');
const { clearStockState } = await import('../public/js/components/cart/stock-state.ts');
const { initCart } = await import('../public/js/components/cart/cart.ts');
const { rememberProducts } = await import('../public/js/data/product-session.ts');
const { renderProductPage } = await import('../public/js/pages/product/product-page.ts');
const { renderCatalogPage } = await import('../public/js/pages/catalog/catalog.ts');
const { getProfileEmailError } = await import('../public/js/shared/forms/validation.ts');
const cartItemsTemplate = Handlebars.compile(readFileSync(new URL('../public/js/templates/cart-items.hbs', import.meta.url), 'utf8'));
const ordersListTemplate = Handlebars.compile(readFileSync(new URL('../public/js/templates/orders-list.hbs', import.meta.url), 'utf8'));
await loadTemplates();
const { login } = await import('../public/js/shared/auth.ts');
await login('buyer@example.com', 'password');
const app = document.querySelector('#app');
const tick = () => new Promise((resolve) => setImmediate(resolve));

test.beforeEach((t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  clearStockState();
  basketFails = false;
  requests.length = 0;
  basket = [];
  validityUnavailable = [];
  validityFails = false;
  pendingValidity = null;
  patchStock = undefined;
  patchFails = false;
  patchStatus = undefined;
  pendingPost = null;
  rejectedPost = undefined;
  detailProduct = null;
  pendingDetail = null;
  detailFails = false;
  pendingPatch = null;
});

const purchaseControl = (selector) => app.querySelector(`.product-page__purchase [data-product-cart] ${selector}`);
function changeDetailQuantity(count) {
  const input = purchaseControl('.product-card__quantity');
  input.value = String(count);
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
}

test.afterEach(() => {
  app.replaceChildren();
  document.dispatchEvent(new dom.window.Event('visibilitychange'));
});

test('catalog link opens a product route without wrapping the cart button', async () => {
  renderCatalogPage(app);
  await tick();
  const link = document.querySelector('[data-product-link]');
  assert.equal(link?.getAttribute('href'), '/products/9/speaker');
  assert.equal(link?.contains(document.querySelector('.product-card__add-to-cart')), false);
});

test('product page checks the slug against the current API name before rendering', async () => {
  const { productRouteFromPath } = await import('../public/js/shared/product-url.ts');
  rememberProducts([{ ...product, name: 'Old name' }]);
  detailProduct = { ...product, name: 'Туалетная вода Calvin Klein CK One' };
  try {
    for (const slug of ['old-name', 'any-text', 'tualetnaya-voda-calvin-klein-ck-one', 'old-name']) {
      const route = productRouteFromPath(`/products/9/${slug}`);
      await renderProductPage(app, route.id, () => {}, route.slug);
      if (slug === 'tualetnaya-voda-calvin-klein-ck-one') {
        assert.match(document.title, /Туалетная вода Calvin Klein CK One/);
        assert.ok(app.querySelector('[data-detail-image]'));
      } else {
        assert.match(app.querySelector('[role="alert"]').textContent, /Название в ссылке не совпадает/);
        assert.equal(app.querySelector('[data-detail-image]'), null);
      }
    }
  } finally {
    detailProduct = null;
  }
});

test('catalog and product gallery use the recommendation arrows and omit them for one photo', async () => {
  renderCatalogPage(app);
  await tick();
  const carouselArrows = document.querySelectorAll('.recommendations__actions .carousel-arrow');
  const catalogArrows = document.querySelectorAll('[data-product-card] .carousel-arrow');
  const labels = (arrows) => [...arrows].map((arrow) => arrow.textContent.trim());
  assert.deepEqual(labels(carouselArrows), ['‹', '›']);
  assert.deepEqual(labels(catalogArrows), labels(carouselArrows));
  document.querySelector('[data-image-next]').click();
  assert.match(document.querySelector('[data-product-image]').src, /two.jpg$/);

  detailProduct = product;
  await renderProductPage(app, 9, () => {});
  assert.deepEqual(labels(document.querySelectorAll('.product-page__gallery .carousel-arrow')), labels(carouselArrows));

  detailProduct = { ...product, pictureUrls: ['/one.jpg'] };
  await renderProductPage(app, 9, () => {});
  assert.ok(document.querySelector('.product-page__main-image img'));
  assert.equal(document.querySelector('.product-page__gallery .carousel-arrow'), null);
});

test('gallery and price use the real catalog response', async () => {
  rememberProducts([product]);
  await renderProductPage(app, 9, () => {});
  await tick();
  assert.match(document.querySelector('.product-page__price').textContent, /85,49/);
  assert.match(document.querySelector('.product-page__seller').textContent, /AppleVibe/);
  assert.match(document.querySelector('.product-page__description').textContent, /Описание пока не добавлено/);
  document.querySelector('[data-detail-next]').click();
  assert.match(document.querySelector('[data-detail-image]').src, /two\.jpg/);
  document.querySelector('[data-detail-thumbnail="0"]').click();
  assert.match(document.querySelector('[data-detail-image]').alt, /1 из 2/);
  await renderProductPage(app, 999, () => {});
  assert.match(document.querySelector('.product-page__empty').textContent, /недоступны/);
});

test('product detail shows backend discount and keeps plain price without sale markup', async () => {
  detailProduct = { ...product, price: 100, priceResult: 85, discount: 15 };
  try {
    await renderProductPage(app, 9, () => {});
    assert.match(document.querySelector('.product-page__price span').textContent, /85/);
    assert.match(document.querySelector('.product-page__price del').textContent, /100/);
    assert.equal(document.querySelector('.product-page__discount').textContent, '−15%');
    detailProduct = { ...product, price: 85.49, discount: 0 };
    await renderProductPage(app, 9, () => {});
    assert.equal(document.querySelector('.product-page__price del'), null);
    assert.equal(document.querySelector('.product-page__discount'), null);
    assert.match(document.querySelector('.product-page__price').textContent, /85,49/);
  } finally {
    detailProduct = null;
  }
});

test('gallery animates photo changes unless reduced motion is requested', async () => {
  await renderProductPage(app, 9, () => {});
  animations.length = 0;
  document.querySelector('[data-detail-next]').click();
  assert.equal(animations.length, 1);
  assert.equal(animations[0].element, document.querySelector('[data-detail-image]'));
  assert.equal(animations[0].duration, 180);
  assert.deepEqual(animations[0].frames, [{ opacity: 0.4 }, { opacity: 1 }]);
  reducedMotion = true;
  try {
    document.querySelector('[data-detail-prev]').click();
    assert.equal(animations.length, 1);
    assert.equal(document.querySelector('[data-detail-image]').getAttribute('src'), '/one.jpg');
  } finally { reducedMotion = false; }
});

test('price stays at the backend unit price when quantity changes', async () => {
  await renderProductPage(app, 9, () => {});
  await tick();
  const shown = () => document.querySelector('.product-page__price').textContent;
  assert.match(shown(), /85,49/);
  purchaseControl('.product-card__add-to-cart').click();
  purchaseControl('.product-card__increase').click();
  assert.match(shown(), /85,49/);
  purchaseControl('.product-card__decrease').click();
  changeDetailQuantity(3);
  assert.equal(purchaseControl('.product-card__quantity').value, '3');
  assert.match(shown(), /85,49/);
});

test('description from an item response is escaped and retains line breaks', async () => {
  detailProduct = { ...product, description: 'Первая строка\nВторая <img src=x onerror=alert(1)>' };
  await renderProductPage(app, 9, () => {});
  assert.match(document.querySelector('.product-page__description').textContent, /Первая строка\nВторая <img/);
  assert.equal(document.querySelector('.product-page__description img'), null);
  detailProduct = null;
});

test('catalog fallback opens a product after storage is empty', async () => {
  sessionStorage.removeItem('vibe-product-9');
  await renderProductPage(app, 9, () => {});
  assert.match(document.querySelector('#product-title').textContent, /Speaker/);
});

test('catalog fallback follows real cursors to find an uncached product', async () => {
  sessionStorage.removeItem('vibe-product-9');
  catalogPages = [{ products: [{ ...product, id: 8, name: 'Other' }], nextCursor: 'next-page' },
    { products: [product], nextCursor: '' }];
  await renderProductPage(app, 9, () => {});
  assert.match(document.querySelector('#product-title').textContent, /Speaker/);
  assert.ok(requests.some((request) => request.path.includes('cursor=next-page')));
  catalogPages = null;
});

test('add to cart applies optimistically and debounces the request', async (t) => {
  const destinations = [];
  await renderProductPage(app, 9, (path) => destinations.push(path));
  await tick();
  let release;
  pendingPost = new Promise((resolve) => { release = resolve; });
  const posts = () => requests.filter(({ options }) => options.method === 'POST');
  purchaseControl('.product-card__add-to-cart').click();
  purchaseControl('.product-card__increase').click();
  assert.equal(document.querySelector('.site-header__cart-count').textContent, '2');
  t.mock.timers.tick(499);
  await tick();
  assert.equal(posts().length, 0);
  t.mock.timers.tick(1);
  await tick();
  assert.deepEqual(posts().map(({options}) => JSON.parse(options.body)), [{ productId: 9, count: 2 }]);
  release();
  pendingPost = null;
  await tick();
  assert.equal(basket[0].count, 2);
  assert.deepEqual(destinations, []);
});

test('PATCH 422 rolls back the optimistic quantity; retry recovers basket loading', async (t) => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 2 }];
  patchFails = true;
  await renderProductPage(app, 9, () => {});
  await tick();
  assert.equal(purchaseControl('.product-card__quantity').value, '2');
  changeDetailQuantity(3);
  assert.equal(purchaseControl('.product-card__quantity').value, '3');
  t.mock.timers.tick(500);
  await tick();
  assert.equal(basket[0].count, 2);
  assert.equal(purchaseControl('.product-card__quantity').value, '2');
  assert.match(app.querySelector('[data-detail-message]').textContent, /наличии/);
  assert.equal(purchaseControl('.product-card__increase').disabled, true);
  purchaseControl('.product-card__increase').click();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, 1);
  assert.match(app.querySelector('.product-page__price').textContent, /85,49/);
  patchFails = false;
  basketFails = true;
  await renderProductPage(app, 9, () => {});
  await tick();
  assert.equal(app.querySelector('[data-detail-retry]').hidden, false);
  basketFails = false;
  app.querySelector('[data-detail-retry]').click();
  await tick();
  assert.equal(app.querySelector('[data-detail-retry]').hidden, true);
});

test('pending PATCH is serialized and the badge shows the optimistic quantity', async (t) => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 2 }];
  const destinations = [];
  await renderProductPage(app, 9, (path) => destinations.push(path));
  await tick();
  let release;
  pendingPatch = new Promise((resolve) => { release = resolve; });
  const patches = () => requests.filter(({ options }) => options.method === 'PATCH');
  purchaseControl('.product-card__increase').click();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(patches().length, 1);
  changeDetailQuantity(3);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(patches().length, 1);
  assert.equal(app.querySelector('.site-header__cart-count').textContent, '3');
  release();
  pendingPatch = null;
  await tick();
  assert.equal(basket[0].count, 3);
  assert.equal(app.querySelector('.site-header__cart-count').textContent, '3');
  assert.deepEqual(destinations, []);
});

function mountCartWithTwoItems(onCartChange) {
  basket = [9, 10].map((id) => ({
    ...product, id, pictureUrl: product.pictureUrls[0], price: product.priceResult, count: 2,
  }));
  const page = document.createElement('main');
  page.innerHTML = '<button class="site-header__icon--cart"><span class="site-header__cart-count"></span></button><div id="cart-panel" hidden></div>';
  app.replaceChildren(page);
  return initCart(page, '42', onCartChange);
}

test('a saved change survives a failed read and unsent basket edits settle', async (t) => {
  const refreshed = [];
  const cart = mountCartWithTwoItems((id) => refreshed.push(id));
  await tick();
  const patch = Promise.withResolvers();
  pendingPatch = patch.promise;
  const first = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  const newer = cart.setProductQuantity(9, 4);
  const secondProduct = cart.setProductQuantity(10, 5);
  basketFails = true;
  patch.resolve();
  pendingPatch = null;
  await tick();
  const result = await Promise.race([Promise.all([first, newer, secondProduct]), tick()]);
  assert.deepEqual(result, [true, false, false]);
  assert.equal(refreshed.at(-1), null);
  assert.equal(cart.getProductQuantity(9), 3);
  assert.equal(cart.getProductQuantity(10), 2);
  assert.equal(cart.isUpdating(), false);
  assert.equal(cart.canCheckout(), false);
  assert.match(cart.getErrorMessage(), /Повторите загрузку/);

  t.mock.timers.tick(5000);
  await tick();
  assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, 1);
  assert.ok(requests.filter(({ path }) => path.endsWith('/basket/is_valid')).length >= 2);

  basketFails = false;
  await cart.reloadCart();
  const retry = cart.setProductQuantity(10, 3);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await Promise.race([retry, tick()]), true);
  assert.deepEqual(basket.map(({ count }) => count), [3, 3]);
});

test('a failed write settles the queue and restores the last confirmed cart', async (t) => {
  const cart = mountCartWithTwoItems();
  await tick();
  patchStatus = 503;
  const first = cart.setProductQuantity(9, 3);
  const second = cart.setProductQuantity(10, 3);
  t.mock.timers.tick(500);
  await tick();
  assert.deepEqual(await Promise.race([Promise.all([first, second]), tick()]), [false, false]);
  assert.deepEqual(cart.getItems().map(({ quantity }) => quantity), [2, 2]);
  assert.equal(cart.isUpdating(), false);
  await cart.reloadCart();
  assert.equal(cart.getErrorMessage(), '');
});

test('ordinary cart minus decrements the quantity with one debounced PATCH', async (t) => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 3 }];
  await renderProductPage(app, 9, () => {});
  await tick();
  const before = requests.filter((request) => request.path.endsWith('/basket/products/9') && request.options.method === 'PATCH').length;
  document.querySelector('.cart-item__decrease').click();
  assert.equal(document.querySelector('.cart-item__quantity').value, '2');
  t.mock.timers.tick(499);
  await tick();
  assert.equal(requests.filter((request) => request.path.endsWith('/basket/products/9') && request.options.method === 'PATCH').length, before);
  t.mock.timers.tick(1);
  await tick();
  await tick();
  const patches = requests.filter((request) => request.path.endsWith('/basket/products/9') && request.options.method === 'PATCH');
  assert.equal(patches.length, before + 1);
  assert.deepEqual(JSON.parse(patches.at(-1).options.body), { count: 2 });
  assert.equal(basket[0].count, 2);
});

test('debounce resets when quantity changes before 500ms', async (t) => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 2 }];
  await renderProductPage(app, 9, () => {});
  await tick();
  changeDetailQuantity(3);
  t.mock.timers.tick(299);
  changeDetailQuantity(4);
  const before = requests.filter((request) => request.path.endsWith('/basket/products/9') && request.options.method === 'PATCH').length;
  t.mock.timers.tick(1);
  await tick();
  assert.equal(requests.filter((request) => request.path.endsWith('/basket/products/9') && request.options.method === 'PATCH').length, before);
  t.mock.timers.tick(500);
  await tick();
  await tick();
  await tick();
  const patches = requests.filter((request) => request.path.endsWith('/basket/products/9') && request.options.method === 'PATCH');
  assert.equal(patches.length, before + 1);
  assert.deepEqual(JSON.parse(patches.at(-1).options.body), { count: 4 });
});

test('is_valid refreshes every 5 seconds and stops when the page is removed', async (t) => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 1 }];
  validityUnavailable = [9];
  await renderProductPage(app, 9, () => {});
  await tick();
  const validityRequests = () => requests.filter((request) => request.path.endsWith('/basket/is_valid'));
  assert.equal(validityRequests().length, 1);
  assert.equal(document.querySelector('#cart-panel').hidden, true);
  assert.equal(document.querySelector('.site-header__cart-count').textContent, '!');
  assert.equal(purchaseControl('.product-card__increase').disabled, true);
  assert.match(purchaseControl('.product-card__stock-warning').textContent, /наличии/);

  const indicator = document.querySelector('.site-header__cart-count');
  indicator.classList.remove('site-header__cart-count--shake');
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(validityRequests().length, 2);
  assert.equal(indicator.classList.contains('site-header__cart-count--shake'), true);

  validityUnavailable = [];
  t.mock.timers.tick(4999);
  await tick();
  assert.equal(validityRequests().length, 2);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(validityRequests().length, 3);
  assert.equal(document.querySelector('.site-header__cart-count').textContent, '1');
  assert.equal(purchaseControl('.product-card__increase').disabled, false);

  app.replaceChildren();
  const before = validityRequests().length;
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(validityRequests().length, before);
});

test('cart polling pauses while hidden, resumes on visibility and never overlaps', async (t) => {
  let hidden = true;
  t.mock.getter(document, 'hidden', () => hidden);
  const validityRequests = () => requests.filter(({ path }) => path.endsWith('/basket/is_valid')).length;
  const visibility = (value) => {
    hidden = value;
    document.dispatchEvent(new dom.window.Event('visibilitychange'));
  };
  basket = [{ ...product, pictureUrl: product.pictureUrls[0], price: product.priceResult, count: 2 }];
  const slow = Promise.withResolvers();
  pendingValidity = slow.promise;
  await renderProductPage(app, 9, () => {});
  await tick();
  t.mock.timers.tick(10000);
  assert.equal(validityRequests(), 0);

  visibility(false);
  await tick();
  assert.equal(validityRequests(), 1);
  t.mock.timers.tick(15000);
  await tick();
  assert.equal(validityRequests(), 1);
  visibility(true);
  visibility(false);
  await tick();
  assert.equal(validityRequests(), 1);

  visibility(true);
  pendingValidity = null;
  slow.resolve();
  await tick();
  t.mock.timers.tick(5000);
  assert.equal(validityRequests(), 1);
  visibility(false);
  await tick();
  assert.equal(validityRequests(), 2);

  validityFails = true;
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(validityRequests(), 3);
  validityFails = false;
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(validityRequests(), 4);

  app.replaceChildren();
  visibility(true);
  visibility(false);
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(validityRequests(), 4);
});

for (const availableCount of [0, 2]) {
  test(`is_valid keeps the basket count unchanged at ${availableCount} until minus is pressed`, async (t) => {
    basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
      price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 3 }];
    validityUnavailable = [{ id: 9, newAvailableCount: availableCount }];
    await renderProductPage(app, 9, () => {});
    await tick();
    const mutations = () => requests.filter(({ path, options }) => path.includes('/basket/products') && options.method !== 'GET');
    assert.equal(document.querySelectorAll('.cart-item').length, 1);
    assert.equal(document.querySelector('.cart-item__quantity').value, '3');
    assert.equal(basket[0].count, 3);
    t.mock.timers.tick(499);
    await tick();
    assert.equal(mutations().length, 0);
    document.querySelector('.cart-item__decrease').click();
    assert.equal(document.querySelector('.cart-item__quantity')?.value ?? '0', String(availableCount));
    assert.equal(basket[0].count, 3);
    t.mock.timers.tick(499);
    await tick();
    assert.equal(mutations().length, 0);
    t.mock.timers.tick(1);
    await tick();
    await tick();
    assert.deepEqual(mutations().map(({ path, options }) => ({ path, method: options.method, body: JSON.parse(options.body) })),
      [{ path: '/api/v1/buyers/42/basket/products/9', method: 'PATCH', body: { count: availableCount } }]);
    assert.equal(basket[0]?.count ?? 0, availableCount);
    if (availableCount === 2) {
      assert.equal(document.querySelector('.product-page__purchase .product-card__stock-warning').textContent.trim(), 'В наличии: 2 шт.');
      assert.equal(document.querySelector('.product-bar .product-card__stock-warning').textContent.trim(), 'В наличии: 2 шт.');
    }
    t.mock.timers.tick(10000);
    await tick();
    assert.equal(mutations().length, 1);
  });
}

test('catalog shows the same availability warning as the basket', async (t) => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 3 }];
  validityUnavailable = [{ id: 9, newAvailableCount: 2 }];
  renderCatalogPage(app);
  await tick();
  const warning = () => document.querySelector('.product-card__stock-warning').textContent.trim();
  assert.equal(document.querySelector('.product-card__quantity').value, '3');
  assert.match(warning(), /допустимое количество: 2/);
  validityUnavailable = [9];
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(warning(), 'Товара в наличии больше нет');
  validityUnavailable = [];
  t.mock.timers.tick(5000);
  await tick();
  // The committed count is still 3, so a valid basket rules out the previous zero stock.
  assert.equal(warning(), '');
  assert.equal(document.querySelector('.product-card__increase').disabled, false);
});

test('catalog shows the stock reported by is_valid after reducing the quantity', async () => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 3 }];
  catalogPages = [{ products: [{ ...product, availableCount: 5 }], nextCursor: '' }];
  validityUnavailable = [{ id: 9, newAvailableCount: 2 }];
  try {
    renderCatalogPage(app);
    await tick();
    document.querySelector('.product-card__decrease').click();
    assert.equal(document.querySelector('.product-card__quantity').value, '2');
    assert.equal(document.querySelector('.product-card__stock-warning').textContent.trim(), 'В наличии: 2 шт.');
  } finally {
    catalogPages = null;
  }
});

test('catalog warns only after an attempt to exceed available stock', async (t) => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 1 }];
  catalogPages = [{ products: [{ ...product, availableCount: 2 }], nextCursor: '' }];
  try {
    renderCatalogPage(app);
    await tick();
    const warning = () => document.querySelector('.product-card__stock-warning').textContent.trim();
    const quantity = () => document.querySelector('.product-card__quantity').value;
    document.querySelector('.product-card__increase').click();
    assert.equal(quantity(), '2');
    assert.equal(warning(), 'В наличии: 2 шт.');
    const requestsBefore = requests.length;
    detailProduct = { ...product, availableCount: 2 };
    const input = document.querySelector('.product-card__quantity');
    input.value = '3';
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await tick();
    assert.equal(quantity(), '2');
    assert.equal(warning(), 'В наличии больше нет');
    assert.equal(requests.length, requestsBefore + 1);
    assert.equal(requests.at(-1).options.cache, 'no-store');
    t.mock.timers.tick(3999);
    await tick();
    assert.equal(warning(), 'В наличии больше нет');
    const currentInput = document.querySelector('.product-card__quantity');
    currentInput.value = '3';
    currentInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await tick();
    t.mock.timers.tick(3999);
    await tick();
    assert.equal(warning(), 'В наличии больше нет');
    t.mock.timers.tick(1);
    await tick();
    assert.equal(warning(), 'В наличии: 2 шт.');
    document.querySelector('.product-card__decrease').click();
    assert.equal(quantity(), '1');
    assert.equal(warning(), 'В наличии: 2 шт.');
  } finally {
    catalogPages = null;
  }
});

test('updated availability becomes the limit after reducing the basket quantity', async (t) => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 3 }];
  catalogPages = [{ products: [{ ...product, availableCount: 5 }], nextCursor: '' }];
  validityUnavailable = [{ id: 9, newAvailableCount: 2 }];
  try {
    renderCatalogPage(app);
    await tick();
    assert.equal(document.querySelector('.product-card__quantity').value, '3');
    assert.match(document.querySelector('.product-card__stock-warning').textContent, /допустимое количество: 2/);
    assert.equal(document.querySelector('.product-card__increase').disabled, true);
    document.querySelector('.product-card__decrease').click();
    assert.equal(document.querySelector('.product-card__quantity').value, '2');
    t.mock.timers.tick(500);
    await tick();
    await tick();
    assert.equal(basket[0].count, 2);
    document.querySelector('.product-card__increase').click();
    assert.equal(document.querySelector('.product-card__quantity').value, '2');
    assert.equal(document.querySelector('.product-card__stock-warning').textContent.trim(), 'В наличии: 2 шт.');
    validityUnavailable = [];
    t.mock.timers.tick(5000);
    await tick();
    const patchesBefore = requests.filter(({ options }) => options.method === 'PATCH').length;
    document.querySelector('.product-card__increase').click();
    assert.equal(document.querySelector('.product-card__quantity').value, '2');
    assert.equal(document.querySelector('.product-card__stock-warning').textContent.trim(), 'В наличии: 2 шт.');
    t.mock.timers.tick(500);
    await tick();
    assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, patchesBefore);
  } finally {
    catalogPages = null;
  }
});

test('cart and order product links keep controls separate', () => {
  const cart = document.createElement('div');
  cart.innerHTML = cartItemsTemplate({ items: [{ id: 9, title: 'Speaker', image: '/one.jpg', price: '85,49 ₽', quantity: 2 }], canUseCart: true });
  assert.equal(cart.querySelectorAll('a[href="/products/9/speaker"][data-product-link]').length, 2);
  assert.equal(cart.querySelector('a button'), null);
  const orders = document.createElement('div');
  orders.innerHTML = ordersListTemplate({ orders: [{ id: 1, products: [{ productId: 9, name: 'Speaker', pictures: ['/one.jpg'] }] }] });
  assert.equal(orders.querySelectorAll('a[href="/products/9/speaker"][data-product-link]').length, 2);
});

test('profile email distinguishes Cyrillic in both parts', () => {
  assert.equal(getProfileEmailError('имя@example.com', true), 'Используйте латинские буквы в адресе почты');
  assert.equal(getProfileEmailError('name@пример.рф', true), 'Используйте латинские буквы в адресе почты');
  assert.equal(getProfileEmailError('name@example.com', false), '');
  assert.equal(getProfileEmailError('broken', true), 'Проверьте адрес почты');
});

test('a concurrent purchase returns a structured stock limit and removes the catalog add button', async (t) => {
  rejectedPost = JSON.stringify({ availableCount: 0 });
  renderCatalogPage(app);
  await tick();
  const card = app.querySelector('[data-product-card]');
  const add = card.querySelector('.product-card__add-to-cart');
  add.focus();
  add.click();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(card.querySelector('.product-card__add-to-cart'), null);
  assert.equal(card.querySelector('[role="status"]').textContent.trim(), 'Нет в наличии');
  assert.equal(basket.length, 0);
  assert.equal(document.activeElement, card.querySelector('[role="status"]'));
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(card.querySelector('.product-card__add-to-cart'), null);
});

test('a fresh validity check unlocks a restocked item without trusting stale catalog stock', async (t) => {
  basket = [{ ...product, pictureUrl: product.pictureUrls[0], price: product.priceResult, count: 3 }];
  catalogPages = [{ products: [{ ...product, availableCount: 2 }], nextCursor: '' }];
  validityUnavailable = [{ id: 9, newAvailableCount: 2 }];
  const plus = () => document.querySelector('.product-card__increase');
  try {
    renderCatalogPage(app);
    await tick();
    assert.equal(plus().disabled, true);
    validityUnavailable = [];
    validityFails = true;
    t.mock.timers.tick(5000);
    await tick();
    assert.equal(plus().disabled, true);

    validityFails = false;
    t.mock.timers.tick(5000);
    await tick();
    assert.equal(plus().disabled, false);

    patchStock = 4;
    plus().click();
    t.mock.timers.tick(500);
    await tick();
    assert.equal(basket[0].count, 4);

    const previousPatches = requests.filter(({ options }) => options.method === 'PATCH').length;
    plus().click();
    plus().click();
    plus().click();
    t.mock.timers.tick(500);
    await tick();
    assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, previousPatches + 1);
    assert.equal(basket[0].count, 4);
    assert.equal(document.querySelector('.product-card__quantity').value, '4');
    assert.equal(plus().disabled, true);
  } finally {
    catalogPages = null;
  }
});

test('a validity reply started before a stock rejection does not replace the new limit', async (t) => {
  const wait = Promise.withResolvers();
  pendingValidity = wait.promise;
  rejectedPost = JSON.stringify({ availableCount: 0 });
  renderCatalogPage(app);
  await tick();
  const card = app.querySelector('[data-product-card]');
  card.querySelector('.product-card__add-to-cart').click();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(card.querySelector('.product-card__add-to-cart'), null);

  validityUnavailable = [{ id: 9, newAvailableCount: 3 }];
  wait.resolve();
  await tick();
  assert.equal(card.querySelector('.product-card__add-to-cart'), null);
  assert.equal(basket.length, 0);
});

test('basket can exceed 99 units of one product but still stops at the available stock', async (t) => {
  basket = [{ ...product, pictureUrl: product.pictureUrls[0], price: product.priceResult, count: 99 }];
  detailProduct = { ...product, availableCount: 120 };
  patchStock = 120;
  await renderProductPage(app, 9, () => {});
  await tick();

  assert.equal(purchaseControl('.product-card__quantity').hasAttribute('max'), false);
  assert.equal(purchaseControl('.product-card__increase').disabled, false);
  purchaseControl('.product-card__increase').click();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(basket[0].count, 100);

  changeDetailQuantity(120);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(basket[0].count, 120);
  assert.equal(purchaseControl('.product-card__increase').disabled, false);

  const patches = () => requests.filter(({ options }) => options.method === 'PATCH').length;
  const before = patches();
  for (const invalid of [121, 1.5, 0, Number.MAX_SAFE_INTEGER + 1]) {
    changeDetailQuantity(invalid);
    await tick();
    t.mock.timers.tick(500);
    await tick();
  }
  assert.equal(patches(), before);
  assert.equal(basket[0].count, 120);
  assert.equal(purchaseControl('.product-card__quantity').value, '120');
});

test('stale catalog stock is only a hint and a fresh check lets a restocked item increase', async (t) => {
  basket = [{ ...product, pictureUrl: product.pictureUrls[0], price: product.priceResult, count: 2 }];
  catalogPages = [{ products: [{ ...product, availableCount: 2 }], nextCursor: '' }];
  detailProduct = { ...product, availableCount: 3 };
  patchStock = 3;
  const wait = Promise.withResolvers();
  pendingDetail = wait.promise;
  try {
    renderCatalogPage(app);
    await tick();
    const plus = () => document.querySelector('.product-card__increase');
    const requestsForStock = () => requests.filter(({ path }) => path.endsWith('/products/9')).length;
    assert.equal(plus().disabled, false);
    plus().click();
    assert.equal(plus().disabled, true);
    plus().click();
    plus().click();
    assert.equal(requestsForStock(), 1);
    assert.equal(document.querySelector('.product-card__quantity').value, '2');
    wait.resolve();
    await tick();
    t.mock.timers.tick(500);
    await tick();
    assert.equal(basket[0].count, 3);

    plus().click();
    await tick();
    t.mock.timers.tick(500);
    await tick();
    assert.equal(basket[0].count, 3);
    assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, 1);

    detailFails = true;
    plus().click();
    await tick();
    assert.equal(basket[0].count, 3);
    assert.match(document.querySelector('.product-card__stock-warning').textContent, /Не удалось проверить наличие/);

    detailFails = false;
    detailProduct = { ...product, availableCount: 4 };
    plus().click();
    await tick();
    t.mock.timers.tick(500);
    await tick();
    assert.equal(basket[0].count, 3);
    assert.equal(document.querySelector('.product-card__quantity').value, '3');
    assert.equal(plus().disabled, true);
  } finally {
    catalogPages = null;
  }
});

test('a late stock check does not overwrite a newer quantity edit', async (t) => {
  basket = [{ ...product, pictureUrl: product.pictureUrls[0], price: product.priceResult, count: 2 }];
  catalogPages = [{ products: [{ ...product, availableCount: 2 }], nextCursor: '' }];
  detailProduct = { ...product, availableCount: 3 };
  const wait = Promise.withResolvers();
  pendingDetail = wait.promise;
  try {
    renderCatalogPage(app);
    await tick();
    document.querySelector('.product-card__increase').click();
    document.querySelector('.product-card__decrease').click();
    t.mock.timers.tick(500);
    await tick();
    assert.equal(basket[0].count, 1);

    wait.resolve();
    await tick();
    t.mock.timers.tick(500);
    await tick();
    assert.equal(basket[0].count, 1);
    assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, 1);
  } finally {
    catalogPages = null;
  }
});

test('a generic 422 does not mark the product out of stock', async (t) => {
  rejectedPost = JSON.stringify({ errMessage: 'invalid' });
  renderCatalogPage(app);
  await tick();
  const card = app.querySelector('[data-product-card]');
  card.querySelector('.product-card__add-to-cart').click();
  t.mock.timers.tick(500);
  await tick();
  assert.ok(card.querySelector('.product-card__add-to-cart'));
  assert.doesNotMatch(card.querySelector('[role="status"]').textContent, /Нет в наличии/);
});
