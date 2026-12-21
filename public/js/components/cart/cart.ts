import { cartTemplate } from '../../templates/templates.js';
import { addBasketProduct, BasketRequestError, getBasket, getBasketValidity, setBasketProductCount } from './cart-api.js';
import { mapBasket } from './cart-model.js';
import type { CartItem, CartModel } from './cart-model.js';
import { confirmAvailableCount, decorateStockItems, isQuantityRejected, isRequestedCountRejected, stockRejection, markRejectedCount, reconcileStockState, setUnavailableProducts } from './stock-state.js';
import { updateCartMarkup } from './cart-dom.js';
import { formatMoney } from '../../shared/format-money.js';
import { rememberedProduct } from '../../data/product-session.js';
import { fetchProduct } from '../../pages/product/load-product.js';
import { minOrderRemaining } from '../../shared/min-order.js';
import { settings, watchSettings } from '../../shared/onlineconf.js';
import { getCurrentUser } from '../../shared/auth.js';

const itemCountRules = new Intl.PluralRules('ru-RU');
const itemCountWords: Record<string, string> = { one: 'товар', few: 'товара', many: 'товаров', other: 'товара' };
const VALIDITY_INTERVAL_MS = 5000;
let cartPanelFitBound = false;

function fitCartPanel(panel: HTMLElement): void {
  // Ограничиваем панель фактическим положением под шапкой, а не фиксированным отступом.
  if (panel.hidden) return;
  if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches) {
    panel.style.removeProperty('height');
    return;
  }
  const available = window.innerHeight - panel.getBoundingClientRect().top - 16;
  panel.style.height = `${Math.min(680, Math.max(0, available))}px`;
}

export interface CartController {
  getProductQuantity(productId: number): number;
  getDisplayAvailableCount(productId: number, catalogCount?: number): number | undefined;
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
  const cartButton = requireCartElement(page, '.site-header__icon--cart');
  const cartCount = requireCartElement(cartButton, '.site-header__cart-count');
  const cartPanel = requireCartElement(page, '#cart-panel');
  if (!cartPanelFitBound) {
    cartPanelFitBound = true;
    window.addEventListener('resize', () => {
      const panel = document.querySelector<HTMLElement>('#cart-panel');
      if (panel && !panel.hidden) fitCartPanel(panel);
    });
  }
  let cart: CartModel | null = null;
  let serverTotal = 0;
  let needsReload = false;
  let activeRequests = 0;
  let errorMessage = '';
  let validityError = false;
  let cartLoadVersion = 0;
  const versions = new Map<number, number>();
  const committedItems = new Map<number, CartItem>();
  const pendingCounts = new Map<number, number>();
  const stockLimitAttempts = new Set<number>();
  const stockWarningTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const validityStockLimits = new Map<number, number>();
  const mutationStockLimits = new Map<number, number>();
  const recoveredStock = new Set<number>();
  const refreshedCatalogStock = new Map<number, number>();
  const checkingStock = new Set<number>();
  const stockCheckErrors = new Set<number>();
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const mutationWaiters = new Map<number, Array<{ version: number; resolve: (success: boolean) => void }>>();
  let mutationRunning = false;
  let validityTimer: ReturnType<typeof setInterval> | undefined;
  let validityRequestVersion = 0;
  let validityPending = false;
  let validityIndicator = false;

  function getItems(): CartItem[] {
    return cart?.items ?? [];
  }

  function getDisplayItems(): (CartItem & { stockWarning: string; increaseDisabled: boolean })[] {
    return userId ? decorateStockItems(userId, getItems(), getCheckedStock).map((item) => ({
      ...item,
      increaseDisabled: isIncreaseDisabled(item.id),
      stockWarning: item.stockWarning || (stockCheckErrors.has(item.id) ? 'Не удалось проверить наличие' : stockLimitAttempts.has(item.id) ? 'В наличии больше нет' : ''),
    })) : [];
  }

