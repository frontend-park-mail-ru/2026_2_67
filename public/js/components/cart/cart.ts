import { cartTemplate } from '../../templates/templates.js';
import type { CartItem } from './cart-model.js';
import { getCartSession } from './cart-state.js';
import { updateCartMarkup } from './cart-dom.js';
import { formatMoney } from '../../shared/format-money.js';
import { settings, watchSettings } from '../../shared/onlineconf.js';

let disconnectPage: (() => void) | undefined;

export interface CartController {
  getProductQuantity(productId: number): number;
  getCheckedAvailableCount(productId: number): number | undefined;
  getItems(): CartItem[];
  getDisplayItems(): (CartItem & { stockWarning: string; increaseDisabled: boolean })[];
  isIncreaseDisabled(productId: number): boolean;
  isRequestedCountRejected(productId: number, count: number): boolean;
  getDisplayCount(): string;
  getDisplayTotal(): string;
  isLoading(): boolean;
  isUpdating(): boolean;
  canUseCart(): boolean;
  hasItems(): boolean;
  canCheckout(): boolean;
  getMinOrderRemaining(): number;
  getErrorMessage(): string;
  reloadCart(): Promise<void>;
  changeProductQuantity(productId: number, change: number): void;
  addProductQuantity(productId: number, count: number): Promise<boolean>;
  setProductQuantity(productId: number, count: number): Promise<boolean>;
  removeProduct(productId: number): void;
}

function requireCartElement(page: Element, selector: string): HTMLElement {
  const element = page.querySelector(selector);
  if (!(element instanceof HTMLElement)) {
    throw new Error('Не найдены элементы корзины');
  }
  return element;
}

