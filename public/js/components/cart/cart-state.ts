import { addBasketProduct, BasketRequestError, getBasket, getBasketValidity, setBasketProductCount } from './cart-api.js';
import { mapBasket } from './cart-model.js';
import type { CartItem, CartModel } from './cart-model.js';
import type { CartController } from './cart.js';
import { confirmAvailableCount, decorateStockItems, getNewAvailableCount, isQuantityRejected, isRequestedCountRejected, isStockRejection, markRejectedCount, reconcileStockState, setUnavailableProducts } from './stock-state.js';
import { formatMoney } from '../../shared/format-money.js';
import { rememberedProduct } from '../../data/product-session.js';
import { minOrderRemaining } from '../../shared/min-order.js';
import { settings } from '../../shared/onlineconf.js';

const itemCountRules = new Intl.PluralRules('ru-RU');
const itemCountWords: Record<string, string> = { one: 'товар', few: 'товара', many: 'товаров', other: 'товара' };
const VALIDITY_INTERVAL_MS = 5000;

type Listener = (productId: number | null, shake: boolean) => void;
interface CartSession extends CartController {
  subscribe(listener: Listener, disconnect: () => void, isConnected: () => boolean): () => void;
  dispose(): void;
  getValidityIndicator(): boolean;
}
let session: CartSession | undefined;
let sessionUserId: string | undefined;

export function resetCartState(): void {
  session?.dispose();
  session = undefined;
  sessionUserId = undefined;
}

export function getCartSession(userId: string | undefined): CartSession {
  if (!session || sessionUserId !== userId) {
    resetCartState();
    sessionUserId = userId;
    session = createCartSession(userId);
  }
  return session;
}

