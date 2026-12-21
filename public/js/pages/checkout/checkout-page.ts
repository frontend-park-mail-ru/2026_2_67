import { initPromoChooser, savedPromo, savePromo } from '../../components/promocodes/promocodes.js';
import { initCart } from '../../components/cart/cart.js';
import { updateCartMarkup } from '../../components/cart/cart-dom.js';
import { authorizedFetch, getCurrentUser } from '../../shared/auth.js';
import { cartItemsTemplate, checkoutPageTemplate } from '../../templates/templates.js';
import { showPickupMap } from './pickup-map.js';
import type { PickupPoint } from './pickup-map.js';
import { shouldLeaveEmptyCheckout } from '../../shared/route-guards.js';
import { readPreviewProductErrors } from './preview-errors.js';
import { settings } from '../../shared/onlineconf.js';
import { formatMoney } from '../../shared/format-money.js';
import { minOrderRemaining } from '../../shared/min-order.js';

class ProductsUnavailableError extends Error {}
class PromocodeError extends Error {}

interface AppliedPromo {
  code: string;
  saving: number;
  total: number;
  totalWithoutPromo: number;
}

function readPromocodeError(result: unknown): string {
  if (typeof result === 'object' && result !== null && 'promocodeErrMessage' in result
    && typeof result.promocodeErrMessage === 'string') {
    return result.promocodeErrMessage.trim();
  }
  return '';
}

function promoTotals(result: unknown): { total: number; totalWithoutPromo: number } {
  if (typeof result !== 'object' || result === null || !('priceResult' in result) || !('priceWithDiscount' in result)
    || typeof result.priceResult !== 'number' || typeof result.priceWithDiscount !== 'number'
    || !Number.isFinite(result.priceResult) || !Number.isFinite(result.priceWithDiscount)
    || result.priceResult < 0 || result.priceWithDiscount < result.priceResult) {
    throw new Error('Сервер не вернул сумму со скидкой');
  }
  return { total: result.priceResult, totalWithoutPromo: result.priceWithDiscount };
}

function appliedPromoFromTotals(code: string, totals: ReturnType<typeof promoTotals>): AppliedPromo {
  const saving = (Math.round(totals.totalWithoutPromo * 100) - Math.round(totals.total * 100)) / 100;
  if (saving <= 0) throw new PromocodeError('Промокод не даёт скидку на товары в корзине');
  return { code, saving, ...totals };
}

function requireElement(parent: Element, selector: string): HTMLElement {
  const element = parent.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`Не найден элемент оформления заказа: ${selector}`);
  return element;
}

function requireInput(parent: Element, selector: string): HTMLInputElement {
  const input = parent.querySelector(selector);
  if (!(input instanceof HTMLInputElement)) throw new Error(`Не найдено поле оформления заказа: ${selector}`);
  return input;
}

