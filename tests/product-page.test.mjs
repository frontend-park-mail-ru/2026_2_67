import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost:8081/' });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLAnchorElement',
  'HTMLInputElement', 'HTMLImageElement', 'Element', 'Node', 'localStorage', 'sessionStorage']) {
  globalThis[key] = dom.window[key];
}
globalThis.Handlebars = Handlebars;
const tokenFor = (id) => `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, UserID: id })).toString('base64url')}.x`;
let loginUserId = 42;

let basket = [];
let basketSumResult = null;
let basketFails = false;
let basketResponseOverride = null;
let validityResponseOverride = null;
let patchFails = false;
let mutationStatus = 200;
let mutationStatuses = [];
let loseMutationResponse = false;
let skipMutation = false;
let validityUnavailable = [];
let validityFails = false;
let pendingPost = null;
let pendingPatch = null;
let pendingBasket = null;
let pendingValidity = null;
let pendingPreview = null;
let detailProduct = null;
let catalogPages = null;
const requests = [];
const product = { id: 9, name: 'Speaker', pictureUrls: ['/one.jpg', '/two.jpg'], priceResult: 85.49,
  sellerName: 'AppleVibe', rating: 0, reviewsCount: 0 };
globalThis.fetch = async (url, options = {}) => {
  const path = String(url);
  if (path.startsWith('file:')) return new Response(readFileSync(new URL(path), 'utf8'));
  requests.push({ path, options });
  if (path.endsWith('/auth/login')) return Response.json({ accessToken: tokenFor(loginUserId), userId: loginUserId });
  if (path.endsWith('/auth/logout')) return new Response(null, { status: 200 });
  if (path.endsWith('/profile')) return Response.json({ name: 'Покупатель' });
  if (path.endsWith('/pickup_points')) return Response.json({ pickupPoints: [{ id: 1, longitude: 37, latitude: 55 }] });
  if (path.endsWith('/basket/preview')) {
    if (pendingPreview) await pendingPreview;
    return Response.json({ products: [], expectedDeliveryDate: '2026-12-10', pickupPoint: { longitude: 37, latitude: 55 },
      price: 1600, priceResult: 1600, priceWithDiscount: 1600, priceWithPromocode: 1600 });
  }
  if (path.endsWith('/orders/')) return Response.json({ orderId: 1 });
  if (path.endsWith('/basket/is_valid')) {
    const invalid = validityUnavailable.map((item) => typeof item === 'number' ? { id: item, newAvailableCount: 0 } : item)
      .filter((item) => (basket.find((product) => product.id === item.id)?.count ?? 0) > item.newAvailableCount);
    const response = validityResponseOverride ? Response.json(validityResponseOverride, { status: 422 })
      : validityFails ? new Response(null, { status: 503 })
        : invalid.length ? Response.json({ products: invalid }, { status: 422 }) : new Response(null, { status: 200 });
    if (pendingValidity) await pendingValidity;
    return response;
  }
  if (path.endsWith('/basket')) {
    if (basketFails) return new Response(null, { status: 502 });
    const response = Response.json(basketResponseOverride ?? { basketProducts: basket.map((item) => ({ category: '', discount: 0, ...item })),
      basketSum: basket.reduce((sum, item) => sum + item.price * item.count, 0),
      basketSumResult: basketSumResult ?? basket.reduce((sum, item) => sum + item.priceResult * item.count, 0) });
    if (pendingBasket) await pendingBasket;
    return response;
  }
  if (path.endsWith('/basket/products') && options.method === 'POST') {
    if (pendingPost) await pendingPost;
    const status = mutationStatuses.shift() ?? mutationStatus;
    if (status >= 400 && status < 500) return new Response(null, { status });
    if (skipMutation) throw new TypeError('Network unavailable');
    const body = JSON.parse(options.body);
    const source = rememberedProduct(body.productId) ?? product;
    const existing = basket.find((item) => item.id === body.productId);
    if (existing) existing.count += body.count;
    else basket.push({ id: body.productId, category: '', name: source.name, pictureUrl: source.pictureUrls[0],
      price: source.price ?? source.priceResult, discount: source.price ? Math.round((1 - source.priceResult / source.price) * 100) : 0,
      priceResult: source.priceResult, count: body.count });
    if (loseMutationResponse) throw new TypeError('Response lost');
    return new Response(null, { status });
  }
  if (path.endsWith('/basket/products/9') && options.method === 'PATCH') {
    if (pendingPatch) await pendingPatch;
    if (patchFails) return new Response(null, { status: 422 });
    const status = mutationStatuses.shift() ?? mutationStatus;
    if (status >= 400 && status < 500) return new Response(null, { status });
    if (skipMutation) throw new TypeError('Network unavailable');
    const count = JSON.parse(options.body).count;
    if (count === 0) basket = basket.filter((item) => item.id !== 9);
    else basket.find((item) => item.id === 9).count = count;
    if (loseMutationResponse) throw new TypeError('Response lost');
    return new Response(null, { status });
  }
  if (path.endsWith('/products/9') && detailProduct) return Response.json({ product: detailProduct });
  if (path.startsWith('/api/v1/products') && catalogPages) {
    return Response.json(path.includes('cursor=') ? catalogPages[1] : catalogPages[0]);
  }
  if (path.startsWith('/api/v1/products')) return Response.json({ products: [product], nextCursor: '' });
  throw new Error(`Unexpected request: ${path}`);
};

const { productUrl } = await import('../public/js/shared/product-url.ts');
Handlebars.registerHelper('productUrl', productUrl);
const { loadTemplates } = await import('../public/js/templates/templates.ts');
const { rememberProducts, rememberedProduct } = await import('../public/js/data/product-session.ts');
const { renderProductPage } = await import('../public/js/pages/product/product-page.ts');
const { renderCatalogPage } = await import('../public/js/pages/catalog/catalog.ts');
const { renderCartPage } = await import('../public/js/pages/cart/cart-page.ts');
const { renderCheckoutPage } = await import('../public/js/pages/checkout/checkout-page.ts');
const { initCart } = await import('../public/js/components/cart/cart.ts');
const { resetCartState, getCartSession } = await import('../public/js/components/cart/cart-state.ts');
const { clearStockState, STOCK_MAX_AGE_MS } = await import('../public/js/components/cart/stock-state.ts');
const { formatMoney } = await import('../public/js/shared/format-money.ts');
const { getProfileEmailError } = await import('../public/js/shared/forms/validation.ts');
const cartItemsTemplate = Handlebars.compile(readFileSync(new URL('../public/js/templates/cart-items.hbs', import.meta.url), 'utf8'));
const ordersListTemplate = Handlebars.compile(readFileSync(new URL('../public/js/templates/orders-list.hbs', import.meta.url), 'utf8'));
await loadTemplates();
const { login, logout } = await import('../public/js/shared/auth.ts');
await login('buyer@example.com', 'password');
const app = document.querySelector('#app');
const tick = () => new Promise((resolve) => setImmediate(resolve));

