import { renderRecommendations, updateRecommendationCart } from '../../components/recommendations/recommendations.js';
import { getCurrentUser } from '../../shared/auth.js';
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
  let shownEmptyRecommendations = false;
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
    }));
    count.textContent = cart.getDisplayCount();
    totalPrice.textContent = cart.getDisplayTotal();
    const recommendations = page.querySelector<HTMLElement>('[data-cart-recommendations]');
    if (recommendations && userId && cart.canUseCart() && !cart.isLoading()) {
      recommendations.hidden = cart.hasItems();
      if (!recommendations.hidden && !shownEmptyRecommendations) {
        shownEmptyRecommendations = true;
        void renderRecommendations(recommendations, '/products/recommendations', 'Рекомендуем вам', cart);
      }
    }
    const missing = cart.getMinOrderRemaining();
    remaining.textContent = '';
    if (!settings.checkoutEnabled) {
      remaining.textContent = 'Оформление заказов временно недоступно';
    } else if (missing > 0 && !cart.isLoading()) {
      remaining.textContent = `Добавьте товаров ещё на ${formatMoney(missing)}`;
    }
    const canCheckout = cart.canCheckout();
    const hasItems = cart.hasItems();
    checkoutLink.dataset.empty = String(!hasItems);
    checkoutLink.setAttribute('aria-disabled', String(!canCheckout));
    checkoutLink.tabIndex = canCheckout ? 0 : -1;
  }

  checkoutLink.addEventListener('click', (event) => {
    blockUnavailableNavigation(event, cart.canCheckout());
  });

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
