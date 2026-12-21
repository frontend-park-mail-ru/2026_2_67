import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';

test('checkout validates, applies, removes and rechecks a manually entered promo code', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost:8081/checkout' });
  t.after(() => dom.window.close());
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'Element', 'Node', 'MutationObserver', 'AbortController', 'localStorage', 'sessionStorage']) {
    globalThis[key] = dom.window[key];
  }
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.Handlebars = Handlebars;

  const token = `x.${Buffer.from(JSON.stringify({ UserID: 1, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.x`;
  const orderBodies = [];
  const previewBodies = [];
  const cartPromoBodies = [];
  let rejectOrderPromo = false;
  let goodPromoTotal = 1350;
  let previewFailure = 0;
  let holdPreview = false;
  let releasePreview;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.startsWith('file:')) return new Response(readFileSync(new URL(path), 'utf8'));
    if (path.endsWith('/auth/refresh')) return Response.json({ accessToken: token });
    if (path.endsWith('/basket')) return Response.json({
      basketProducts: [{ id: 8, name: 'Tea', pictureUrl: '', price: 1800, priceResult: 1500, count: 1 }],
      basketSum: 1800,
      basketSumResult: 1500,
    });
    if (path.endsWith('/basket/is_valid')) return Response.json({});
    if (path.endsWith('/pickup_points')) return Response.json({
      pickupPoints: [{ id: 7, longitude: 37.6, latitude: 55.8 }, { id: 8, longitude: 37.7, latitude: 55.8 }],
    });
    if (path.endsWith('/basket/promo')) {
      cartPromoBodies.push(JSON.parse(options.body));
      return Response.json({ priceResult: goodPromoTotal, priceWithDiscount: 1500 });
    }
    if (path.endsWith('/basket/preview')) {
      const body = JSON.parse(options.body);
      previewBodies.push(body);
      if (holdPreview) await new Promise((resolve) => { releasePreview = resolve; });
      if (previewFailure) return Response.json({}, { status: previewFailure });
      if (body.promocode === 'BAD') {
        return Response.json({ promocodeErrMessage: 'Промокод истёк' }, { status: 422 });
      }
      return Response.json({
        price: 1800,
        priceWithDiscount: 1500,
        priceWithPromocode: body.promocode === 'GOOD' ? 1620 : 1800,
        priceResult: body.promocode === 'GOOD' ? goodPromoTotal : 1500,
      });
    }
    if (path.endsWith('/orders/')) {
      orderBodies.push(JSON.parse(options.body));
      return rejectOrderPromo
        ? Response.json({ promocodeErrMessage: 'Промокод истёк' }, { status: 422 })
        : Response.json({ orderId: 12 });
    }
    throw new Error(`Unexpected request: ${path}`);
  };

  const { restoreAccessToken } = await import('../public/js/shared/auth.ts');
  const { loadTemplates } = await import('../public/js/templates/templates.ts');
  const { renderCheckoutPage } = await import('../public/js/pages/checkout/checkout-page.ts');
  const { formatMoney } = await import('../public/js/shared/format-money.ts');
  assert.equal(await restoreAccessToken(), true);
  await loadTemplates();
  const app = document.querySelector('#app');
  sessionStorage.setItem('vibemarket:promo:1', 'GOOD');
  renderCheckoutPage(app);
  const el = (selector) => app.querySelector(selector);
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const input = el('#checkout-promocode');
  const status = el('#checkout-promo-status');
  const order = el('.checkout-page__submit');
  const total = el('.checkout-page__total-price');
  const saving = el('.checkout-page__promo-saving');
  const row = el('.checkout-page__promo-row');
  const apply = async (code) => {
    input.value = code;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    el('.checkout-page__promo-apply').click();
    assert.equal(order.disabled, true);
    await tick();
  };

  await tick();
  assert.deepEqual(cartPromoBodies, [{ promocode: 'GOOD' }]);
  assert.equal(previewBodies.length, 0);
  assert.equal(row.hidden, false);
  assert.equal(saving.textContent, `−${formatMoney(150)}`);
  assert.equal(total.textContent, formatMoney(1350));
  assert.equal(order.disabled, true);
  const submitPickupHint = el('#checkout-submit-pickup-hint');
  assert.equal(submitPickupHint.hidden, false);
  assert.equal(submitPickupHint.textContent, 'Сначала выберите пункт выдачи');
  assert.equal(input.disabled, true);
  el('.checkout-page__pickup-button').click();
  await tick();
  const marker = el('.checkout-page__pickup-marker-button');
  assert.equal(marker.textContent.trim(), '');
  assert.ok(marker.querySelector('svg[aria-hidden="true"] path'));
  assert.ok(marker.getAttribute('aria-label'));
  marker.click();
  assert.equal(total.textContent, formatMoney(1350));
  assert.equal(el('.checkout-page__promo-remove').disabled, true);
  await tick();
  assert.equal(marker.getAttribute('aria-pressed'), 'true');
  assert.equal(submitPickupHint.hidden, true);
  assert.deepEqual(previewBodies.at(-1), { longitude: 37.6, latitude: 55.8, promocode: 'GOOD' });
  assert.equal(total.textContent, formatMoney(1350));
  el('.checkout-page__promo-remove').click();
  assert.equal(row.hidden, true);
  assert.equal(input.disabled, false);
  assert.equal(order.disabled, false);
  assert.equal(total.textContent, formatMoney(1500));

  await apply('BAD');
  assert.equal(status.textContent, 'Промокод истёк');
  assert.equal(row.hidden, true);
  assert.equal(total.textContent, formatMoney(1500));

  await apply('NO-MATCH');
  assert.match(status.textContent, /не даёт скидку/);
  assert.equal(row.hidden, true);

  goodPromoTotal = 900;
  await apply('GOOD');
  assert.equal(total.textContent, formatMoney(900));
  assert.equal(order.disabled, true);
  assert.match(order.nextElementSibling.nextElementSibling.textContent, /не хватает/);
  assert.ok(order.nextElementSibling.nextElementSibling.textContent.includes(formatMoney(100)));
  order.click();
  await tick();
  assert.equal(orderBodies.length, 0);
  el('.checkout-page__promo-remove').click();
  assert.equal(order.disabled, false);

  goodPromoTotal = 1000;
  await apply('GOOD');
  assert.equal(order.disabled, false);
  assert.equal(total.textContent, formatMoney(1000));
  el('.checkout-page__promo-remove').click();

  goodPromoTotal = 1350;
  await apply(' GOOD ');
  assert.deepEqual(previewBodies.at(-1), { longitude: 37.6, latitude: 55.8, promocode: 'GOOD' });
  assert.equal(saving.textContent, `−${formatMoney(150)}`);
  assert.equal(total.textContent, formatMoney(1350));

  holdPreview = true;
  goodPromoTotal = 1200;
  app.querySelectorAll('.checkout-page__pickup-marker-button')[1].click();
  await tick();
  assert.equal(row.hidden, false);
  assert.equal(total.textContent, formatMoney(1350));
  assert.equal(saving.textContent, `−${formatMoney(150)}`);
  assert.equal(input.value, 'GOOD');
  assert.equal(el('.checkout-page__promo-apply').hidden, true);
  assert.equal(el('.checkout-page__summary').getAttribute('aria-busy'), 'true');
  holdPreview = false;
  releasePreview();
  await tick();
  assert.equal(total.textContent, formatMoney(1200));
  assert.equal(saving.textContent, `−${formatMoney(300)}`);
  goodPromoTotal = 1350;
  app.querySelectorAll('.checkout-page__pickup-marker-button')[0].click();
  await tick();

  previewFailure = 503;
  app.querySelectorAll('.checkout-page__pickup-marker-button')[1].click();
  await tick();
  assert.equal(row.hidden, false);
  assert.equal(total.textContent, formatMoney(1350));
  assert.equal(saving.textContent, `−${formatMoney(150)}`);
  assert.equal(order.disabled, true);
  assert.equal(input.value, 'GOOD');
  previewFailure = 0;
  app.querySelectorAll('.checkout-page__pickup-marker-button')[1].click();
  await tick();
  assert.deepEqual(previewBodies.at(-1), { longitude: 37.7, latitude: 55.8, promocode: 'GOOD' });
  assert.equal(total.textContent, formatMoney(1350));

  el('.checkout-page__promo-remove').click();
  assert.equal(input.value, '');
  assert.equal(row.hidden, true);
  assert.equal(total.textContent, formatMoney(1500));

  await apply('GOOD');
  goodPromoTotal = 900;
  order.click();
  await tick();
  assert.equal(orderBodies.length, 0);
  assert.equal(order.disabled, true);
  assert.equal(total.textContent, formatMoney(900));
  el('.checkout-page__promo-remove').click();

  goodPromoTotal = 1350;
  await apply('GOOD');
  rejectOrderPromo = true;
  order.click();
  await tick();
  assert.deepEqual(orderBodies, [{ pickupPointId: 8, promocode: 'GOOD' }]);
  assert.equal(status.textContent, 'Промокод истёк');
  assert.equal(row.hidden, true);
  assert.equal(total.textContent, formatMoney(1500));
  assert.equal(el('.checkout-page__orders-link').hidden, true);

  await apply('GOOD');
  rejectOrderPromo = false;
  const previewsBeforeOffline = previewBodies.length;
  const ordersBeforeOffline = orderBodies.length;
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  order.click();
  await tick();
  assert.equal(previewBodies.length, previewsBeforeOffline);
  assert.equal(orderBodies.length, ordersBeforeOffline);
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  order.click();
  await tick();
  assert.deepEqual(orderBodies.at(-1), { pickupPointId: 8, promocode: 'GOOD' });
  assert.equal(el('.checkout-page__orders-link').hidden, false);
});