test.beforeEach((t) => {
  resetCartState();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  requests.length = 0;
  clearStockState();
  basket = [];
  basketFails = false;
  basketResponseOverride = null;
  validityResponseOverride = null;
  basketSumResult = null;
  validityUnavailable = [];
  validityFails = false;
  patchFails = false;
  mutationStatus = 200;
  mutationStatuses = [];
  loseMutationResponse = false;
  skipMutation = false;
  pendingPost = null;
  pendingPatch = null;
  pendingBasket = null;
  pendingValidity = null;
  pendingPreview = null;
  loginUserId = 42;
});

test.afterEach(() => {
  resetCartState();
  app.replaceChildren();
});

function mountCart(userId = '42', onChange = () => {}) {
  app.innerHTML = '<div><button class="site-header__icon--cart"><span class="site-header__cart-count"></span></button><div id="cart-panel"></div></div>';
  return initCart(app.firstElementChild, userId, onChange);
}

function seedBasket() {
  rememberProducts([product]);
  basket = [{ id: 9, name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, priceResult: product.priceResult, count: 2 }];
}

function basketRequestCounts() {
  return {
    POST: requests.filter(({ path, options }) => path.includes('/basket/products') && options.method === 'POST').length,
    PATCH: requests.filter(({ path, options }) => path.includes('/basket/products') && options.method === 'PATCH').length,
    GET: requests.filter(({ path }) => path.endsWith('/basket')).length,
  };
}

test('a queued target is validated against stock learned after the preceding 422 without another rejected write', async (t) => {
  seedBasket();
  basket[0].count = 10;
  const cart = mountCart();
  await tick();
  let release;
  pendingPatch = new Promise((resolve) => { release = resolve; });
  mutationStatus = 422;
  const first = cart.setProductQuantity(9, 9);
  t.mock.timers.tick(500);
  await tick();
  const newer = cart.setProductQuantity(9, 8);
  t.mock.timers.tick(500);
  validityUnavailable = [{ id: 9, newAvailableCount: 3 }];
  release();
  pendingPatch = null;
  await tick();
  assert.equal(await first, false);
  assert.equal(await newer, false);
  assert.equal(cart.getProductQuantity(9), 10);
  assert.equal(cart.getCheckedAvailableCount(9), 3);
  assert.match(cart.getErrorMessage(), /наличии/);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 1 });
});

for (const fault of ['negative-price', 'fractional-count', 'duplicate-id', 'negative-total']) {
  test(`invalid basket response (${fault}) cannot replace the last confirmed snapshot`, async () => {
    seedBasket();
    const cart = mountCart();
    await tick();
    const total = cart.getDisplayTotal();
    const items = basket.map((item) => ({ ...item }));
    if (fault === 'negative-price') items[0].priceResult = -1;
    if (fault === 'fractional-count') items[0].count = 1.5;
    if (fault === 'duplicate-id') items.push({ ...items[0] });
    basketResponseOverride = { basketProducts: items, basketSumResult: fault === 'negative-total' ? -1 : 170.98 };
    await cart.reloadCart();
    assert.equal(cart.getProductQuantity(9), 2);
    assert.equal(cart.getDisplayTotal(), total);
    assert.equal(cart.canUseCart(), false);
    basketResponseOverride = null;
    await cart.reloadCart();
    assert.equal(cart.canUseCart(), true);
    assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 0, GET: 3 });
  });
}

test('malformed validity responses preserve the last valid stock warning', async (t) => {
  seedBasket();
  validityUnavailable = [9];
  const cart = mountCart();
  await tick();
  validityResponseOverride = { products: [{ id: 9, newAvailableCount: -1 }] };
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(cart.getCheckedAvailableCount(9), 0);
  assert.equal(cart.isIncreaseDisabled(9), true);
  assert.match(cart.getDisplayItems()[0].stockWarning, /наличии/);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 0, GET: 1 });
});

test('a late validity response from before a successful mutation cannot restore an obsolete limit', async (t) => {
  seedBasket();
  let release;
  validityUnavailable = [9];
  pendingValidity = new Promise((resolve) => { release = resolve; });
  const cart = mountCart();
  await tick();
  const saved = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await saved, true);
  release();
  pendingValidity = null;
  await tick();
  assert.equal(cart.getCheckedAvailableCount(9), undefined);
  assert.equal(cart.isIncreaseDisabled(9), false);
  assert.equal(cart.getProductQuantity(9), 3);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 2 });
});

test('different products share one mutation queue and each successful write has exactly one GET', async (t) => {
  rememberProducts([product, { ...product, id: 10, name: 'Other', price: 250, priceResult: 200 }]);
  const cart = mountCart();
  await tick();
  let release;
  pendingPost = new Promise((resolve) => { release = resolve; });
  const first = cart.addProductQuantity(9, 1);
  const second = cart.addProductQuantity(10, 1);
  t.mock.timers.tick(500);
  await tick();
  assert.deepEqual(basketRequestCounts(), { POST: 1, PATCH: 0, GET: 1 });
  release();
  pendingPost = null;
  await tick();
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.equal(cart.getDisplayTotal(), formatMoney(285.49));
  assert.deepEqual(basketRequestCounts(), { POST: 2, PATCH: 0, GET: 3 });
});

test('checkout rechecks cart readiness after preview instead of ordering during pending quantity changes', async (t) => {
  seedBasket();
  basketSumResult = 1600;
  const previousAbort = globalThis.AbortController;
  const previousResize = globalThis.ResizeObserver;
  const previousMutation = globalThis.MutationObserver;
  globalThis.AbortController = dom.window.AbortController;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.MutationObserver = dom.window.MutationObserver;
  try {
    renderCheckoutPage(app);
    await tick();
    app.querySelector('.checkout-page__pickup-button').click();
    await tick();
    const marker = app.querySelector('.checkout-page__pickup-marker-button');
    assert.ok(marker);
    marker.click();
    await tick();
    const submit = app.querySelector('.checkout-page__submit');
    assert.equal(submit.disabled, false);
    let release;
    pendingPreview = new Promise((resolve) => { release = resolve; });
    submit.click();
    const saved = getCartSession('42').setProductQuantity(9, 3);
    release();
    pendingPreview = null;
    await tick();
    assert.equal(requests.filter(({ path }) => path.endsWith('/orders/')).length, 0);
    assert.match(app.querySelector('.checkout-page__order-status').textContent, /изменились/);
    t.mock.timers.tick(500);
    await tick();
    assert.equal(await saved, true);
  } finally {
    app.replaceChildren();
    await tick();
    globalThis.AbortController = previousAbort;
    globalThis.ResizeObserver = previousResize;
    globalThis.MutationObserver = previousMutation;
  }
});