  function isIncreaseDisabled(productId: number): boolean {
    const available = getCheckedStock(productId);
    return checkingStock.has(productId) || (available !== undefined && getProductQuantity(productId) >= available)
      || Boolean(userId && isQuantityRejected(userId, productId, getProductQuantity(productId)));
  }

  function getProductQuantity(productId: number): number {
    return getItems().find((item) => item.id === productId)?.quantity ?? 0;
  }

  function hasItems(): boolean {
    return Boolean(cart?.items.length);
  }

  function canCheckout(): boolean {
    return settings.checkoutEnabled && hasItems() && getMinOrderRemaining() === 0 && !isBusy() && !needsReload && !errorMessage;
  }

  function getMinOrderRemaining(): number {
    return minOrderRemaining(cart?.priceSum ?? 0);
  }

  function isBusy(): boolean {
    return activeRequests > 0 || pendingCounts.size > 0;
  }

  function isLoading(): boolean {
    return Boolean(userId) && cart === null && !errorMessage;
  }

  function getDisplayCount(): string {
    if (isLoading()) {
      return 'Загрузка…';
    }
    if (errorMessage && !cart) {
      return '—';
    }
    const count = getItems().reduce((sum, item) => sum + item.quantity, 0);
    return `${count} ${itemCountWords[itemCountRules.select(count)]}`;
  }

  function getDisplayTotal(): string {
    if (isLoading()) {
      return 'Загрузка…';
    }
    if (errorMessage && !cart) {
      return '—';
    }
    return needsReload ? '—' : formatMoney(cart?.priceSum ?? 0);
  }

  function renderCart(): void {
    const count = getItems().reduce((sum, item) => sum + item.quantity, 0);
    cartCount.hidden = count === 0 && !validityIndicator;
    cartCount.textContent = validityIndicator ? '!' : count > 99 ? '99+' : String(count);
    cartCount.classList.toggle('site-header__cart-count--invalid', validityIndicator);
    cartButton.setAttribute('aria-label', count ? `Корзина, ${getDisplayCount()}` : 'Корзина');
    updateCartMarkup(cartPanel, cartTemplate({
      items: getDisplayItems(),
      loading: isLoading(),
      updating: isBusy(),
      errorMessage,
      canUseCart: Boolean(cart),
      itemCountText: getDisplayCount(),
      totalPrice: getDisplayTotal(),
      minOrderAmount: formatMoney(settings.minOrderAmount),
      minOrderRemaining: cart && getMinOrderRemaining() ? formatMoney(getMinOrderRemaining()) : '',
    }));
  }

  function updatePage(productId: number | null): void {
    renderCart();
    onCartChange(productId);
  }

  function getCheckedStock(productId: number): number | undefined {
    const validityLimit = validityStockLimits.get(productId);
    const mutationLimit = mutationStockLimits.get(productId);
    if (validityLimit === undefined) return mutationLimit;
    if (mutationLimit === undefined) return validityLimit;
    return Math.min(validityLimit, mutationLimit);
  }

  function getDisplayAvailableCount(productId: number, catalogCount?: number): number | undefined {
    const confirmedLimit = getCheckedStock(productId);
    if (confirmedLimit !== undefined) return confirmedLimit;
    const hint = getStockHint(productId, catalogCount);
    return hint === 0 && getProductQuantity(productId) > 0 ? undefined : hint;
  }

  function getCatalogCount(productId: number): number | undefined {
    const product: unknown = rememberedProduct(productId);
    const count = typeof product === 'object' && product !== null && 'availableCount' in product
      ? (product as { availableCount?: unknown }).availableCount : undefined;
    return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
  }

  function getStockHint(productId: number, catalogCount = getCatalogCount(productId)): number | undefined {
    return refreshedCatalogStock.get(productId) ?? (recoveredStock.has(productId) ? undefined : catalogCount);
  }

