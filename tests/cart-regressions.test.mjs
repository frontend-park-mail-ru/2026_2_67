import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'localStorage', 'sessionStorage']) {
  globalThis[key] = dom.window[key];
}
globalThis.Handlebars = Handlebars;
const token = `x.${Buffer.from(JSON.stringify({ UserID: 42, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.x`;
const product = { id: 9, name: 'Speaker', pictureUrls: [], priceResult: 100 };
const item = (id, count) => ({ id, name: 'Speaker', pictureUrl: '', price: 100, priceResult: 100, count });
let basket, unavailable, stock, readFails, holdPatch, holdValidity, validityFails;
let validityCalls, activeValidity, maxActiveValidity, lastValiditySignal;
const writes = [];
globalThis.fetch = async (url, options = {}) => {
  const path = String(url);
  if (path.startsWith('file:')) return new Response(readFileSync(new URL(path), 'utf8'));
  if (path.endsWith('/auth/login')) return Response.json({ accessToken: token, userId: 42 });
  if (path.endsWith('/profile')) return Response.json({ name: 'Buyer' });
  if (path.endsWith('/is_valid')) {
    validityCalls++;
    activeValidity++;
    maxActiveValidity = Math.max(maxActiveValidity, activeValidity);
    lastValiditySignal = options.signal;
    const response = unavailable.length ? Response.json({ products: unavailable }, { status: 422 }) : Response.json({});
    try {
      if (holdValidity) await Promise.race([holdValidity.promise, new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      })]);
      if (validityFails) throw new Error('offline');
      return response;
    } finally { activeValidity--; }
  }
  if (path.endsWith('/basket')) {
    if (readFails) throw new Error('offline');
    return Response.json({ basketProducts: basket, basketSum: 0, basketSumResult: basket.reduce((sum, p) => sum + p.count * 100, 0) });
  }
  if (/\/basket\/products(?:\/\d+)?$/.test(path)) {
    const body = JSON.parse(options.body);
    const id = body.productId ?? Number(path.split('/').at(-1));
    writes.push({ id, count: body.count });
    if (holdPatch) await holdPatch.promise;
    if (stock !== undefined && body.count > stock) return Response.json({ availableCount: stock }, { status: 422 });
    basket = basket.filter(p => p.id !== id);
    if (body.count) basket.push(item(id, body.count));
    return Response.json({});
  }
  throw new Error(`Unexpected request: ${path}`);
};
const { login } = await import('../public/js/shared/auth.ts');
const { loadTemplates } = await import('../public/js/templates/templates.ts');
const { initCart } = await import('../public/js/components/cart/cart.ts');
const { clearStockState } = await import('../public/js/components/cart/stock-state.ts');
const { rememberProducts } = await import('../public/js/data/product-session.ts');
await login('buyer@example.com', 'password');
await loadTemplates();
const app = document.querySelector('#app');
const tick = () => new Promise(resolve => setImmediate(resolve));
const mount = (notify) => {
  app.innerHTML = '<section><button class="site-header__icon--cart"><span class="site-header__cart-count"></span></button><div id="cart-panel"></div></section>';
  return initCart(app.firstElementChild, '42', notify);
};
test.beforeEach(t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  clearStockState();
  sessionStorage.clear();
  basket = [item(9, 2)];
  unavailable = [];
  stock = undefined;
  readFails = validityFails = false;
  holdPatch = holdValidity = undefined;
  validityCalls = activeValidity = maxActiveValidity = 0;
  writes.length = 0;
});
test.afterEach(async () => {
  app.replaceChildren();
  await tick();
  delete document.hidden;
});
test.after(() => dom.window.close());

test('restock unlocks an item whose quantity equals the previous validity limit', async t => {
  unavailable = [{ id: 9, newAvailableCount: 1 }];
  const cart = mount();
  await tick();
  assert.equal(cart.isIncreaseDisabled(9), true);
  const reduced = cart.setProductQuantity(9, 1);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await reduced, true);
  assert.equal(cart.isIncreaseDisabled(9), true);
  unavailable = [];
  validityFails = true;
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(cart.isIncreaseDisabled(9), true);
  validityFails = false;
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(cart.isIncreaseDisabled(9), false);
  assert.equal(cart.getDisplayAvailableCount(9, 1), undefined);
  const increased = cart.addProductQuantity(9, 1);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await increased, true);
  assert.equal(basket[0].count, 2);
});