for (const initiallyEmpty of [false, true]) {
  test(`returning to the confirmed count before debounce sends no write or extra GET, initially empty=${initiallyEmpty}`, async (t) => {
    seedBasket();
    if (initiallyEmpty) basket = [];
    const cart = mountCart();
    await tick();
    const total = cart.getDisplayTotal();
    const first = cart.addProductQuantity(9, 1);
    if (initiallyEmpty) cart.removeProduct(9);
    else cart.changeProductQuantity(9, -1);
    t.mock.timers.tick(500);
    await tick();
    assert.equal(await first, false);
    assert.equal(cart.isUpdating(), false);
    assert.equal(cart.getProductQuantity(9), initiallyEmpty ? 0 : 2);
    assert.equal(cart.getDisplayTotal(), total);
    assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 0, GET: 1 });
  });
}

test('logout clears debounce, warning and polling timers as well as detached handlers', async (t) => {
  seedBasket();
  rememberProducts([{ ...product, availableCount: 3 }]);
  let changes = 0;
  const cart = mountCart('42', () => { changes += 1; });
  await tick();
  const saved = cart.setProductQuantity(9, 3);
  assert.equal(await cart.setProductQuantity(9, 4), false);
  const page = app.firstElementChild;
  const increase = page.querySelector('.cart-item__increase');
  await logout();
  assert.equal(await saved, false);
  const before = requests.length;
  const changesBefore = changes;
  increase.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  t.mock.timers.tick(30000);
  await tick();
  assert.equal(requests.length, before);
  assert.equal(changes, changesBefore);
  assert.equal(cart.getItems().length, 0);
  await login('buyer@example.com', 'password');
});

test('stored product metadata does not resurrect a stock limit after its in-memory observation is cleared', async () => {
  rememberProducts([{ ...product, availableCount: 0 }]);
  clearStockState();
  const cart = mountCart();
  await tick();
  assert.equal(cart.getCheckedAvailableCount(9), undefined);
  assert.equal(cart.isIncreaseDisabled(9), false);
  assert.equal(requests.filter(({ path }) => path.startsWith('/api/v1/products')).length, 0);
});

for (const view of ['catalog', 'product', 'cart']) {
  test(`${view} rejects invalid manual counts without sending or clamping them`, async (t) => {
    seedBasket();
    const snapshot = { ...product, availableCount: 3 };
    rememberProducts([snapshot]);
    catalogPages = [{ products: [snapshot], nextCursor: '' }];
    detailProduct = snapshot;
    try {
      if (view === 'catalog') renderCatalogPage(app);
      else if (view === 'product') await renderProductPage(app, 9, () => {});
      else renderCartPage(app);
      await tick();
      const input = app.querySelector(view === 'cart' ? '.cart-page__items .cart-item__quantity'
        : view === 'product' ? '.product-page__purchase .product-card__quantity' : '.product-card__quantity');
      for (const value of ['', '0', '-1', '1.5', '100', '4']) {
        input.focus();
        input.value = value;
        input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        await tick();
        assert.equal(input.value, '2', `invalid value: ${value}`);
        assert.equal(document.activeElement, input);
        assert.equal(app.querySelector('.site-header__cart-count').textContent, '2');
        assert.equal(app.querySelector('.cart-total__price').textContent, formatMoney(170.98));
      }
      t.mock.timers.tick(1000);
      await tick();
      assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 0, GET: 1 });
    } finally { catalogPages = null; detailProduct = null; }
  });

  test(`${view} retains focus and unfinished input during polling and completion of an older save`, async (t) => {
    seedBasket();
    if (view === 'catalog') renderCatalogPage(app);
    else if (view === 'product') await renderProductPage(app, 9, () => {});
    else renderCartPage(app);
    await tick();
    const input = app.querySelector(view === 'cart' ? '.cart-page__items .cart-item__quantity'
      : view === 'product' ? '.product-page__purchase .product-card__quantity' : '.product-card__quantity');
    input.focus();
    input.value = '';
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    t.mock.timers.tick(5000);
    await tick();
    assert.equal(document.activeElement, input);
    assert.equal(input.isConnected, true);
    assert.equal(input.value, '');
    assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 0, GET: 1 });
    let release;
    pendingPatch = new Promise((resolve) => { release = resolve; });
    input.value = '3';
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    t.mock.timers.tick(500);
    await tick();
    input.value = '4';
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    release();
    pendingPatch = null;
    await tick();
    assert.equal(document.activeElement, input);
    assert.equal(input.value, '4');
    assert.equal(app.querySelector('.site-header__cart-count').textContent, '3');
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    t.mock.timers.tick(500);
    await tick();
    assert.equal(document.activeElement, input);
    assert.equal(input.value, '4');
    assert.equal(app.querySelector('.site-header__cart-count').textContent, '4');
    assert.equal(app.querySelector('.cart-total__price').textContent, formatMoney(341.96));
    assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 2, GET: 3 });
  });
}

test('manual decrease above known stock is rejected instead of silently clamped or sent', async (t) => {
  seedBasket();
  basket[0].count = 5;
  validityUnavailable = [{ id: 9, newAvailableCount: 2 }];
  renderCartPage(app);
  await tick();
  const input = app.querySelector('.cart-page__items .cart-item__quantity');
  input.value = '4';
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await tick();
  assert.equal(input.value, '5');
  t.mock.timers.tick(500);
  await tick();
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 0, GET: 1 });
  input.value = '2';
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  t.mock.timers.tick(500);
  await tick();
  assert.equal(basket[0].count, 2);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 2 });
});