  function itemFromProduct(productId: number, count: number): CartItem {
    const product = rememberedProduct(productId);
    return {
      id: productId,
      title: product?.name ?? 'Товар',
      image: product?.pictureUrls?.[0] ?? '',
      unitPrice: product?.priceResult ?? 0,
      price: formatMoney((product?.priceResult ?? 0) * count),
      quantity: count,
    };
  }

  function rebuildCart(): void {
    if (!cart) return;
    const items = [...committedItems.values()]
      .map((item) => {
        const desired = pendingCounts.get(item.id);
        if (desired === undefined) return { ...item };
        return { ...item, quantity: desired, price: formatMoney(item.unitPrice * desired) };
      })
      .filter((item) => item.quantity > 0);
    for (const [productId, desired] of pendingCounts) {
      if (desired <= 0 || committedItems.has(productId)) continue;
      items.push(itemFromProduct(productId, desired));
    }
    cart = { items, priceSum: pendingCounts.size ? items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0) : serverTotal };
  }

  async function loadCart(): Promise<void> {
    if (!userId || activeRequests > 0) {
      return;
    }
    const loadVersion = ++cartLoadVersion;
    try {
      const loadedCart = mapBasket(await getBasket(userId));
      if (loadVersion !== cartLoadVersion) return;
      committedItems.clear();
      loadedCart.items.forEach((item) => committedItems.set(item.id, { ...item }));
      cart = loadedCart;
      serverTotal = loadedCart.priceSum;
      needsReload = false;
      rebuildCart();
      reconcileStockState(userId, cart.items);
      errorMessage = '';
    } catch (error) {
      if (loadVersion !== cartLoadVersion) return;
      needsReload = true;
      failPendingMutations();
      errorMessage = error instanceof BasketRequestError && error.status === 401
        ? 'Войдите в аккаунт снова, чтобы загрузить корзину'
        : 'Не удалось загрузить корзину. Повторите загрузку';
    }
    updatePage(null);
    if (!needsReload) void drainMutations();
  }

  function isCartMounted(): boolean {
    return page.isConnected && page.contains(cartButton);
  }

  function stopValidityPolling(): void {
    clearInterval(validityTimer);
    document.removeEventListener('visibilitychange', checkMountedCart);
  }

  function checkMountedCart(): void {
    if (!isCartMounted() || getCurrentUser()?.userId !== userId) {
      stopValidityPolling();
      return;
    }
    void checkValidity();
  }

  async function checkValidity(): Promise<void> {
    if (!userId || getCurrentUser()?.userId !== userId || document.hidden || validityPending || !isCartMounted()) return;
    validityPending = true;
    const requestVersion = ++validityRequestVersion;
    const checkedCartVersion = cartLoadVersion;
    const canConfirmRestock = !isBusy() && !needsReload;
    try {
       const validity = await getBasketValidity(userId);
       if (requestVersion !== validityRequestVersion || !isCartMounted() || getCurrentUser()?.userId !== userId) return;
       const checkedLimits = new Map(validity.products.map(({ id, newAvailableCount }) => [id, newAvailableCount]));
       if (canConfirmRestock && !isBusy() && !needsReload && checkedCartVersion === cartLoadVersion) {
         for (const [id, previousLimit] of validityStockLimits) {
           const quantity = committedItems.get(id)?.quantity ?? 0;
           // A valid basket proves restock only if its quantity still exceeds the old limit.
           if (!checkedLimits.has(id) && quantity > previousLimit) {
             validityStockLimits.delete(id);
             recoveredStock.add(id);
           }
         }
       }
       for (const [id, count] of checkedLimits) validityStockLimits.set(id, count);
       setUnavailableProducts(userId, validity.products);
       validityError = false;
        validityIndicator = validity.isInvalid;
       if (validity.isInvalid) {
         shakeValidityIndicator();
       }
    } catch {
      if (requestVersion !== validityRequestVersion || !isCartMounted() || getCurrentUser()?.userId !== userId) return;
      validityError = true;
    } finally {
      validityPending = false;
    }
    if (!validityError) updatePage(null);
  }

  function shakeValidityIndicator(): void {
    cartCount.classList.remove('site-header__cart-count--shake');
    void cartCount.offsetWidth;
    cartCount.classList.add('site-header__cart-count--shake');
  }

  function scheduleSave(productId: number): void {
    const oldTimer = timers.get(productId);
    if (oldTimer) clearTimeout(oldTimer);
    timers.set(productId, setTimeout(() => {
      timers.delete(productId);
      void drainMutations();
    }, 500));
  }

  function settleMutation(productId: number, version: number, success: boolean): void {
    const waiters = mutationWaiters.get(productId);
    if (!waiters) return;
    const remaining = waiters.filter((waiter) => {
      if (waiter.version > version) return true;
      waiter.resolve(waiter.version === version && success);
      return false;
    });
    if (remaining.length) mutationWaiters.set(productId, remaining);
    else mutationWaiters.delete(productId);
  }

  function failPendingMutations(): void {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    pendingCounts.clear();
    for (const productId of mutationWaiters.keys()) settleMutation(productId, Infinity, false);
    rebuildCart();
  }

  async function flushProduct(productId: number, target: number, version: number): Promise<void> {
    if (!userId || !cart || getCurrentUser()?.userId !== userId) {
      failPendingMutations();
      updatePage(null);
      return;
    }
    const currentCount = committedItems.get(productId)?.quantity ?? 0;
    ++cartLoadVersion;
    activeRequests += 1;
    let writeSucceeded = false;
    updatePage(productId);
    try {
      if (currentCount === 0 && target === 0) {
        if ((versions.get(productId) ?? 0) === version) {
          pendingCounts.delete(productId);
          committedItems.delete(productId);
          rebuildCart();
        }
        settleMutation(productId, version, true);
        return;
      }
      if (currentCount === 0) await addBasketProduct(userId, productId, target);
      else await setBasketProductCount(userId, productId, target);
      writeSucceeded = true;
      // The write succeeded even if the following read fails.
      const committed = committedItems.get(productId) ?? itemFromProduct(productId, target);
      if (target) committedItems.set(productId, { ...committed, quantity: target, price: formatMoney(committed.unitPrice * target) });
      else committedItems.delete(productId);
      needsReload = true;
      const loaded = mapBasket(await getBasket(userId));
      needsReload = false;
      serverTotal = loaded.priceSum;
      const serverItems = loaded.items;
      committedItems.clear();
      serverItems.forEach((item) => committedItems.set(item.id, { ...item }));
      if ((versions.get(productId) ?? 0) === version) {
        pendingCounts.delete(productId);
        confirmAvailableCount(userId, productId, target);
        errorMessage = '';
      }
      rebuildCart();
      settleMutation(productId, version, true);
    } catch (error) {
      if (writeSucceeded) {
        serverTotal = [...committedItems.values()].reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
        settleMutation(productId, version, true);
        failPendingMutations();
        errorMessage = 'Не удалось загрузить актуальную корзину. Повторите загрузку';
        return;
      }
      if (!(error instanceof BasketRequestError) || error.status >= 500) needsReload = true;
      const rejection = error instanceof BasketRequestError
        ? stockRejection(error.status, error.method, currentCount, target, error.responseBody) : null;
      if (rejection) {
        const availableCount = rejection.availableCount ?? (target === 1 ? 0 : undefined);
        if (availableCount !== undefined) {
          ++validityRequestVersion;
          mutationStockLimits.set(productId, availableCount);
          confirmAvailableCount(userId, productId, availableCount);
        } else {
          markRejectedCount(userId, productId, target);
        }
      }
      if (error instanceof BasketRequestError && error.status === 422) shakeValidityIndicator();
      if ((versions.get(productId) ?? 0) === version) {
        pendingCounts.delete(productId);
        rebuildCart();
        if (!rejection) {
          errorMessage = 'Не удалось обновить корзину. Попробуйте снова';
        } else if (rejection.availableCount === 0 || target === 1) {
          errorMessage = 'Товара сейчас нет в наличии';
        } else {
          errorMessage = 'Выбранного количества нет в наличии';
        }
      }
      settleMutation(productId, version, false);
      if (needsReload) errorMessage = 'Не удалось загрузить актуальную корзину. Повторите загрузку';
      if (error instanceof BasketRequestError && error.status === 401) {
        needsReload = true;
        errorMessage = 'Войдите в аккаунт снова, чтобы изменить корзину';
      }
      if (needsReload) failPendingMutations();
    } finally {
      activeRequests -= 1;
      updatePage(needsReload ? null : productId);
    }
  }

  async function drainMutations(): Promise<void> {
    if (mutationRunning) return;
    if (needsReload || !userId || !cart || getCurrentUser()?.userId !== userId) {
      failPendingMutations();
      updatePage(null);
      return;
    }
    const ready = [...pendingCounts.entries()].find(([productId]) => !timers.has(productId));
    if (!ready) return;
    mutationRunning = true;
    const [productId, target] = ready;
    const version = versions.get(productId) ?? 0;
    try {
      await flushProduct(productId, target, version);
    } finally {
      mutationRunning = false;
      if (!needsReload && [...pendingCounts.keys()].some((id) => !timers.has(id))) void drainMutations();
    }
  }

  function showStockLimit(productId: number): void {
    stockCheckErrors.delete(productId);
    stockLimitAttempts.add(productId);
    const timer = stockWarningTimers.get(productId);
    if (timer) clearTimeout(timer);
    stockWarningTimers.set(productId, setTimeout(() => {
      stockWarningTimers.delete(productId);
      stockLimitAttempts.delete(productId);
      if (page.isConnected) updatePage(productId);
    }, 4000));
    updatePage(productId);
  }

  async function checkStockAndSave(productId: number, newCount: number, currentCount: number): Promise<boolean> {
    const version = versions.get(productId);
    checkingStock.add(productId);
    stockCheckErrors.delete(productId);
    stockLimitAttempts.delete(productId);
    updatePage(productId);
    let count: number | undefined;
    try {
      count = (await fetchProduct(productId))?.availableCount;
    } catch {
      // An unavailable check must not change the basket.
    } finally {
      checkingStock.delete(productId);
    }
    if (!page.isConnected || getCurrentUser()?.userId !== userId) return false;
    if (versions.get(productId) !== version || getProductQuantity(productId) !== currentCount) {
      updatePage(productId);
      return false;
    }
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
      stockCheckErrors.add(productId);
      updatePage(productId);
      return false;
    }
    refreshedCatalogStock.set(productId, count);
    if (newCount > count) {
      showStockLimit(productId);
      return false;
    }
    const saved = saveProductCount(productId, newCount);
    updatePage(productId);
    return saved;
  }

  function saveProductCount(productId: number, newCount: number): Promise<boolean> {
    if (!userId || getCurrentUser()?.userId !== userId || !cart || needsReload || !Number.isInteger(productId) || productId <= 0) {
      return Promise.resolve(false);
    }

    if (!Number.isSafeInteger(newCount) || newCount < 0) {
      return Promise.resolve(false);
    }
    const currentCount = getProductQuantity(productId);
    if (newCount === currentCount) return Promise.resolve(false);
    if (newCount > currentCount) {
      if (checkingStock.has(productId) || isRequestedCountRejected(userId, productId, newCount)) return Promise.resolve(false);
      const confirmedLimit = getCheckedStock(productId);
      if (confirmedLimit !== undefined && newCount > confirmedLimit) {
        showStockLimit(productId);
        return Promise.resolve(false);
      }
      const hint = getStockHint(productId);
      if (confirmedLimit === undefined && hint !== undefined && newCount > hint) {
        if (currentCount > 0) return checkStockAndSave(productId, newCount, currentCount);
        showStockLimit(productId);
        return Promise.resolve(false);
      }
    }
    stockCheckErrors.delete(productId);
    stockLimitAttempts.delete(productId);
    const warningTimer = stockWarningTimers.get(productId);
    if (warningTimer) clearTimeout(warningTimer);
    stockWarningTimers.delete(productId);
    const version = (versions.get(productId) ?? 0) + 1;
    versions.set(productId, version);
    pendingCounts.set(productId, newCount);
    if (!committedItems.has(productId) && newCount > 0) committedItems.set(productId, itemFromProduct(productId, 0));
    rebuildCart();
    errorMessage = '';
    updatePage(productId);
    scheduleSave(productId);
    return new Promise((resolve) => {
      const waiters = mutationWaiters.get(productId) ?? [];
      waiters.push({ version, resolve });
      mutationWaiters.set(productId, waiters);
    });
  }

  function addProductQuantity(productId: number, count: number): Promise<boolean> {
    if (!Number.isInteger(count) || count < 1) return Promise.resolve(false);
    return saveProductCount(productId, getProductQuantity(productId) + count);
  }

  function setProductQuantity(productId: number, count: number): Promise<boolean> {
    if (!cart || !Number.isSafeInteger(count) || count < 1) return Promise.resolve(false);
    if (count === getProductQuantity(productId)) return Promise.resolve(true);
    return saveProductCount(productId, count);
  }

  function changeProductQuantity(productId: number, change: number): void {
    const currentCount = getProductQuantity(productId);
    if (currentCount > 0) {
      const availableCount = getCheckedStock(productId);
      const newCount = change < 0 && availableCount !== undefined && currentCount > availableCount
        ? availableCount : Math.max(0, currentCount + change);
      void saveProductCount(productId, newCount);
    }
  }

  function removeProduct(productId: number): void {
    saveProductCount(productId, 0);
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
      saveProductCount(productId, 1);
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
    if (!cartPanel.hidden) fitCartPanel(cartPanel);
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

  watchSettings(page, () => updatePage(null));
  if (userId) {
    renderCart();
    loadCart();
    checkMountedCart();
    validityTimer = setInterval(checkMountedCart, VALIDITY_INTERVAL_MS);
    document.addEventListener('visibilitychange', checkMountedCart);
  }
  page.addEventListener('click', handleProductButtonClick);
  page.addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('.cart-item__quantity, .product-card__quantity')) return;
    const item = input.closest('[data-cart-item-id], [data-product-id]');
    const productId = Number(item?.getAttribute('data-cart-item-id') ?? item?.getAttribute('data-product-id'));
    const count = input.valueAsNumber;
    void setProductQuantity(productId, count).then(() => {
      if (input.isConnected) input.value = String(getProductQuantity(productId));
    });
    if (!Number.isSafeInteger(count) || count < 1) input.value = String(getProductQuantity(productId));
  });
  page.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-cart-retry]')) void loadCart();
  });
  cartPanel.addEventListener('click', handleCartItemClick);
  cartPanel.addEventListener('click', handleCloseButtonClick);
  cartButton.addEventListener('click', handleCartButtonClick);
  page.addEventListener('click', handleOutsideClick);

  return {
    getProductQuantity,
    getDisplayAvailableCount,
    getItems,
    getDisplayItems,
    isIncreaseDisabled,
    isRequestedCountRejected: (productId, count) => {
      const available = getCheckedStock(productId);
      return (available !== undefined && count > available)
        || Boolean(userId && isRequestedCountRejected(userId, productId, count));
    },
    getDisplayCount,
    getDisplayTotal,
    isLoading,
    isUpdating: isBusy,
    canUseCart: () => Boolean(cart),
    hasItems,
    canCheckout,
    getMinOrderRemaining,
    getErrorMessage: () => errorMessage,
    reloadCart: loadCart,
    changeProductQuantity,
    addProductQuantity,
    setProductQuantity,
    removeProduct,
  };
}
