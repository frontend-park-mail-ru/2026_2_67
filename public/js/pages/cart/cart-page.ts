import { initPromoChooser, savedPromo, savePromo } from '../../components/promocodes/promocodes.js';
import { renderRecommendations, updateRecommendationCart } from '../../components/recommendations/recommendations.js';
import { authorizedFetch, getCurrentUser } from '../../shared/auth.js';
import { cartItemsTemplate, cartPageTemplate } from '../../templates/templates.js';
import { initCart } from '../../components/cart/cart.js';
import type { CartController } from '../../components/cart/cart.js';
import { updateCartMarkup } from '../../components/cart/cart-dom.js';
import { blockUnavailableNavigation } from '../../shared/route-guards.js';
import { settings } from '../../shared/onlineconf.js';
import { formatMoney } from '../../shared/format-money.js';

function requireElement(parent: Element, selector: string): Element {
  const element = parent.querySelector(selector);
  if (!element) throw new Error(`Не найден элемент страницы корзины: ${selector}`);
  return element;
}

function requireCheckoutLink(parent: Element): HTMLAnchorElement {
  const link = requireElement(parent, '.cart-page__checkout');
  if (!(link instanceof HTMLAnchorElement)) {
    throw new Error('Ссылка оформления заказа не найдена');
  }
  return link;
}