test('all views use the basket price bundle without combining its unit price with a catalog discount', async () => {
  seedBasket();
  Object.assign(basket[0], { price: 200, priceResult: 150, discount: 25 });
  detailProduct = { ...product, price: 100, priceResult: 85 };
  catalogPages = [{ products: [detailProduct], nextCursor: '' }];
  try {
    await renderProductPage(app, 9, () => {});
    await tick();
    assert.equal(app.querySelector('.product-page__price span').textContent, formatMoney(150));
    assert.equal(app.querySelector('.product-page__price del').textContent, formatMoney(200));
    assert.equal(app.querySelector('.product-page__discount').textContent, '−25%');
    assert.equal(app.querySelector('.cart-item__price').textContent, formatMoney(300));
    renderCatalogPage(app);
    await tick();
    assert.equal(app.querySelector('.product-card__price span').textContent, formatMoney(150));
    assert.equal(app.querySelector('.product-card__price del').textContent, formatMoney(200));
    assert.equal(app.querySelector('.product-card__discount').textContent, '-25%');
    const cart = getCartSession('42');
    basket[0].priceResult = 200;
    basket[0].discount = 0;
    await cart.reloadCart();
    assert.equal(app.querySelector('.product-card__price span').textContent, formatMoney(200));
    assert.equal(app.querySelector('.product-card__price del'), null);
    assert.equal(app.querySelector('.product-card__discount'), null);
    renderCartPage(app);
    await tick();
    assert.equal(app.querySelector('.cart-page__total-price').textContent, formatMoney(400));
    assert.equal(app.querySelector('.cart-total__price').textContent, formatMoney(400));
  } finally { detailProduct = null; catalogPages = null; }
});

test('cached product stock expires without fetching products or blocking a new purchase forever', async (t) => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  rememberProducts([{ ...product, availableCount: 0 }]);
  const cart = mountCart();
  await tick();
  assert.equal(cart.isIncreaseDisabled(9), true);
  assert.equal(cart.getCheckedAvailableCount(9), 0);
  now += STOCK_MAX_AGE_MS;
  t.mock.timers.tick(STOCK_MAX_AGE_MS);
  await tick();
  assert.equal(cart.isIncreaseDisabled(9), false);
  assert.equal(cart.getCheckedAvailableCount(9), undefined);
  assert.equal(requests.filter(({ path }) => path.startsWith('/api/v1/products')).length, 0);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 0, GET: 1 });
  const saved = cart.addProductQuantity(9, 1);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await saved, true);
});

test('rejected quantity expires as a hint without becoming an exact stock count', async (t) => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  seedBasket();
  const cart = mountCart();
  await tick();
  mutationStatus = 422;
  const rejected = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await rejected, false);
  assert.equal(cart.isIncreaseDisabled(9), true);
  assert.equal(cart.getCheckedAvailableCount(9), undefined);
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket/is_valid')).length, 2);
  now += 5000;
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(cart.isIncreaseDisabled(9), false);
  mutationStatus = 200;
  const saved = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await saved, true);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 2, GET: 2 });
});

test('PATCH 422 on a decrease refreshes stock, preserves the count, and allows correction or deletion', async (t) => {
  seedBasket();
  basket[0].count = 10;
  basketSumResult = 1600;
  const cart = mountCart();
  await tick();
  assert.equal(cart.canCheckout(), true);
  validityUnavailable = [{ id: 9, newAvailableCount: 3 }];
  mutationStatus = 422;
  const rejected = cart.setProductQuantity(9, 9);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await rejected, false);
  assert.equal(cart.getProductQuantity(9), 10);
  assert.equal(cart.getCheckedAvailableCount(9), 3);
  assert.equal(cart.isIncreaseDisabled(9), true);
  assert.equal(cart.canCheckout(), false);
  assert.match(cart.getErrorMessage(), /наличии/);
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket/is_valid')).length, 2);
  mutationStatus = 200;
  cart.changeProductQuantity(9, -1);
  assert.equal(cart.getProductQuantity(9), 3);
  t.mock.timers.tick(500);
  await tick();
  cart.removeProduct(9);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(basket.length, 0);
  assert.deepEqual(requests.filter(({ options }) => options.method === 'PATCH').map(({ options }) => JSON.parse(options.body).count), [9, 3, 0]);
});

test('expired validation hints unblock the view even when later validity requests fail', async (t) => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  seedBasket();
  validityUnavailable = [{ id: 9, newAvailableCount: 0 }];
  await renderProductPage(app, 9, () => {});
  await tick();
  assert.equal(app.querySelector('.product-page__purchase .product-card__increase').disabled, true);
  validityFails = true;
  now += STOCK_MAX_AGE_MS;
  t.mock.timers.tick(STOCK_MAX_AGE_MS);
  await tick();
  assert.equal(app.querySelector('.product-page__purchase .product-card__increase').disabled, false);
  assert.equal(app.querySelector('.site-header__cart-count').textContent, '2');
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 0, GET: 1 });
});

for (const method of ['POST', 'PATCH']) {
  test(`explicit ${method} rejection rolls back without a recovery GET`, async (t) => {
    seedBasket();
    if (method === 'POST') basket = [];
    const cart = mountCart();
    await tick();
    const total = cart.getDisplayTotal();
    mutationStatus = 422;
    const saved = cart.addProductQuantity(9, 1);
    t.mock.timers.tick(500);
    await tick();
    assert.equal(await saved, false);
    assert.equal(cart.getProductQuantity(9), method === 'POST' ? 0 : 2);
    assert.equal(cart.getDisplayTotal(), total);
    assert.equal(cart.canUseCart(), true);
    assert.deepEqual(basketRequestCounts(), { POST: Number(method === 'POST'), PATCH: Number(method === 'PATCH'), GET: 1 });
  });

  test(`successful ${method} with a failed GET is accepted and only reading is retried`, async (t) => {
    seedBasket();
    if (method === 'POST') basket = [];
    const cart = mountCart();
    await tick();
    const total = cart.getDisplayTotal();
    basketFails = true;
    const saved = cart.addProductQuantity(9, 1);
    t.mock.timers.tick(500);
    await tick();
    assert.equal(await saved, true);
    assert.equal(basket[0].count, method === 'POST' ? 1 : 3);
    assert.equal(cart.getProductQuantity(9), method === 'POST' ? 0 : 2);
    assert.equal(cart.getDisplayTotal(), total);
    assert.equal(cart.canUseCart(), false);
    assert.match(cart.getErrorMessage(), /принято сервером/);
    basketFails = false;
    await cart.reloadCart();
    t.mock.timers.tick(1000);
    await tick();
    assert.equal(cart.getProductQuantity(9), basket[0].count);
    assert.equal(cart.canUseCart(), true);
    assert.deepEqual(basketRequestCounts(), { POST: Number(method === 'POST'), PATCH: Number(method === 'PATCH'), GET: 3 });
  });
}