function requireButton(parent: Element, selector: string): HTMLButtonElement {
  const button = parent.querySelector(selector);
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Не найдена кнопка оформления заказа: ${selector}`);
  return button;
}

function isPickupPoint(value: unknown): value is PickupPoint {
  return typeof value === 'object' && value !== null && 'id' in value && 'longitude' in value && 'latitude' in value
    && typeof value.id === 'number' && Number.isInteger(value.id)
    && typeof value.longitude === 'number' && typeof value.latitude === 'number'
    && Number.isFinite(value.longitude) && Number.isFinite(value.latitude)
    && value.longitude >= -180 && value.longitude <= 180
    && value.latitude >= -90 && value.latitude <= 90;
}

/** Показывает товары корзины и итоговую сумму перед оформлением заказа. */
export function renderCheckoutPage(app: HTMLElement, onEmptyCart: () => void = () => {}): void {
  const user = getCurrentUser();
  app.innerHTML = checkoutPageTemplate({ user });

  const page = requireElement(app, '.checkout-page');
  const itemsContainer = requireElement(page, '.checkout-page__basket-items');
  const summaryCount = requireElement(page, '.checkout-page__summary-count');
  const subtotal = requireElement(page, '.checkout-page__subtotal');
  const totalPrice = requireElement(page, '.checkout-page__total-price');
  const promoForm = requireElement(page, '.checkout-page__promo-form');
  const promoInput = requireInput(promoForm, '#checkout-promocode');
  const promoApply = requireButton(promoForm, '.checkout-page__promo-apply');
  const promoRemove = requireButton(promoForm, '.checkout-page__promo-remove');
  const promoChoose = requireButton(promoForm, '[data-promo-choose]');
  const promoStatus = requireElement(promoForm, '.checkout-page__promo-status');
  const promoRow = requireElement(page, '.checkout-page__promo-row');
  const promoSaving = requireElement(promoRow, '.checkout-page__promo-saving');
  const pickupButton = requireButton(page, '.checkout-page__pickup-button');
  const pickupStatus = requireElement(page, '.checkout-page__pickup-status');
  const pickupHint = requireElement(page, '.checkout-page__pickup-hint');
  const pickupMap = requireElement(page, '.checkout-page__pickup-map');
  const tileError = requireElement(page, '.checkout-page__map-error');
  const submitButton = requireButton(page, '.checkout-page__submit');
  const submitPickupHint = requireElement(page, '#checkout-submit-pickup-hint');
  const orderStatus = requireElement(page, '.checkout-page__order-status');
  const limitsStatus = document.createElement('p');
  limitsStatus.className = 'checkout-page__order-status';
  limitsStatus.setAttribute('role', 'status');
  orderStatus.after(limitsStatus);
  promoInput.value = savedPromo(user?.userId);
  initPromoChooser(promoForm, (code) => {
    if (appliedPromo?.code === code || promoChoose.disabled || orderCompleted) return;
    if (appliedPromo) previewTotal = appliedPromo.totalWithoutPromo;
    appliedPromo = null;
    savePromo(user?.userId);
    promoInput.value = code;
    void applyPromo(code);
  }, () => new Set(cart.getItems().map((item) => item.category ?? '')));
  let selectedPickupPoint: PickupPoint | null = null;
  let orderCompleted = false;
  let isSubmitting = false;
  let checkingPromo = false;
  let checkingPickup = false;
  let appliedPromo: AppliedPromo | null = null;
  let previewTotal: number | null = null;
  let previewErrors = new Map<number, string>();
  let basketSnapshot = '';
  let restoredPromoSnapshot = '';
  let previewVersion = 0;
  const cart = initCart(page, user?.userId, renderCheckout);
  pickupButton.disabled = !user?.userId;

  function getCheckoutMinRemaining(): number {
    return previewTotal !== null ? minOrderRemaining(previewTotal) : cart.getMinOrderRemaining();
  }

  function renderCheckout(): void {
    if (orderCompleted) {
      return;
    }

    const snapshot = JSON.stringify([cart.getItems(), cart.getDisplayTotal(), cart.isUpdating(), cart.getErrorMessage()]);
    if (snapshot !== basketSnapshot) {
      basketSnapshot = snapshot;
      ++previewVersion;
      previewTotal = null;
      if (appliedPromo) showPromoStatus('Корзина изменилась. Примените промокод ещё раз');
      appliedPromo = null;
      previewErrors.clear();
      if (selectedPickupPoint) {
        orderStatus.textContent = 'Корзина изменилась. Проверьте сумму перед оформлением';
      }
    }

    if (!cart.isUpdating() && shouldLeaveEmptyCheckout({
      isPageActive: page.isConnected,
      isLoading: cart.isLoading(),
      errorMessage: cart.getErrorMessage(),
      canCheckout: cart.hasItems(),
    })) {
      onEmptyCart();
      return;
    }

    const savedCode = savedPromo(user?.userId);
    if (!selectedPickupPoint && !appliedPromo && !checkingPromo && !checkingPickup && !orderCompleted
      && savedCode && savedCode === promoInput.value.trim()
      && cart.canUseCart() && cart.hasItems() && !cart.isUpdating() && !cart.getErrorMessage()
      && restoredPromoSnapshot !== basketSnapshot) {
      restoredPromoSnapshot = basketSnapshot;
      checkingPromo = true;
      pickupMap.inert = true;
      showPromoStatus('Проверяем промокод…');
      void restoreCartPromo(savedCode, previewVersion);
    }

    updateCartMarkup(itemsContainer, cartItemsTemplate({
      items: cart.getDisplayItems().map((item) => ({
        ...item,
        stockWarning: '',
      })),
      loading: cart.isLoading(),
      updating: cart.isUpdating(),
      errorMessage: cart.getErrorMessage(),
      readonly: true,
    }));
    const itemCountText = cart.getDisplayCount();
    const formattedTotal = cart.getDisplayTotal();

    summaryCount.textContent = itemCountText;
    subtotal.textContent = formattedTotal;
    totalPrice.textContent = !selectedPickupPoint && checkingPromo && previewTotal === null
      ? '…' : previewTotal !== null ? formatMoney(previewTotal) : formattedTotal;
    promoRow.hidden = !appliedPromo;
    promoSaving.textContent = appliedPromo ? `−${formatMoney(appliedPromo.saving)}` : '';
    promoInput.disabled = !canApplyPromo();
    promoChoose.disabled = promoInput.disabled;
    promoInput.readOnly = !!appliedPromo;
    promoApply.hidden = !!appliedPromo;
    promoApply.disabled = promoInput.disabled || !promoInput.value.trim();
    promoRemove.hidden = !appliedPromo;
    promoRemove.disabled = checkingPromo || checkingPickup || isSubmitting;
    const amountMissing = getCheckoutMinRemaining();
    limitsStatus.textContent = '';
    if (!settings.checkoutEnabled) {
      limitsStatus.textContent = 'Оформление заказов временно недоступно';
    } else if (amountMissing > 0) {
      limitsStatus.textContent = `До минимальной суммы заказа не хватает ${formatMoney(amountMissing)}`;
    }
    limitsStatus.hidden = !limitsStatus.textContent;
    submitPickupHint.hidden = !!selectedPickupPoint;
    const pickupHintText = checkingPickup ? 'Проверяем пункт выдачи…' : 'Сначала выберите пункт выдачи';
    if (submitPickupHint.textContent !== pickupHintText) submitPickupHint.textContent = pickupHintText;
    submitButton.disabled = !user?.userId || !cart.canCheckout() || amountMissing > 0 || !selectedPickupPoint || checkingPromo || isSubmitting || previewErrors.size > 0;
  }

  function showPromoStatus(message = '', error = false): void {
    promoStatus.textContent = message;
    promoStatus.classList.toggle('checkout-page__promo-status--error', error);
  }

  function canApplyPromo(): boolean {
    return !!user?.userId && !orderCompleted && !checkingPromo && !checkingPickup && !isSubmitting
      && cart.canUseCart() && cart.hasItems() && !cart.isUpdating() && !cart.getErrorMessage();
  }

  async function checkCartPromo(code: string): Promise<AppliedPromo> {
    if (!user?.userId) throw new Error('Пользователь не найден');
    const response = await authorizedFetch(`/buyers/${encodeURIComponent(user.userId)}/basket/promo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ promocode: code }),
    });
    const result: unknown = await response.json().catch(() => ({}));
    const error = readPromocodeError(result);
    if (!response.ok && error) throw new PromocodeError(error);
    if (!response.ok) throw new Error('Не удалось проверить промокод');
    return appliedPromoFromTotals(code, promoTotals(result));
  }

  async function restoreCartPromo(code: string, version: number): Promise<void> {
    try {
      const promo = await checkCartPromo(code);
      if (version !== previewVersion || !page.isConnected) return;
      appliedPromo = promo;
      previewTotal = appliedPromo.total;
      showPromoStatus();
    } catch (error) {
      if (version !== previewVersion || !page.isConnected) return;
      if (error instanceof PromocodeError) savePromo(user?.userId);
      showPromoStatus(error instanceof PromocodeError
        ? error.message : 'Не удалось проверить промокод. Попробуйте ещё раз', true);
    } finally {
      checkingPromo = false;
      pickupMap.inert = false;
      if (page.isConnected) renderCheckout();
    }
  }

  async function checkPreview(coordinates: PickupPoint, code = ''): Promise<AppliedPromo | null> {
    if (!user) throw new Error('Пользователь не найден');
    if (!cart.canUseCart() || cart.isUpdating() || cart.getErrorMessage()) {
      throw new Error('Дождитесь загрузки корзины');
    }
    const version = ++previewVersion;
    const response = await authorizedFetch(`/buyers/${encodeURIComponent(user.userId)}/basket/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ longitude: coordinates.longitude, latitude: coordinates.latitude, promocode: code }),
    });
    const result: unknown = await response.json().catch(() => ({}));
    if (version !== previewVersion || !page.isConnected) throw new Error('Корзина изменилась во время проверки');
    const productErrors = response.status === 422 ? readPreviewProductErrors(result) : null;
    if (productErrors?.size) {
      previewErrors = productErrors;
      renderCheckout();
      // Предупреждение об остатках показываем возле кнопки заказа.
      orderStatus.textContent = 'Некоторые товары недоступны. Проверьте корзину';
      orderStatus.classList.add('checkout-page__order-status--error');
      throw new ProductsUnavailableError('Некоторые товары недоступны. Проверьте корзину');
    }
    const promoError = code && readPromocodeError(result);
    if (!response.ok && promoError) throw new PromocodeError(promoError);
    if (!response.ok) throw new Error(`Не удалось проверить наличие: ${response.status}`);
    previewErrors.clear();
    const totals = promoTotals(result);
    const promo = code ? appliedPromoFromTotals(code, totals) : null;
    previewTotal = totals.total;
    return promo;
  }

  promoInput.addEventListener('input', () => {
    showPromoStatus();
    renderCheckout();
  });

  promoRemove.addEventListener('click', () => {
    if (promoRemove.disabled || !appliedPromo) return;
    previewTotal = selectedPickupPoint ? appliedPromo.totalWithoutPromo : null;
    appliedPromo = null;
    promoInput.value = '';
    savePromo(user?.userId);
    showPromoStatus('Промокод удалён');
    renderCheckout();
    promoInput.focus();
  });

  promoForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void applyPromo(promoInput.value.trim());
  });

  async function applyPromo(code: string): Promise<void> {
    if (!code || !canApplyPromo() || appliedPromo) return;
    const point = selectedPickupPoint;
    const version = previewVersion;
    checkingPromo = true;
    pickupMap.inert = true;
    showPromoStatus('Проверяем промокод…');
    renderCheckout();
    try {
      const promo = point ? await checkPreview(point, code) : await checkCartPromo(code);
      if (!page.isConnected || (!point && version !== previewVersion)) return;
      appliedPromo = promo;
      if (promo) previewTotal = promo.total;
      promoInput.value = code;
      savePromo(user?.userId, code);
      showPromoStatus('Промокод применён');
    } catch (error) {
      if (!page.isConnected || (!point && version !== previewVersion)) return;
      showPromoStatus(error instanceof PromocodeError || error instanceof ProductsUnavailableError
        ? error.message : 'Не удалось проверить промокод. Попробуйте ещё раз', true);
    } finally {
      checkingPromo = false;
      pickupMap.inert = false;
      if (page.isConnected) renderCheckout();
    }
  }

  pickupButton.addEventListener('click', async () => {
    pickupButton.disabled = true;
    pickupStatus.textContent = 'Загружаем пункты выдачи...';
    try {
      const response = await authorizedFetch('/pickup_points');
      if (!response.ok) throw new Error(`Не удалось загрузить пункты выдачи: ${response.status}`);
      const result: unknown = await response.json();
      const points: unknown = typeof result === 'object' && result !== null && 'pickupPoints' in result ? result.pickupPoints : undefined;
      if (!Array.isArray(points) || !points.every(isPickupPoint)) throw new Error('Сервер вернул неверный список пунктов выдачи');
      if (points.length === 0) throw new Error('Пункты выдачи пока не добавлены');
      if (!page.isConnected) return;

      const map = showPickupMap(pickupMap, tileError, points, async (point) => {
        checkingPickup = true;
        selectedPickupPoint = null;
        if (!appliedPromo) previewTotal = null;
        orderStatus.textContent = '';
        orderStatus.classList.remove('checkout-page__order-status--error');
        pickupHint.hidden = false;
        renderCheckout();
        pickupStatus.textContent = 'Проверяем выбранный пункт выдачи...';
        try {
          try {
            appliedPromo = await checkPreview(point, appliedPromo?.code);
            if (appliedPromo) {
              savePromo(user?.userId, appliedPromo.code);
              showPromoStatus('Промокод применён');
            }
          } catch (error) {
            if (!(error instanceof PromocodeError)) throw error;
            appliedPromo = null;
            savePromo(user?.userId);
            showPromoStatus(error.message, true);
            await checkPreview(point);
          }
          if (!page.isConnected) return false;
          selectedPickupPoint = point;
          pickupStatus.textContent = `Выбран ПВЗ №${point.id}`;
          pickupHint.hidden = true;
          renderCheckout();
          return true;
        } catch (error) {
          pickupStatus.textContent = error instanceof ProductsUnavailableError
            ? 'Пункт выдачи не выбран'
            : 'Не удалось проверить выбранный пункт выдачи. Попробуйте ещё раз';
          return false;
        } finally {
          checkingPickup = false;
          if (page.isConnected) renderCheckout();
        }
      });
      // При уходе со страницы освобождаем карту и её обработчики, не меняя роутер.
      const observer = new MutationObserver(() => {
        if (!page.isConnected) {
          map.remove();
          observer.disconnect();
        }
      });
      observer.observe(app, { childList: true });
      pickupStatus.textContent = 'Выберите пункт выдачи на карте';
      pickupHint.hidden = true;
      pickupButton.hidden = true;
    } catch (error) {
      pickupStatus.textContent = error instanceof Error && error.message === 'Пункты выдачи пока не добавлены'
        ? error.message : 'Не удалось показать пункты выдачи. Попробуйте ещё раз';
      pickupMap.hidden = true;
    } finally {
      pickupButton.disabled = false;
    }
  });

  submitButton.addEventListener('click', async () => {
    if (submitButton.disabled || isSubmitting || !selectedPickupPoint) {
      return;
    }

    isSubmitting = true;
    submitButton.disabled = true;
    // Пока оформляется заказ, выбранный ПВЗ должен оставаться тем же.
    pickupMap.inert = true;
    orderStatus.textContent = 'Оформляем заказ…';
    orderStatus.classList.remove('checkout-page__order-status--error');
    renderCheckout();
    try {
      const previousTotal = previewTotal;
      const previousPromo = appliedPromo;
      appliedPromo = await checkPreview(selectedPickupPoint, previousPromo?.code);
      if (!settings.checkoutEnabled) throw new Error('Оформление заказов временно недоступно');
      if (getCheckoutMinRemaining() > 0) {
        orderStatus.textContent = '';
        return;
      }
      if (previousTotal !== previewTotal || (previousPromo && appliedPromo && appliedPromo.saving !== previousPromo.saving)) {
        orderStatus.textContent = 'Сумма заказа изменилась. Проверьте её и нажмите «Оформить заказ» ещё раз';
        return;
      }
      const response = await authorizedFetch('/orders/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pickupPointId: selectedPickupPoint.id,
          ...(appliedPromo ? { promocode: appliedPromo.code } : {}),
        }),
      });
      const result: unknown = await response.json().catch(() => ({}));
      const promoError = appliedPromo && readPromocodeError(result);
      if (!response.ok && promoError) throw new PromocodeError(promoError);
      if (!response.ok || typeof result !== 'object' || result === null || !('orderId' in result) || !Number.isInteger(result.orderId)) {
        throw new Error('Заказ не оформлен');
      }

      orderCompleted = true;
      savePromo(user?.userId);
      promoForm.hidden = true;
      orderStatus.textContent = `Заказ №${result.orderId} оформлен`;
      requireElement(page, '.checkout-page__orders-link').hidden = false;
      submitButton.textContent = 'Заказ оформлен';
      pickupButton.disabled = true;
      requireElement(page, '#checkout-basket-title').textContent = 'Товары в заказе';
      await cart.reloadCart();
    } catch (error) {
      if (error instanceof PromocodeError) {
        appliedPromo = null;
        previewTotal = null;
        try {
          await checkPreview(selectedPickupPoint);
        } catch {
          orderStatus.textContent = 'Не удалось проверить сумму. Выберите пункт выдачи на карте ещё раз';
          orderStatus.classList.add('checkout-page__order-status--error');
          showPromoStatus(error.message, true);
          return;
        }
        showPromoStatus(error.message, true);
        orderStatus.textContent = 'Заказ не оформлен. Проверьте итоговую сумму';
        orderStatus.classList.add('checkout-page__order-status--error');
        return;
      }
      orderStatus.textContent = error instanceof ProductsUnavailableError
        ? error.message
        : error instanceof Error && error.message === 'Оформление заказов временно недоступно'
          ? error.message : 'Не удалось оформить заказ. Попробуйте ещё раз';
    } finally {
      isSubmitting = false;
      pickupMap.inert = orderCompleted;
      if (!orderCompleted) {
        renderCheckout();
      }
    }
  });

  renderCheckout();
}