/** Показывает товары корзины и отдельную плашку с итоговой суммой. */
export function renderCartPage(app: HTMLElement): void {
  const user = getCurrentUser();
  app.innerHTML = cartPageTemplate({ user });

  const page = requireElement(app, '.cart-page');
  const itemsContainer = requireElement(page, '.cart-page__items');
  const count = requireElement(page, '.cart-page__count');
  const totalPrice = requireElement(page, '.cart-page__total-price');
  const minimum = requireElement(page, '.cart-page__minimum');
  const remaining = requireElement(page, '.cart-page__remaining');
  const checkoutLink = requireCheckoutLink(page);
  const userId = user && 'userId' in user && typeof user.userId === 'string' ? user.userId : undefined;
  const form = page.querySelector<HTMLFormElement>('[data-cart-promo]')!;
  const input = form.querySelector<HTMLInputElement>('input')!;
  const apply = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const remove = form.querySelector<HTMLButtonElement>('.checkout-page__promo-remove')!;
  const promoStatus = form.querySelector<HTMLElement>('[role="status"]')!;
  const promoRow = page.querySelector<HTMLElement>('.checkout-page__promo-row')!;
  let applied: { total: number; saving: number; code: string } | null = null;
  let basketSignature = '';
  let pending = false;
  let requestedInitial = false;
  let shownEmptyRecommendations = false;
  input.value = savedPromo(userId);
  const cart: CartController = initCart(page, userId, renderPageCart);

  function renderPageCart(): void {
    updateRecommendationCart(page, cart);
    minimum.textContent = formatMoney(settings.minOrderAmount);
    updateCartMarkup(itemsContainer, cartItemsTemplate({
      items: cart.getDisplayItems(),
      loading: cart.isLoading(),
      updating: cart.isUpdating(),
      errorMessage: cart.getErrorMessage(),
      canUseCart: cart.canUseCart(),
      useRemoveIcon: true,
    }));
    count.textContent = cart.getDisplayCount();
    const signature = JSON.stringify(cart.getItems().map(({ id, quantity, unitPrice }) => [id, quantity, unitPrice]));
    if (signature !== basketSignature) {
      basketSignature = signature;
      if (applied) {
        applied = null;
        savePromo(userId);
        promoStatus.textContent = 'Корзина изменилась. Примените промокод ещё раз';
      }
    }
    const available = !!userId && cart.hasItems() && cart.canUseCart() && !cart.isUpdating();
    input.readOnly = !!applied;
    input.disabled = !available || pending;
    apply.hidden = !!applied;
    apply.disabled = input.disabled;
    remove.hidden = !applied;
    promoRow.hidden = !applied;
    promoRow.querySelector('strong')!.textContent = applied ? `−${formatMoney(applied.saving)}` : '';
    page.querySelector('[data-cart-subtotal]')!.textContent = cart.getDisplayTotal();
    totalPrice.textContent = applied ? formatMoney(applied.total) : cart.getDisplayTotal();
    if (!requestedInitial && available && input.value) {
      requestedInitial = true;
      queueMicrotask(() => { if (page.isConnected && !pending) form.requestSubmit(); });
    }
    const recommendations = page.querySelector<HTMLElement>('[data-cart-recommendations]');
    if (recommendations && userId && cart.canUseCart() && !cart.isLoading()) {
      recommendations.hidden = cart.hasItems();
      if (!recommendations.hidden && !shownEmptyRecommendations) {
        shownEmptyRecommendations = true;
        void renderRecommendations(recommendations, '/products/recommendations', 'Рекомендуем вам', cart);
      }
    }
    const missing = applied ? Math.max(0, settings.minOrderAmount - applied.total) : cart.getMinOrderRemaining();
    remaining.textContent = '';
    if (!settings.checkoutEnabled) {
      remaining.textContent = 'Оформление заказов временно недоступно';
    } else if (missing > 0 && !cart.isLoading()) {
      remaining.textContent = `Добавьте товаров ещё на ${formatMoney(missing)}`;
    }
    const canCheckout = cart.canCheckout() && missing <= 0 && !pending;
    const hasItems = cart.hasItems();
    checkoutLink.dataset.empty = String(!hasItems);
    checkoutLink.setAttribute('aria-disabled', String(!canCheckout));
    checkoutLink.tabIndex = canCheckout ? 0 : -1;
  }

  checkoutLink.addEventListener('click', (event) => {
    blockUnavailableNavigation(event, checkoutLink.getAttribute('aria-disabled') === 'false');
  });

  initPromoChooser(form, (code) => {
    if (applied?.code === code || input.disabled) return;
    applied = null;
    savePromo(userId);
    input.value = code;
    form.requestSubmit();
  }, () => new Set(cart.getItems().map((item) => item.category ?? '')));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const code = input.value.trim();
    if (!userId || !code || input.disabled || applied) return;
    const signature = basketSignature;
    pending = true;
    promoStatus.textContent = 'Проверяем промокод…';
    renderPageCart();
    try {
      const response = await authorizedFetch(`/buyers/${encodeURIComponent(userId)}/basket/promo`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ promocode: code }),
      });
      const result = await response.json() as { priceResult?: number; priceWithDiscount?: number; promocodeErrMessage?: string };
      if (!page.isConnected) return;
      if (signature !== basketSignature) throw new Error('Корзина изменилась. Примените промокод ещё раз');
      if (!response.ok || result.priceResult === undefined || result.priceWithDiscount === undefined) {
        throw new Error(result.promocodeErrMessage || 'Не удалось применить промокод');
      }
      const saving = (Math.round(result.priceWithDiscount * 100) - Math.round(result.priceResult * 100)) / 100;
      if (saving <= 0) throw new Error('Нет подходящих товаров в корзине');
      applied = { code, total: result.priceResult, saving };
      savePromo(userId, code);
      promoStatus.textContent = '';
    } catch (error) {
      savePromo(userId);
      promoStatus.textContent = error instanceof Error ? error.message : 'Не удалось применить промокод';
    } finally {
      pending = false;
      if (page.isConnected) renderPageCart();
    }
  });
  remove.onclick = () => {
    applied = null;
    input.value = '';
    savePromo(userId);
    promoStatus.textContent = 'Промокод удалён';
    renderPageCart();
  };

  itemsContainer.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('button');
    const itemElement = button?.closest('[data-cart-item-id]');
    if (!(button instanceof HTMLButtonElement) || !itemElement) {
      return;
    }

    const productId = Number(itemElement.getAttribute('data-cart-item-id') ?? undefined);
    if (button.classList.contains('cart-item__remove')) {
      cart.removeProduct(productId);
    } else if (button.classList.contains('cart-item__increase')) {
      cart.changeProductQuantity(productId, 1);
    } else if (button.classList.contains('cart-item__decrease')) {
      cart.changeProductQuantity(productId, -1);
    }
  });

  renderPageCart();
}