function createCartSession(userId: string | undefined): CartSession {
  let alive = true;
  let started = false;
  let validityRunning = false;
  const listeners = new Map<Listener, { disconnect(): void; isConnected(): boolean }>();
  let cart: CartModel | null = null;
  let committedPriceSum = 0;
  let activeRequests = 0;
  let errorMessage = '';
  let requiresSync = false;
  let cartLoadVersion = 0;
  let loadPromise: Promise<void> | undefined;
  const versions = new Map<number, number>();
  const committedItems = new Map<number, CartItem>();
  const pendingCounts = new Map<number, number>();
  const stockLimitAttempts = new Set<number>();
  const stockWarningTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const mutationWaiters = new Map<number, Array<{ version: number; resolve: (success: boolean) => void }>>();
  let mutationRunning = false;
  let mutationPromise: Promise<void> | undefined;
  let validityTimer: ReturnType<typeof setInterval> | undefined;
  let validityRequestVersion = 0;
  let stockRevision = 0;

  function getItems(): CartItem[] {
    return cart?.items ?? [];
  }

  function getDisplayItems(): (CartItem & { stockWarning: string; increaseDisabled: boolean })[] {
    return userId ? decorateStockItems(userId, getItems()).map((item) => ({
      ...item,
      increaseDisabled: isIncreaseDisabled(item.id),
      stockWarning: item.stockWarning || (stockLimitAttempts.has(item.id) ? 'В наличии больше нет' : ''),
    })) : [];
  }

  function isIncreaseDisabled(productId: number): boolean {
    const available = getAvailableCount(productId);
    const quantity = getProductQuantity(productId);
    return quantity >= 99 || (available !== undefined && quantity >= available)
      || Boolean(userId && isQuantityRejected(userId, productId, quantity));
  }

  function getProductQuantity(productId: number): number {
    return getItems().find((item) => item.id === productId)?.quantity ?? 0;
  }

  function hasItems(): boolean {
    return Boolean(cart?.items.length);
  }

  function canCheckout(): boolean {
    return settings.checkoutEnabled && hasItems() && getMinOrderRemaining() === 0 && !isBusy() && !hasUnavailableItems();
  }

  function hasUnavailableItems(): boolean {
    return getItems().some((item) => {
      const available = getAvailableCount(item.id);
      return available !== undefined && item.quantity > available;
    });
  }

  function getMinOrderRemaining(): number {
    return minOrderRemaining(cart?.priceSum ?? 0);
  }

  function isBusy(): boolean {
    return activeRequests > 0 || pendingCounts.size > 0 || requiresSync || Boolean(loadPromise);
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
    return formatMoney(cart?.priceSum ?? 0);
  }

  function updatePage(productId: number | null): void {
    if (!alive) return;
    for (const listener of listeners.keys()) listener(productId, false);
  }

  function getAvailableCount(productId: number): number | undefined {
    return getNewAvailableCount(userId, productId);
  }

  function itemFromProduct(productId: number, count: number): CartItem {
    const product = rememberedProduct(productId);
    return {
      id: productId,
      title: product?.name ?? 'Товар',
      image: product?.pictureUrls?.[0] ?? '',
      unitPrice: product?.priceResult ?? 0,
      originalUnitPrice: product?.price,
      price: formatMoney((product?.priceResult ?? 0) * count),
      quantity: count,
    };
  }

  function rebuildCart(): void {
    if (!cart) return;
    if (requiresSync) {
      cart = { items: [...committedItems.values()].filter((item) => item.quantity > 0).map((item) => ({ ...item })), priceSum: committedPriceSum };
      return;
    }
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
    let priceSum = committedPriceSum;
    for (const [productId, desired] of pendingCounts) {
      const item = committedItems.get(productId) ?? itemFromProduct(productId, 0);
      priceSum += item.unitPrice * (desired - item.quantity);
    }
    cart = { items, priceSum };
  }

  function loadCart(): Promise<void> {
    if (!alive || !userId) return Promise.resolve();
    if (mutationRunning) return mutationPromise ?? Promise.resolve();
    if (!loadPromise) {
      loadPromise = fetchCart().then(() => undefined).finally(() => {
        loadPromise = undefined;
        updatePage(null);
        void drainMutations();
      });
    }
    return loadPromise;
  }

  async function fetchCart(): Promise<boolean> {
    if (!alive || !userId) {
      return false;
    }
    const loadVersion = ++cartLoadVersion;
    try {
      const loadedCart = mapBasket(await getBasket(userId));
      if (!alive || loadVersion !== cartLoadVersion) return false;
      committedItems.clear();
      loadedCart.items.forEach((item) => committedItems.set(item.id, { ...item }));
      committedPriceSum = loadedCart.priceSum;
      cart = loadedCart;
      requiresSync = false;
      rebuildCart();
      reconcileStockState(userId, cart.items);
      errorMessage = '';
      return true;
    } catch {
      if (!alive || loadVersion !== cartLoadVersion) return false;
      requiresSync = true;
      rebuildCart();
      errorMessage = 'Не удалось загрузить корзину. Обновите страницу и попробуйте снова';
      return false;
    }
  }

  async function checkValidity(afterRejection = false): Promise<void> {
    if (!alive || !userId || requiresSync || validityRunning || (mutationRunning && !afterRejection)) return;
    validityRunning = true;
    const requestVersion = ++validityRequestVersion;
    const checkedAt = Date.now();
    const revision = stockRevision;
    try {
       const validity = await getBasketValidity(userId);
       if (!alive || revision !== stockRevision || requestVersion !== validityRequestVersion) return;
       setUnavailableProducts(userId, validity.products, [...committedItems.keys()], checkedAt);
       if (validity.isInvalid) {
         shakeValidityIndicator();
       }
    } catch {
      if (!alive || revision !== stockRevision || requestVersion !== validityRequestVersion) return;
    } finally {
      validityRunning = false;
    }
    updatePage(null);
  }

  function shakeValidityIndicator(): void {
    if (!alive) return;
    for (const listener of listeners.keys()) listener(null, true);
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

  async function flushProduct(productId: number, target: number, version: number): Promise<void> {
    if (!alive || !userId || !cart) return;
    const currentCount = committedItems.get(productId)?.quantity ?? 0;
    activeRequests += 1;
    updatePage(productId);
    let writeSucceeded = false;
    try {
      if (currentCount === target) {
        if ((versions.get(productId) ?? 0) === version) {
          pendingCounts.delete(productId);
          if (target === 0) committedItems.delete(productId);
          rebuildCart();
        }
        settleMutation(productId, version, true);
        return;
      }
      const available = getAvailableCount(productId);
      if (available !== undefined && target > available) {
        if ((versions.get(productId) ?? 0) === version) {
          pendingCounts.delete(productId);
          rebuildCart();
          errorMessage = 'Выбранного количества нет в наличии';
        }
        settleMutation(productId, version, false);
        return;
      }
      stockRevision += 1;
      if (currentCount === 0) await addBasketProduct(userId, productId, target);
      else await setBasketProductCount(userId, productId, target);
      if (!alive) return;
      writeSucceeded = true;
      if ((versions.get(productId) ?? 0) === version) {
        pendingCounts.delete(productId);
        confirmAvailableCount(userId, productId, target);
      }
      if (!await fetchCart() && alive) {
        errorMessage = 'Не удалось сверить корзину после сохранения. Изменение принято сервером. Повторите загрузку корзины';
      }
      settleMutation(productId, version, true);
    } catch (error) {
      if (!alive) return;
      // A server error or a lost response does not prove that the write was rejected.
      const rejected = !writeSucceeded && error instanceof BasketRequestError
        && error.status >= 400 && error.status < 500 && error.status !== 408;
      if (!rejected) {
        requiresSync = true;
        // Newer targets for this product may include the unconfirmed change.
        pendingCounts.delete(productId);
        const timer = timers.get(productId);
        if (timer) clearTimeout(timer);
        timers.delete(productId);
        settleMutation(productId, versions.get(productId) ?? version, false);
        rebuildCart();
        updatePage(null);
        // shortcut: GET cannot prove a lost write has finished; add backend idempotency before automatic retries.
        if (!await fetchCart() && alive) {
          errorMessage = 'Не удалось сверить корзину. Результат изменения неизвестен. Повторите загрузку корзины';
        }
        return;
      }
      const stockExceeded = error instanceof BasketRequestError
        && isStockRejection(error.status, error.method, currentCount, target, error.responseBody);
      if (stockExceeded) markRejectedCount(userId, productId, target);
      if (error instanceof BasketRequestError && error.status === 422) shakeValidityIndicator();
      if ((versions.get(productId) ?? 0) === version) {
        pendingCounts.delete(productId);
        rebuildCart();
        errorMessage = stockExceeded
          ? target === 1 ? 'Товара сейчас нет в наличии' : 'Выбранного количества нет в наличии'
          : 'Не удалось обновить корзину. Попробуйте снова';
      }
      settleMutation(productId, version, false);
      if (stockExceeded) await checkValidity(true);
    } finally {
      activeRequests -= 1;
      updatePage(null);
    }
  }

  async function drainMutations(): Promise<void> {
    if (!alive || mutationRunning || loadPromise || requiresSync || !userId || !cart) return;
    const ready = [...pendingCounts.entries()].find(([productId]) => !timers.has(productId));
    if (!ready) return;
    mutationRunning = true;
    const [productId, target] = ready;
    const version = versions.get(productId) ?? 0;
    try {
      mutationPromise = flushProduct(productId, target, version);
      await mutationPromise;
    } finally {
      mutationRunning = false;
      mutationPromise = undefined;
      if ([...pendingCounts.keys()].some((id) => !timers.has(id))) void drainMutations();
    }
  }

  function saveProductCount(productId: number, newCount: number): Promise<boolean> {
    if (!alive || requiresSync || !userId || !cart || !Number.isInteger(productId) || productId <= 0) {
      return Promise.resolve(false);
    }

    if (!Number.isInteger(newCount) || newCount < 0) {
      return Promise.resolve(false);
    }
    const availableCount = getAvailableCount(productId);
    if (availableCount !== undefined && newCount > availableCount) {
      stockLimitAttempts.add(productId);
      const timer = stockWarningTimers.get(productId);
      if (timer) clearTimeout(timer);
      stockWarningTimers.set(productId, setTimeout(() => {
        stockWarningTimers.delete(productId);
        stockLimitAttempts.delete(productId);
        updatePage(productId);
      }, 4000));
      updatePage(productId);
      return Promise.resolve(false);
    }
    if (newCount > 99 || newCount === getProductQuantity(productId)) {
      return Promise.resolve(false);
    }
    if (newCount > getProductQuantity(productId) && isRequestedCountRejected(userId, productId, newCount)) return Promise.resolve(false);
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
    if (!alive || requiresSync || !cart || !Number.isInteger(count) || count < 1 || count > 99) return Promise.resolve(false);
    if (count === getProductQuantity(productId)) return Promise.resolve(true);
    return saveProductCount(productId, count);
  }

  function changeProductQuantity(productId: number, change: number): void {
    const currentCount = getProductQuantity(productId);
    if (currentCount > 0) {
      const availableCount = getAvailableCount(productId);
      const newCount = change < 0 && availableCount !== undefined && currentCount > availableCount
        ? availableCount : Math.max(0, currentCount + change);
      void saveProductCount(productId, newCount);
    }
  }

  function removeProduct(productId: number): void {
    saveProductCount(productId, 0);
  }

  function subscribe(listener: Listener, disconnect: () => void, isConnected: () => boolean): () => void {
    listeners.set(listener, { disconnect, isConnected });
    if (userId && !validityTimer) {
      validityTimer = setInterval(() => {
        for (const view of listeners.values()) {
          if (!view.isConnected()) view.disconnect();
        }
        if (listeners.size) void checkValidity();
      }, VALIDITY_INTERVAL_MS);
    }
    if (!started) {
      started = true;
      void loadCart();
      void checkValidity();
    } else if (!cart) {
      void loadCart();
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size && validityTimer) {
        clearInterval(validityTimer);
        validityTimer = undefined;
      }
    };
  }

  function dispose(): void {
    alive = false;
    for (const view of [...listeners.values()]) view.disconnect();
    listeners.clear();
    if (validityTimer) clearInterval(validityTimer);
    for (const timer of timers.values()) clearTimeout(timer);
    for (const timer of stockWarningTimers.values()) clearTimeout(timer);
    for (const waiters of mutationWaiters.values()) {
      for (const waiter of waiters) waiter.resolve(false);
    }
    timers.clear();
    stockWarningTimers.clear();
    mutationWaiters.clear();
    pendingCounts.clear();
    committedItems.clear();
    cart = null;
  }

  return {
    getValidityIndicator: hasUnavailableItems,
    subscribe,
    dispose,
    getProductQuantity,
    getCheckedAvailableCount: getAvailableCount,
    getItems,
    getDisplayItems,
    isIncreaseDisabled,
    isRequestedCountRejected: (productId, count) => {
      const available = getAvailableCount(productId);
      return (available !== undefined && count > available)
        || Boolean(userId && isRequestedCountRejected(userId, productId, count));
    },
    getDisplayCount,
    getDisplayTotal,
    isLoading,
    isUpdating: isBusy,
    canUseCart: () => Boolean(cart) && !requiresSync,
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