test('explicit rejection preserves a newer target for the same product', async (t) => {
  seedBasket();
  const cart = mountCart();
  await tick();
  let release;
  pendingPatch = new Promise((resolve) => { release = resolve; });
  mutationStatuses = [409, 200];
  const first = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  const newer = cart.setProductQuantity(9, 4);
  t.mock.timers.tick(500);
  release();
  pendingPatch = null;
  await tick();
  assert.equal(await first, false);
  assert.equal(await newer, true);
  assert.equal(cart.getProductQuantity(9), 4);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 2, GET: 2 });
});

for (const applied of [false, true]) {
  test(`lost POST response is reconciled without replay, server applied=${applied}`, async (t) => {
    rememberProducts([product]);
    const cart = mountCart();
    await tick();
    skipMutation = !applied;
    loseMutationResponse = applied;
    const saved = cart.addProductQuantity(9, 1);
    t.mock.timers.tick(500);
    await tick();
    assert.equal(await saved, false);
    assert.equal(cart.getProductQuantity(9), Number(applied));
    assert.equal(cart.getDisplayTotal(), formatMoney(applied ? product.priceResult : 0));
    assert.equal(cart.canUseCart(), true);
    t.mock.timers.tick(1000);
    await tick();
    assert.deepEqual(basketRequestCounts(), { POST: 1, PATCH: 0, GET: 2 });
  });
}

test('failed reconciliation keeps the confirmed snapshot and exposes a read-only retry in the full cart', async (t) => {
  seedBasket();
  basketSumResult = 1600;
  const cart = mountCart();
  await tick();
  assert.equal(cart.canCheckout(), true);
  loseMutationResponse = true;
  basketFails = true;
  const saved = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await saved, false);
  assert.equal(basket[0].count, 3);
  assert.equal(cart.getProductQuantity(9), 2);
  assert.equal(cart.getDisplayTotal(), formatMoney(1600));
  assert.equal(cart.canCheckout(), false);
  assert.equal(await cart.setProductQuantity(9, 4), false);
  assert.match(cart.getErrorMessage(), /неизвестен/);
  renderCartPage(app);
  await tick();
  assert.equal(app.querySelector('.cart-page__items .cart-item__quantity').disabled, true);
  assert.equal(app.querySelector('.cart-page__checkout').getAttribute('aria-disabled'), 'true');
  t.mock.timers.tick(1000);
  await tick();
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 2 });
  // A failed manual retry also preserves the snapshot and does not send the write again.
  app.querySelector('.cart-page__items [data-cart-retry]').click();
  await tick();
  assert.equal(cart.getProductQuantity(9), 2);
  assert.equal(cart.getDisplayTotal(), formatMoney(1600));
  basketFails = false;
  basketSumResult = 1500;
  app.querySelector('.cart-page__items [data-cart-retry]').click();
  await tick();
  assert.equal(cart.getProductQuantity(9), 3);
  assert.equal(cart.getDisplayTotal(), formatMoney(1500));
  assert.equal(cart.canCheckout(), true);
  assert.equal(app.querySelector('.cart-page__checkout').getAttribute('aria-disabled'), 'false');
  assert.equal(app.querySelector('[data-cart-retry]'), null);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 4 });
});

test('a failed post-write GET pauses newer targets until a successful explicit reconciliation', async (t) => {
  seedBasket();
  const cart = mountCart();
  await tick();
  let release;
  pendingPatch = new Promise((resolve) => { release = resolve; });
  const first = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  const newer = cart.setProductQuantity(9, 4);
  t.mock.timers.tick(500);
  basketFails = true;
  release();
  pendingPatch = null;
  await tick();
  assert.equal(await first, true);
  assert.equal(cart.getProductQuantity(9), 2);
  t.mock.timers.tick(1000);
  await tick();
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 2 });
  basketFails = false;
  await cart.reloadCart();
  await tick();
  assert.equal(await newer, true);
  assert.equal(cart.getProductQuantity(9), 4);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 2, GET: 4 });
});

test('an unknown PATCH result does not replay the affected product, including newer optimistic input', async (t) => {
  seedBasket();
  const cart = mountCart();
  await tick();
  let release;
  pendingPatch = new Promise((resolve) => { release = resolve; });
  const first = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  const newer = cart.setProductQuantity(9, 4);
  t.mock.timers.tick(500);
  loseMutationResponse = true;
  release();
  pendingPatch = null;
  await tick();
  assert.equal(await first, false);
  assert.equal(await newer, false);
  assert.equal(cart.getProductQuantity(9), 3);
  t.mock.timers.tick(1000);
  await tick();
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 2 });
});

test('HTTP 503 after a committed write is treated as unknown, not as a rejection', async (t) => {
  seedBasket();
  const cart = mountCart();
  await tick();
  mutationStatus = 503;
  const saved = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await saved, false);
  assert.equal(cart.getProductQuantity(9), 3);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 2 });
});

test('a pending GET finishes before the next write, so its stale snapshot cannot overwrite the result', async (t) => {
  seedBasket();
  const cart = mountCart();
  await tick();
  let release;
  pendingBasket = new Promise((resolve) => { release = resolve; });
  const read = cart.reloadCart();
  const saved = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 0, GET: 2 });
  release();
  pendingBasket = null;
  await read;
  await tick();
  assert.equal(await saved, true);
  assert.equal(cart.getProductQuantity(9), 3);
  assert.equal(cart.getDisplayTotal(), formatMoney(256.47));
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 3 });
});

test('reload during PATCH joins its confirmation GET without making a parallel read', async (t) => {
  seedBasket();
  const cart = mountCart();
  await tick();
  let release;
  pendingPatch = new Promise((resolve) => { release = resolve; });
  const saved = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  const read = cart.reloadCart();
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 1 });
  release();
  pendingPatch = null;
  await read;
  assert.equal(await saved, true);
  assert.equal(cart.getProductQuantity(9), 3);
  assert.deepEqual(basketRequestCounts(), { POST: 0, PATCH: 1, GET: 2 });
});

test('navigation retains debounce, shares the latest target and disconnects the old view', async (t) => {
  seedBasket();
  basketSumResult = 160;
  let oldChanges = 0;
  const first = mountCart('42', () => { oldChanges += 1; });
  await tick();
  const firstSave = first.setProductQuantity(9, 3);
  t.mock.timers.tick(200);
  const oldPage = app.firstElementChild;
  const oldIncrease = oldPage.querySelector('.cart-item__increase');
  const changesBefore = oldChanges;
  let initialized = false;
  const second = mountCart('42', () => { assert.equal(initialized, true); });
  initialized = true;
  assert.equal(first, second);
  assert.equal(second.getProductQuantity(9), 3);
  assert.equal(second.getDisplayTotal(), formatMoney(245.49));
  oldIncrease.click();
  assert.equal(second.getProductQuantity(9), 3);
  const secondSave = second.setProductQuantity(9, 4);
  t.mock.timers.tick(499);
  await tick();
  assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, 0);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(await firstSave, false);
  assert.equal(await secondSave, true);
  assert.equal(oldChanges, changesBefore);
  assert.equal(oldPage.querySelector('.cart-item__quantity').value, '3');
  assert.equal(app.querySelector('.cart-item__quantity').value, '4');
  assert.equal(second.getDisplayTotal(), formatMoney(160));
  assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, 1);
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket')).length, 2);
  await second.reloadCart();
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket')).length, 3);
});