/** Подключает корзину к странице и возвращает её данные и действия. */
export function initCart(page: Element, userId: string | undefined, onCartChange: (productId: number | null) => void = () => {}): CartController {
  disconnectPage?.();
  const cartButton = requireCartElement(page, '.site-header__icon--cart');
  const cartCount = requireCartElement(cartButton, '.site-header__cart-count');
  const cartPanel = requireCartElement(page, '#cart-panel');
  const cart = getCartSession(userId);
  const { getItems, getProductQuantity, getDisplayItems, getDisplayCount, getDisplayTotal,
    getMinOrderRemaining, isLoading, changeProductQuantity, setProductQuantity, removeProduct } = cart;
  let connected = true;

  function renderCart(): void {
    const cartValidityIndicator = cart.getValidityIndicator();
    const count = getItems().reduce((sum, item) => sum + item.quantity, 0);
    cartCount.hidden = count === 0 && !cartValidityIndicator;
    cartCount.textContent = cartValidityIndicator ? '!' : count > 99 ? '99+' : String(count);
    cartCount.classList.toggle('site-header__cart-count--invalid', cartValidityIndicator);
    cartButton.setAttribute('aria-label', count ? `Корзина, ${getDisplayCount()}` : 'Корзина');
    updateCartMarkup(cartPanel, cartTemplate({
      items: getDisplayItems(),
      loading: isLoading(),
      updating: cart.isUpdating(),
      errorMessage: cart.getErrorMessage(),
      canUseCart: cart.canUseCart(),
      itemCountText: getDisplayCount(),
      totalPrice: getDisplayTotal(),
      minOrderAmount: formatMoney(settings.minOrderAmount),
      minOrderRemaining: cart.canUseCart() && getMinOrderRemaining() ? formatMoney(getMinOrderRemaining()) : '',
    }));
  }

  function updatePage(productId: number | null, shake = false): void {
    if (!connected) return;
    if (!page.isConnected) { disconnect(); return; }
    if (shake) {
      cartCount.classList.remove('site-header__cart-count--shake');
      void cartCount.offsetWidth;
      cartCount.classList.add('site-header__cart-count--shake');
      return;
    }
    renderCart();
    onCartChange(productId);
  }

  function handleProductButtonClick(event: Event): void {
    if (!(event.target instanceof Element)) return;
    const addButton = event.target.closest('.product-card__add-to-cart');
    const increaseButton = event.target.closest('.product-card__increase');
    const decreaseButton = event.target.closest('.product-card__decrease');
    if (!addButton && !increaseButton && !decreaseButton) {
      return;
    }

    event.stopPropagation();
    if (!userId && addButton) {
      openGuestCartPanel();
      return;
    }
    const card = event.target.closest('[data-product-id]');
    const productId = Number(card?.getAttribute('data-product-id') ?? undefined);
    if (addButton) {
      void setProductQuantity(productId, 1);
    } else {
      changeProductQuantity(productId, increaseButton ? 1 : -1);
    }
  }

  function handleCartItemClick(event: Event): void {
    if (!(event.target instanceof Element)) return;
    const decreaseButton = event.target.closest('.cart-item__decrease');
    const increaseButton = event.target.closest('.cart-item__increase');
    const removeButton = event.target.closest('.cart-item__remove');
    if (!decreaseButton && !increaseButton && !removeButton) {
      return;
    }

    event.stopPropagation();
    const cartItem = event.target.closest('[data-cart-item-id]');
    if (!cartItem) {
      return;
    }
    const productId = Number(cartItem.getAttribute('data-cart-item-id') ?? undefined);
    if (removeButton) {
      removeProduct(productId);
    } else {
      changeProductQuantity(productId, increaseButton ? 1 : -1);
    }
  }

  function openGuestCartPanel(): void {
    let dialog = page.querySelector<HTMLDialogElement>('.cart-login-dialog');
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'profile-edit-dialog cart-login-dialog';
      dialog.setAttribute('aria-labelledby', 'cart-login-title');
      dialog.innerHTML = cartTemplate({ isGuest: true });
      page.append(dialog);
      dialog.querySelector('[data-close-cart-login]')?.addEventListener('click', () => dialog?.close());
      dialog.addEventListener('click', (event) => {
        if (event.target !== dialog) return;
        const bounds = dialog!.getBoundingClientRect();
        const outside = event.clientX < bounds.left || event.clientX > bounds.right
          || event.clientY < bounds.top || event.clientY > bounds.bottom;
        if (outside) dialog?.close();
      });
    }
    if (!dialog.open) dialog.showModal();
  }

  function handleCartButtonClick(event: Event): void {
    event.stopPropagation();
    if (!userId && cartPanel.hidden) {
      openGuestCartPanel();
      return;
    }
    cartPanel.hidden = !cartPanel.hidden;
    cartButton.setAttribute('aria-expanded', String(!cartPanel.hidden));
  }

  function handleCloseButtonClick(event: Event): void {
    if (event.target instanceof Element && event.target.closest('.cart-header__close')) {
      event.stopPropagation();
      cartPanel.hidden = true;
      cartButton.setAttribute('aria-expanded', 'false');
    }
  }

  function handleOutsideClick(event: Event): void {
    if (event.target instanceof Element && event.target.closest('.product-card__add-to-cart')) return;
    if (!cartPanel.hidden && (!(event.target instanceof Node) || !cartPanel.contains(event.target))) {
      cartPanel.hidden = true;
      cartButton.setAttribute('aria-expanded', 'false');
    }
  }

  function handleQuantityChange(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('.cart-item__quantity, .product-card__quantity')) return;
    const item = input.closest('[data-cart-item-id], [data-product-id]');
    const productId = Number(item?.getAttribute('data-cart-item-id') ?? item?.getAttribute('data-product-id'));
    const count = input.valueAsNumber;
    const submittedValue = input.value;
    void setProductQuantity(productId, count).then(() => {
      if (connected && input.isConnected && input.value === submittedValue) input.value = String(getProductQuantity(productId));
    });
    if (!Number.isInteger(count) || count < 1 || count > 99) input.value = String(getProductQuantity(productId));
  }
  function handleRetryClick(event: Event): void {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('[data-cart-retry]');
    if (!(button instanceof HTMLButtonElement)) return;
    event.stopPropagation();
    button.disabled = true;
    void cart.reloadCart().finally(() => updatePage(null));
  }
  const unwatchSettings = watchSettings(page, () => updatePage(null));
  const observer = new window.MutationObserver(() => {
    if (!page.isConnected) disconnect();
  });
  observer.observe(page.ownerDocument.documentElement, { childList: true, subtree: true });
  const unsubscribe = cart.subscribe(updatePage, disconnect, () => page.isConnected);

  function disconnect(): void {
    if (!connected) return;
    connected = false;
    observer.disconnect();
    unsubscribe();
    unwatchSettings();
    page.removeEventListener('click', handleProductButtonClick);
    page.removeEventListener('change', handleQuantityChange);
    page.removeEventListener('click', handleRetryClick);
    cartPanel.removeEventListener('click', handleCartItemClick);
    cartPanel.removeEventListener('click', handleCloseButtonClick);
    cartButton.removeEventListener('click', handleCartButtonClick);
    page.removeEventListener('click', handleOutsideClick);
    if (disconnectPage === disconnect) disconnectPage = undefined;
  }

  disconnectPage = disconnect;
  page.addEventListener('click', handleProductButtonClick);
  page.addEventListener('change', handleQuantityChange);
  page.addEventListener('click', handleRetryClick);
  cartPanel.addEventListener('click', handleCartItemClick);
  cartPanel.addEventListener('click', handleCloseButtonClick);
  cartButton.addEventListener('click', handleCartButtonClick);
  page.addEventListener('click', handleOutsideClick);
  if (userId) renderCart();
  // Callers assign the returned controller before their first callback runs.
  queueMicrotask(() => updatePage(null));
  return cart;
}
