import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<main></main>', { url: 'http://localhost' });
globalThis.localStorage = dom.window.localStorage;
const { settings, loadSettings, watchSettings } = await import('../public/js/shared/onlineconf.ts');
const { minOrderRemaining } = await import('../public/js/shared/min-order.ts');
const { productReviewsView } = await import('../public/js/pages/product/product-reviews.ts');

test('settings updates active pages and retains confirmed settings on failure', async () => {
  let calls = 0;
  const page = dom.window.document.querySelector('main');
  watchSettings(page, () => { calls += 1; });
  globalThis.fetch = async () => Response.json({
    configs: { min_order_amount: 500 }, flags: { checkout_enabled: false, reviews_enabled: false },
  });
  await loadSettings();
  assert.equal(minOrderRemaining(450), 50);
  assert.equal(settings.checkoutEnabled, false);
  assert.equal(productReviewsView({ canReview: true }).reviewsDisabled, true);
  assert.equal(calls, 1);
  await loadSettings();
  assert.equal(calls, 1);

  globalThis.fetch = async () => { throw new Error('offline'); };
  await loadSettings();
  assert.equal(settings.minOrderAmount, 500);
  globalThis.fetch = async () => Response.json({ configs: { min_order_amount: 'bad' }, flags: {} });
  await loadSettings();
  assert.equal(settings.minOrderAmount, 500);

  const pending = [];
  globalThis.fetch = () => new Promise(resolve => pending.push(resolve));
  const old = loadSettings();
  const recent = loadSettings();
  assert.equal(pending.length, 1);
  pending[0](Response.json({
    configs: { min_order_amount: 800 }, flags: { checkout_enabled: true, reviews_enabled: true },
  }));
  await recent;
  await old;
  assert.equal(settings.minOrderAmount, 800);
  assert.equal(settings.checkoutEnabled, true);

  page.remove();
  globalThis.fetch = async () => Response.json({ configs: {}, flags: {} });
  await loadSettings();
  assert.equal(settings.minOrderAmount, 800);
  assert.equal(settings.checkoutEnabled, true);
  assert.equal(settings.reviewsEnabled, true);
  assert.equal(calls, 2);
});

test('detached pages are not notified across repeated navigation and hidden tabs do not poll', async () => {
  let calls = 0;
  for (let index = 0; index < 20; index++) {
    const page = dom.window.document.createElement('main');
    dom.window.document.body.append(page);
    watchSettings(page, () => { calls++; });
    page.remove();
  }
  globalThis.document = dom.window.document;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return Response.json({ configs: { min_order_amount: 700 }, flags: {} });
  };
  try {
    await loadSettings();
    assert.equal(requests, 0);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    await loadSettings();
    assert.equal(requests, 1);
    assert.equal(calls, 0);
  } finally { delete globalThis.document; }
});

test('a pending settings response cannot overwrite settings after the account changes', async () => {
  const { login } = await import('../public/js/shared/auth.ts');
  const pending = [];
  const token = `x.${Buffer.from(JSON.stringify({ UserID: 73, exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url')}.x`;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/auth/login')) return Response.json({ accessToken: token, userId: 73 });
    if (String(url).endsWith('/profile')) return Response.json({ name: 'Buyer' });
    return new Promise(resolve => pending.push(resolve));
  };
  const old = loadSettings();
  await login('buyer@example.com', 'password');
  const recent = loadSettings();
  assert.equal(pending.length, 2);
  pending[1](Response.json({ configs: { min_order_amount: 900 }, flags: {} }));
  await recent;
  pending[0](Response.json({ configs: { min_order_amount: 1 }, flags: {} }));
  await old;
  assert.equal(settings.minOrderAmount, 900);
});