test('debounced changes are saved even with no mounted cart page', async (t) => {
  seedBasket();
  const cart = mountCart();
  await tick();
  const saved = cart.setProductQuantity(9, 3);
  app.replaceChildren();
  await tick();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await saved, true);
  assert.equal(basket[0].count, 3);
  assert.equal(mountCart().getProductQuantity(9), 3);
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket')).length, 2);
});

test('binding the same page again replaces its handlers and callback', async (t) => {
  seedBasket();
  mountCart();
  await tick();
  const page = app.firstElementChild;
  let oldChanges = 0;
  initCart(page, '42', () => { oldChanges += 1; });
  const cart = initCart(page, '42');
  await tick();
  page.querySelector('.cart-item__increase').click();
  assert.equal(cart.getProductQuantity(9), 3);
  assert.equal(oldChanges, 0);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(basket[0].count, 3);
  assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, 1);
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket')).length, 2);
});

test('navigation retries a failed initial load and concurrent explicit reloads share one GET', async () => {
  seedBasket();
  basketFails = true;
  const first = mountCart();
  await tick();
  assert.equal(first.canUseCart(), false);
  basketFails = false;
  const second = mountCart();
  await tick();
  assert.equal(second.canUseCart(), true);
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket')).length, 2);
  let release;
  pendingBasket = new Promise((resolve) => { release = resolve; });
  const one = second.reloadCart();
  const two = second.reloadCart();
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket')).length, 3);
  release();
  pendingBasket = null;
  await Promise.all([one, two]);
  assert.equal(second.getProductQuantity(9), 2);
});

test('navigation during PATCH retains one queue and synchronizes product, full cart and catalog', async (t) => {
  seedBasket();
  await renderProductPage(app, 9, () => {});
  await tick();
  let release;
  pendingPatch = new Promise((resolve) => { release = resolve; });
  app.querySelector('.product-page__purchase .product-card__increase').click();
  t.mock.timers.tick(500);
  await tick();
  renderCartPage(app);
  await tick();
  assert.equal(app.querySelector('.cart-page__items .cart-item__quantity').value, '3');
  app.querySelector('.cart-page__items .cart-item__increase').click();
  t.mock.timers.tick(500);
  await tick();
  const patches = () => requests.filter(({ options }) => options.method === 'PATCH');
  assert.equal(patches().length, 1);
  release();
  pendingPatch = null;
  await tick();
  await tick();
  assert.deepEqual(patches().map(({ options }) => JSON.parse(options.body).count), [3, 4]);
  assert.equal(basket[0].count, 4);
  for (const input of app.querySelectorAll('.cart-item__quantity')) assert.equal(input.value, '4');
  assert.equal(app.querySelector('.site-header__cart-count').textContent, '4');
  assert.equal(app.querySelector('.cart-page__total-price').textContent, formatMoney(341.96));
  assert.equal(app.querySelector('.cart-total__price').textContent, formatMoney(341.96));
  renderCatalogPage(app);
  await tick();
  assert.equal(app.querySelector('.product-card__quantity').value, '4');
  assert.equal(app.querySelector('.cart-total__price').textContent, formatMoney(341.96));
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket')).length, 3);
});

test('navigation shares an initial GET and keeps one non-overlapping validity poll', async (t) => {
  seedBasket();
  let releaseBasket;
  let releaseValidity;
  pendingBasket = new Promise((resolve) => { releaseBasket = resolve; });
  pendingValidity = new Promise((resolve) => { releaseValidity = resolve; });
  mountCart();
  for (let i = 0; i < 5; i += 1) mountCart();
  await tick();
  const reads = () => requests.filter(({ path }) => path.endsWith('/basket')).length;
  const checks = () => requests.filter(({ path }) => path.endsWith('/basket/is_valid')).length;
  assert.equal(reads(), 1);
  assert.equal(checks(), 1);
  t.mock.timers.tick(15000);
  await tick();
  assert.equal(checks(), 1);
  releaseBasket();
  releaseValidity();
  pendingBasket = null;
  pendingValidity = null;
  await tick();
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(checks(), 2);
  app.replaceChildren();
  await tick();
  t.mock.timers.tick(10000);
  await tick();
  assert.equal(checks(), 2);
  mountCart();
  await tick();
  assert.equal(reads(), 1);
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(checks(), 3);
});

test('logout during PATCH discards pending work and ignores the old response after login', async (t) => {
  seedBasket();
  const old = mountCart();
  await tick();
  let release;
  pendingPatch = new Promise((resolve) => { release = resolve; });
  const first = old.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  const next = old.setProductQuantity(9, 4);
  await logout();
  assert.equal(await first, false);
  assert.equal(await next, false);
  assert.equal(await old.setProductQuantity(9, 5), false);
  await login('buyer@example.com', 'password');
  const fresh = mountCart();
  await tick();
  const before = requests.length;
  release();
  pendingPatch = null;
  await tick();
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(requests.length, before);
  assert.equal(fresh.getProductQuantity(9), 2);
  assert.equal(old.getItems().length, 0);
  assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, 1);
});

test('changing account ignores an old GET and cancels unsent changes of the previous user', async (t) => {
  seedBasket();
  let release;
  pendingBasket = new Promise((resolve) => { release = resolve; });
  const old = mountCart();
  await tick();
  loginUserId = 43;
  await login('other@example.com', 'password');
  pendingBasket = null;
  basket = [];
  const fresh = mountCart('43');
  await tick();
  release();
  await tick();
  assert.equal(fresh.getItems().length, 0);
  assert.equal(old.getItems().length, 0);
  const pending = fresh.addProductQuantity(9, 1);
  await logout();
  assert.equal(await pending, false);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(requests.filter(({ path }) => path.includes('/basket/products')).length, 0);
  loginUserId = 42;
  await login('buyer@example.com', 'password');
});