test('catalog snapshot is a hint and does not block server-confirmed restocking', async t => {
  rememberProducts([{ ...product, availableCount: 2 }]);
  const cart = mount();
  await tick();
  assert.equal(cart.isIncreaseDisabled(9), false);
  assert.equal(cart.isRequestedCountRejected(9, 3), false);
  const saved = cart.addProductQuantity(9, 1);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await saved, true);
  assert.equal(basket[0].count, 3);
});

test('a stale zero from the catalog cannot reject a server-confirmed add', async t => {
  basket = [];
  rememberProducts([{ ...product, availableCount: 0 }]);
  const cart = mount();
  await tick();
  const saved = cart.addProductQuantity(9, 1);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await saved, true);
  assert.equal(basket[0].count, 1);
});

test('restock also clears a mutation limit for an item still in the basket', async t => {
  stock = 2;
  const cart = mount();
  await tick();
  const rejected = cart.addProductQuantity(9, 1);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await rejected, false);
  assert.equal(cart.isIncreaseDisabled(9), true);
  stock = 3;
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(cart.isIncreaseDisabled(9), false);
  const saved = cart.addProductQuantity(9, 1);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await saved, true);
  assert.equal(basket[0].count, 3);
});

test('cart polling pauses while hidden, never overlaps, and stops after navigation', async t => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  let notifications = 0;
  mount(() => { notifications++; });
  await tick();
  t.mock.timers.tick(15000);
  await tick();
  assert.equal(validityCalls, 0);
  holdValidity = Promise.withResolvers();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  document.dispatchEvent(new window.Event('visibilitychange'));
  await tick();
  t.mock.timers.tick(15000);
  await tick();
  assert.equal(validityCalls, 1);
  assert.equal(maxActiveValidity, 1);
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(lastValiditySignal.aborted, true);
  await tick();
  holdValidity = Promise.withResolvers();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  document.dispatchEvent(new window.Event('visibilitychange'));
  await tick();
  assert.equal(validityCalls, 2);
  app.replaceChildren();
  await tick();
  assert.equal(lastValiditySignal.aborted, true);
  const before = notifications;
  holdValidity.resolve();
  document.dispatchEvent(new window.Event('visibilitychange'));
  t.mock.timers.tick(15000);
  await tick();
  assert.equal(validityCalls, 2);
  assert.equal(notifications, before);
});

test('reload failure settles every queued edit and rolls back only optimistic quantities', { timeout: 2000 }, async t => {
  basket.push(item(10, 1));
  const cart = mount();
  await tick();
  const edits = [cart.setProductQuantity(9, 3), cart.setProductQuantity(9, 4), cart.setProductQuantity(10, 2)];
  readFails = true;
  await cart.reloadCart();
  assert.deepEqual(await Promise.all(edits), [false, false, false]);
  assert.equal(cart.isUpdating(), false);
  assert.equal(cart.getProductQuantity(9), 2);
  assert.equal(cart.getProductQuantity(10), 1);
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(writes.length, 0);
  readFails = false;
  await cart.reloadCart();
  const retried = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  assert.equal(await retried, true);
});

test('read failure after a successful write settles newer and other-product edits without losing the write', { timeout: 2000 }, async t => {
  basket.push(item(10, 1));
  const cart = mount();
  await tick();
  holdPatch = Promise.withResolvers();
  const first = cart.setProductQuantity(9, 3);
  t.mock.timers.tick(500);
  await tick();
  const newer = cart.setProductQuantity(9, 4);
  const other = cart.setProductQuantity(10, 2);
  readFails = true;
  holdPatch.resolve();
  await tick();
  assert.deepEqual(await Promise.all([first, newer, other]), [false, false, false]);
  assert.equal(cart.isUpdating(), false);
  assert.equal(cart.getProductQuantity(9), 3);
  assert.equal(cart.getProductQuantity(10), 1);
  t.mock.timers.tick(1000);
  await tick();
  assert.deepEqual(writes, [{ id: 9, count: 3 }]);
  readFails = false;
  await cart.reloadCart();
  assert.equal(cart.getProductQuantity(9), 3);
});
