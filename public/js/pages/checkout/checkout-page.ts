import { initCart } from '../../components/cart/cart.js';
import { updateCartMarkup } from '../../components/cart/cart-dom.js';
import { authorizedFetch, getCurrentUser } from '../../shared/auth.js';
import { cartItemsTemplate, checkoutPageTemplate } from '../../templates/templates.js';
import { showPickupMap } from './pickup-map.js';
import type { PickupPoint } from './pickup-map.js';
import { shouldLeaveEmptyCheckout } from '../../shared/route-guards.js';
import { readPreviewProductErrors } from './preview-errors.js';
import { settings } from '../../shared/onlineconf.js';

class ProductsUnavailableError extends Error {}

function requireElement(parent: Element, selector: string): HTMLElement {
  const element = parent.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`Не найден элемент оформления заказа: ${selector}`);
  return element;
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
  const pickupButton = requireButton(page, '.checkout-page__pickup-button');
  const pickupStatus = requireElement(page, '.checkout-page__pickup-status');
  const pickupHint = requireElement(page, '.checkout-page__pickup-hint');
  const pickupMap = requireElement(page, '.checkout-page__pickup-map');
  const tileError = requireElement(page, '.checkout-page__map-error');
  const submitButton = requireButton(page, '.checkout-page__submit');
  const orderStatus = requireElement(page, '.checkout-page__order-status');
  const limitsStatus = document.createElement('p');
  limitsStatus.className = 'checkout-page__order-status';
  limitsStatus.setAttribute('role', 'status');
  orderStatus.after(limitsStatus);
  let selectedPickupPoint: PickupPoint | null = null;
  let orderCompleted = false;
  let isSubmitting = false;
  let previewErrors = new Map<number, string>();
  let availabilityConfirmed = false;
  let appliedPromocode = '';
  let promoRequest = 0;
  const cart = initCart(page, user?.userId, renderCheckout);
  pickupButton.disabled = !user?.userId;
  const promoInput = page.querySelector<HTMLInputElement>('[data-promocode-input]');
  const promoStatus = page.querySelector<HTMLElement>('[data-promocode-status]');
  page.querySelector('[data-promocode-apply]')?.addEventListener('click', async () => {
    if (!promoInput || !promoStatus || !user || !selectedPickupPoint || !promoInput.value.trim()) return;
    const code = promoInput.value.trim();
    const requestId = ++promoRequest;
    promoStatus.textContent = 'Проверяем промокод…';
    try {
      const response = await authorizedFetch(`/buyers/${encodeURIComponent(user.userId)}/basket/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ longitude: selectedPickupPoint.longitude, latitude: selectedPickupPoint.latitude, promocode: code }) });
      const result: unknown = await response.json().catch(() => ({}));
      if (requestId !== promoRequest || !page.isConnected) return;
      if (!response.ok) throw new Error('Промокод не подошёл');
      appliedPromocode = code;
      promoStatus.textContent = 'Промокод применён';
      availabilityConfirmed = true;
      renderCheckout();
      if (result && typeof result === 'object' && 'discount' in result && typeof result.discount === 'string') promoStatus.textContent = `Скидка ${result.discount}`;
    } catch { if (requestId === promoRequest) promoStatus.textContent = 'Не удалось применить промокод'; }
  });

  function renderCheckout(): void {
    if (orderCompleted) {
      return;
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
    totalPrice.textContent = formattedTotal;
    limitsStatus.textContent = '';
    if (!settings.checkoutEnabled) {
      limitsStatus.textContent = 'Оформление заказов временно недоступно';
    } else if (cart.getMinOrderRemaining() > 0) {
      limitsStatus.textContent = 'Добавьте товаров до минимальной суммы заказа';
    }
    limitsStatus.hidden = !limitsStatus.textContent;
    submitButton.disabled = !user?.userId || !cart.canCheckout() || !selectedPickupPoint || isSubmitting || !availabilityConfirmed || previewErrors.size > 0;
  }

  async function checkPreview(coordinates: PickupPoint): Promise<void> {
    if (!user) throw new Error('Пользователь не найден');
    const response = await authorizedFetch(`/buyers/${encodeURIComponent(user.userId)}/basket/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ longitude: coordinates.longitude, latitude: coordinates.latitude, promocode: appliedPromocode }),
    });
    const result: unknown = await response.json().catch(() => ({}));
    const productErrors = response.status === 422 ? readPreviewProductErrors(result) : null;
    if (productErrors) {
      previewErrors = productErrors;
      availabilityConfirmed = false;
      renderCheckout();
      // Предупреждение об остатках показываем возле кнопки заказа.
      orderStatus.textContent = 'Некоторые товары недоступны. Проверьте корзину';
      orderStatus.classList.add('checkout-page__order-status--error');
      throw new ProductsUnavailableError('Некоторые товары недоступны. Проверьте корзину');
    }
    if (!response.ok) throw new Error(`Не удалось проверить наличие: ${response.status}`);
    previewErrors.clear();
    availabilityConfirmed = true;
    renderCheckout();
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
        selectedPickupPoint = null;
        availabilityConfirmed = false;
        orderStatus.textContent = '';
        orderStatus.classList.remove('checkout-page__order-status--error');
        pickupHint.hidden = false;
        renderCheckout();
        pickupStatus.textContent = 'Проверяем выбранный пункт выдачи...';
        try {
          await checkPreview(point);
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
    try {
      availabilityConfirmed = false;
      await checkPreview(selectedPickupPoint);
      if (!settings.checkoutEnabled || cart.getMinOrderRemaining() > 0) {
        throw new Error(!settings.checkoutEnabled
          ? 'Оформление заказов временно недоступно'
          : 'Добавьте товаров до минимальной суммы заказа');
      }
      const response = await authorizedFetch('/orders/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pickupPointId: selectedPickupPoint.id, promocode: appliedPromocode }),
      });
      const result: unknown = await response.json().catch(() => ({}));
      if (!response.ok || typeof result !== 'object' || result === null || !('orderId' in result) || !Number.isInteger(result.orderId)) {
        throw new Error('Заказ не оформлен');
      }

      orderCompleted = true;
      orderStatus.textContent = `Заказ №${result.orderId} оформлен`;
      requireElement(page, '.checkout-page__orders-link').hidden = false;
      submitButton.hidden = true;
      pickupButton.disabled = true;
      requireElement(page, '#checkout-basket-title').textContent = 'Товары в заказе';
      await cart.reloadCart();
    } catch (error) {
      orderStatus.textContent = error instanceof ProductsUnavailableError
        ? error.message
        : error instanceof Error && ['Оформление заказов временно недоступно', 'Добавьте товаров до минимальной суммы заказа'].includes(error.message)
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