for (const [quantity, availableCount, disabled] of [
  [2, undefined, false], [2, 0, true], [2, 2, true],
  [3, 2, true], [1, 2, false], [99, undefined, true],
]) {
  test(`increase agrees across cart views: quantity=${quantity}, stock=${availableCount}`, async () => {
    const snapshot = { ...product, availableCount };
    rememberProducts([snapshot]);
    detailProduct = snapshot;
    catalogPages = [{ products: [snapshot], nextCursor: '' }];
    basket = [{ id: 9, name: product.name, pictureUrl: product.pictureUrls[0],
      price: product.priceResult, priceResult: product.priceResult, count: quantity }];
    validityUnavailable = availableCount !== undefined && quantity > availableCount
      ? [{ id: 9, newAvailableCount: availableCount }] : [];
    try {
      for (const render of [() => renderCatalogPage(app), () => renderProductPage(app, 9, () => {}), () => renderCartPage(app)]) {
        await render();
        await tick();
        const increases = app.querySelectorAll('.product-card__increase, .cart-item__increase');
        assert.ok(increases.length >= 2);
        for (const button of increases) assert.equal(button.disabled, disabled);
        for (const button of app.querySelectorAll('.product-card__decrease, .cart-item__decrease, .cart-item__remove')) {
          assert.equal(button.disabled, false);
        }
        const before = requests.length;
        if (disabled) {
          for (const button of increases) button.click();
          assert.equal(requests.length, before);
          assert.equal(app.querySelector('.cart-item__quantity').value, String(quantity));
        }
      }
    } finally {
      detailProduct = null;
      catalogPages = null;
    }
  });
}

test('full cart can decrease below the stock limit and remove the item', async (t) => {
  rememberProducts([{ ...product, availableCount: 2 }]);
  basket = [{ id: 9, name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, priceResult: product.priceResult, count: 2 }];
  renderCartPage(app);
  await tick();
  assert.equal(app.querySelector('.cart-page__items .cart-item__increase').disabled, true);
  app.querySelector('.cart-page__items .cart-item__decrease').click();
  assert.equal(app.querySelector('.cart-page__items .cart-item__quantity').value, '1');
  for (const button of app.querySelectorAll('.cart-item__increase')) assert.equal(button.disabled, false);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(basket[0].count, 1);
  app.querySelector('.cart-page__items .cart-item__remove').click();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(basket.length, 0);
  assert.deepEqual(requests.filter(({ options }) => options.method === 'PATCH')
    .map(({ options }) => JSON.parse(options.body).count), [1, 0]);
  rememberProducts([product]);
});

for (const rejected of [false, true]) {
  test(`server total survives optimistic changes and ${rejected ? 'rollback' : 'confirmation with a newer pending count'}`, async (t) => {
    basket = [{ id: 9, name: product.name, pictureUrl: product.pictureUrls[0],
      price: 100, priceResult: 85, discount: 15, count: 2 }];
    // Deliberately differs from line arithmetic to detect replacement of the server total.
    basketSumResult = 160;
    patchFails = rejected;
    app.innerHTML = '<div><button class="site-header__icon--cart"><span class="site-header__cart-count"></span></button><div id="cart-panel"></div></div>';
    const cart = initCart(app.firstElementChild, '42');
    await tick();
    assert.equal(cart.getDisplayTotal(), formatMoney(160));
    const first = cart.setProductQuantity(9, 3);
    assert.equal(cart.getDisplayTotal(), formatMoney(245));
    if (rejected) {
      t.mock.timers.tick(500);
      await tick();
      assert.equal(await first, false);
      assert.equal(cart.getDisplayTotal(), formatMoney(160));
    } else {
      let release;
      pendingPatch = new Promise((resolve) => { release = resolve; });
      t.mock.timers.tick(500);
      await tick();
      const second = cart.setProductQuantity(9, 4);
      basketSumResult = 250;
      release();
      pendingPatch = null;
      await tick();
      assert.equal(await first, true);
      assert.equal(cart.getDisplayTotal(), formatMoney(335));
      basketSumResult = 330;
      t.mock.timers.tick(500);
      await tick();
      assert.equal(await second, true);
      assert.equal(cart.getDisplayTotal(), formatMoney(330));
      const removal = cart.setProductQuantity(9, 1);
      assert.equal(cart.getDisplayTotal(), formatMoney(75));
      basketSumResult = 80;
      t.mock.timers.tick(500);
      await tick();
      await removal;
      assert.equal(cart.getDisplayTotal(), formatMoney(80));
    }
  });
}

test('new item and removal use quantity deltas until the server confirms the total', async (t) => {
  rememberProducts([product]);
  app.innerHTML = '<div><button class="site-header__icon--cart"><span class="site-header__cart-count"></span></button><div id="cart-panel"></div></div>';
  const cart = initCart(app.firstElementChild, '42');
  await tick();
  assert.equal(cart.getDisplayTotal(), formatMoney(0));
  const addition = cart.addProductQuantity(9, 2);
  assert.equal(cart.getDisplayTotal(), formatMoney(170.98));
  basketSumResult = 165;
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await addition, true);
  assert.equal(cart.getDisplayTotal(), formatMoney(165));
  cart.removeProduct(9);
  assert.equal(cart.getDisplayTotal(), formatMoney(165 - 170.98));
  basketSumResult = 0;
  t.mock.timers.tick(500);
  await tick();
  assert.equal(cart.getDisplayTotal(), formatMoney(0));
  assert.equal(cart.hasItems(), false);
  assert.equal(requests.filter(({ path }) => path.endsWith('/basket')).length, 3);
  assert.equal(requests.filter(({ options }) => options.method === 'POST' || options.method === 'PATCH').length, 2);
});

test('catalog link opens a product route without wrapping the cart button', async () => {
  renderCatalogPage(app);
  await tick();
  const link = document.querySelector('[data-product-link]');
  assert.equal(link?.getAttribute('href'), '/products/9/speaker');
  assert.equal(link?.contains(document.querySelector('.product-card__add-to-cart')), false);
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

test('price stays at the backend unit price when quantity changes', async () => {
  basket = [{ id: 9, name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, priceResult: product.priceResult, count: 2 }];
  await renderProductPage(app, 9, () => {});
  await tick();
  const shown = () => document.querySelector('.product-page__price').textContent;
  assert.match(shown(), /85,49/);
  document.querySelector('.product-page__purchase .product-card__increase').click();
  assert.match(shown(), /85,49/);
  document.querySelector('.product-page__purchase .product-card__decrease').click();
  assert.match(shown(), /85,49/);
  const quantity = document.querySelector('.product-page__purchase .product-card__quantity');
  quantity.value = '3';
  quantity.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(quantity.value, '3');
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
  document.querySelector('.product-page__purchase .product-card__add-to-cart').click();
  document.querySelector('.product-page__purchase .product-card__increase').click();
  assert.equal(document.querySelector('.site-header__cart-count').textContent, '2');
  t.mock.timers.tick(499);
  await tick();
  const posts = () => requests.filter(({ options }) => options.method === 'POST');
  assert.equal(posts().length, 0);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(posts().length, 1);
  assert.deepEqual(JSON.parse(posts()[0].options.body), { productId: 9, count: 2 });
  release();
  pendingPost = null;
  await tick();
  assert.equal(basket[0].count, 2);
  assert.deepEqual(destinations, []);
});

test('PATCH 422 rolls back the optimistic quantity; retry recovers basket loading', async (t) => {
  basket = [{ id: 9, name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, priceResult: product.priceResult, count: 2 }];
  patchFails = true;
  await renderProductPage(app, 9, () => {});
  await tick();
  const quantity = () => document.querySelector('.product-page__purchase .product-card__quantity');
  quantity().value = '13';
  quantity().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(quantity().value, '13');
  t.mock.timers.tick(500);
  await tick();
  assert.equal(basket[0].count, 2);
  assert.equal(quantity().value, '2');
  assert.match(document.querySelector('[data-detail-message]').textContent, /наличии/);
  assert.match(document.querySelector('.product-page__price').textContent, /85,49/);
  const patches = () => requests.filter(({ options }) => options.method === 'PATCH');
  assert.equal(patches().length, 1);
  quantity().value = '13';
  quantity().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await tick();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(quantity().value, '2');
  assert.equal(patches().length, 1);
  patchFails = false;
  basketFails = true;
  const cached = initCart(app.firstElementChild, '42');
  await cached.reloadCart();
  await renderProductPage(app, 9, () => {});
  await tick();
  assert.equal(document.querySelector('[data-detail-retry]').hidden, false);
  basketFails = false;
  document.querySelector('[data-detail-retry]').click();
  await tick();
  assert.equal(document.querySelector('[data-detail-retry]').hidden, true);
  assert.equal(quantity().value, '2');
});

test('pending PATCH coalesces newer input and keeps the badge optimistic', async (t) => {
  basket = [{ id: 9, name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, priceResult: product.priceResult, count: 2 }];
  await renderProductPage(app, 9, () => {});
  await tick();
  let release;
  pendingPatch = new Promise((resolve) => { release = resolve; });
  const increase = () => document.querySelector('.product-page__purchase .product-card__increase').click();
  const patches = () => requests.filter(({ options }) => options.method === 'PATCH');
  increase();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(patches().length, 1);
  increase();
  increase();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(patches().length, 1);
  assert.equal(document.querySelector('.site-header__cart-count').textContent, '5');
  release();
  pendingPatch = null;
  await tick();
  await tick();
  assert.equal(patches().length, 2);
  assert.deepEqual(patches().map(({ options }) => JSON.parse(options.body).count), [3, 5]);
  assert.equal(basket[0].count, 5);
  assert.equal(document.querySelector('.site-header__cart-count').textContent, '5');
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
  const quantity = document.querySelector('.product-page__purchase .product-card__quantity');
  quantity.value = '3';
  quantity.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  t.mock.timers.tick(299);
  quantity.value = '4';
  quantity.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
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
  const increaseDisabledAtZeroStock = document.querySelector('.product-page__purchase .product-card__increase').disabled;
  assert.equal(document.querySelector('.product-page__purchase .product-card__quantity').value, '1');
  assert.match(document.querySelector('.product-page__purchase .product-card__stock-warning').textContent, /наличии/);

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
  assert.equal(document.querySelector('.product-page__purchase .product-card__quantity').value, '1');

  app.replaceChildren();
  const before = validityRequests().length;
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(validityRequests().length, before);
  assert.equal(increaseDisabledAtZeroStock, true, 'increase must be disabled when checked stock is zero');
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
  assert.equal(warning(), '');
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
    assert.equal(document.querySelector('.product-card__increase').disabled, true);
    document.querySelector('.product-card__increase').click();
    assert.equal(quantity(), '2');
    assert.equal(warning(), 'В наличии: 2 шт.');
    const input = document.querySelector('.product-card__quantity');
    input.value = '3';
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await tick();
    assert.equal(quantity(), '2');
    assert.equal(warning(), 'В наличии больше нет');
    assert.equal(requests.length, requestsBefore);
    t.mock.timers.tick(3999);
    await tick();
    assert.equal(warning(), 'В наличии больше нет');
    input.value = '3';
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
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

test('checked availability limits increases until validity recovers, without inventing a new stock count', async (t) => {
  basket = [{ id: 9, category: '', name: product.name, pictureUrl: product.pictureUrls[0],
    price: product.priceResult, discount: 0, priceResult: product.priceResult, count: 3 }];
  catalogPages = [{ products: [{ ...product, availableCount: 5 }], nextCursor: '' }];
  validityUnavailable = [{ id: 9, newAvailableCount: 2 }];
  try {
    renderCatalogPage(app);
    await tick();
    assert.equal(document.querySelector('.product-card__quantity').value, '3');
    assert.match(document.querySelector('.product-card__stock-warning').textContent.trim(), /допустимое количество: 2/);
    assert.equal(document.querySelector('.product-card__increase').disabled, true);
    document.querySelector('.product-card__decrease').click();
    assert.equal(document.querySelector('.product-card__quantity').value, '2');
    t.mock.timers.tick(500);
    await tick();
    await tick();
    assert.equal(basket[0].count, 2);
    document.querySelector('.product-card__increase').click();
    assert.equal(document.querySelector('.product-card__quantity').value, '2');
    assert.equal(document.querySelector('.product-card__increase').disabled, true);
    assert.equal(document.querySelector('.product-card__stock-warning').textContent.trim(), 'В наличии: 2 шт.');
    validityUnavailable = [];
    t.mock.timers.tick(5000);
    await tick();
    const patchesBefore = requests.filter(({ options }) => options.method === 'PATCH').length;
    assert.equal(document.querySelector('.product-card__increase').disabled, false);
    assert.equal(document.querySelector('.product-card__stock-warning').textContent.trim(), '');
    document.querySelector('.product-card__increase').click();
    assert.equal(document.querySelector('.product-card__quantity').value, '3');
    t.mock.timers.tick(500);
    await tick();
    assert.equal(requests.filter(({ options }) => options.method === 'PATCH').length, patchesBefore + 1);
    assert.equal(basket[0].count, 3);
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
  assert.equal(getProfileEmailError('broken', true), 'Введите корректный email');
});
