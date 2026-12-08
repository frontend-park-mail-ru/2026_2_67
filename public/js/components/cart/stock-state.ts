import type { CartItem } from './cart-model.js';
import type { BasketValidityProduct } from './cart-api.js';

export const STOCK_MAX_AGE_MS = 30000;
const REJECTION_MAX_AGE_MS = 5000;
type StockHint = { count: number; checkedAt: number };
const productCounts = new Map<number, StockHint>();
const rejectedCounts = new Map<string, Map<number, StockHint>>();
const availableCounts = new Map<string, Map<number, StockHint>>();

function fresh(hint: StockHint | undefined, maxAge = STOCK_MAX_AGE_MS): StockHint | undefined {
  return hint && Date.now() - hint.checkedAt < maxAge ? hint : undefined;
}

export function rememberProductStock(productId: number, count: number | undefined): void {
  for (const [id, hint] of productCounts) {
    if (!fresh(hint)) productCounts.delete(id);
  }
  if (Number.isInteger(count) && Number(count) >= 0) {
    productCounts.set(productId, { count: Number(count), checkedAt: Date.now() });
  } else productCounts.delete(productId);
}

export function markRejectedCount(userId: string, productId: number, count: number): void {
  let hints = rejectedCounts.get(userId);
  if (!hints) { hints = new Map(); rejectedCounts.set(userId, hints); }
  for (const [id, hint] of hints) {
    if (!fresh(hint, REJECTION_MAX_AGE_MS)) hints.delete(id);
  }
  hints.set(productId, { count, checkedAt: Date.now() });
}

export function isStockRejection(status: number, method: string, currentCount: number, newCount: number, responseBody: string | null): boolean {
  // Valid positive client counts can exceed stock even when PATCH decreases the quantity.
  return status === 422 && responseBody === '' && Number.isInteger(currentCount) && Number.isInteger(newCount)
    && newCount > 0 && ((method === 'PATCH' && currentCount > 0) || (method === 'POST' && currentCount === 0));
}

export function confirmAvailableCount(userId: string, productId: number, count: number): void {
  const rejected = rejectedCounts.get(userId)?.get(productId);
  if (rejected && count >= rejected.count) rejectedCounts.get(userId)?.delete(productId);
  const available = availableCounts.get(userId)?.get(productId);
  if (available && count > available.count) availableCounts.get(userId)?.delete(productId);
  const product = productCounts.get(productId);
  if (product && count > product.count) productCounts.delete(productId);
}

export function clearStockState(): void {
  rejectedCounts.clear();
  availableCounts.clear();
  productCounts.clear();
}

export function setUnavailableProducts(userId: string, products: BasketValidityProduct[], checkedIds: number[], checkedAt: number): void {
  const previous = availableCounts.get(userId);
  availableCounts.set(userId, new Map(products.map((product) => [product.id, { count: product.newAvailableCount, checkedAt }])));
  const invalid = new Set(products.map((product) => product.id));
  for (const id of checkedIds) {
    // Validity confirms the basket count, never an exact stock count.
    if (!invalid.has(id) && previous?.has(id) && (productCounts.get(id)?.checkedAt ?? Infinity) <= checkedAt) productCounts.delete(id);
  }
}

export function getNewAvailableCount(userId: string | undefined, productId: number): number | undefined {
  const available = userId ? fresh(availableCounts.get(userId)?.get(productId)) : undefined;
  const product = fresh(productCounts.get(productId));
  if (!available && userId) availableCounts.get(userId)?.delete(productId);
  if (!product) productCounts.delete(productId);
  return available?.count ?? product?.count;
}

export function isQuantityRejected(userId: string, productId: number, quantity: number): boolean {
  return isRequestedCountRejected(userId, productId, quantity + 1);
}

/** A rejected request is a short-lived bound, not an exact stock count. */
export function isRequestedCountRejected(userId: string, productId: number, count: number): boolean {
  const rejected = fresh(rejectedCounts.get(userId)?.get(productId), REJECTION_MAX_AGE_MS);
  if (!rejected) rejectedCounts.get(userId)?.delete(productId);
  return rejected !== undefined && count >= rejected.count;
}

export function decorateStockItems(userId: string, items: CartItem[]): (CartItem & { stockWarning: string })[] {
  return items.map((item) => {
    const availableCount = getNewAvailableCount(userId, item.id);
    const limited = availableCount !== undefined && item.quantity > availableCount;
    return { ...item,
      stockWarning: limited
        ? availableCount === 0 ? 'Товара в наличии больше нет' : `Текущее допустимое количество: ${availableCount}`
        : isQuantityRejected(userId, item.id, item.quantity) ? 'Текущее допустимое количество недоступно' : '',
    };
  });
}

export function reconcileStockState(userId: string, items: CartItem[]): void {
  for (const item of items) {
    const rejected = rejectedCounts.get(userId)?.get(item.id);
    if (rejected && item.quantity >= rejected.count) rejectedCounts.get(userId)?.delete(item.id);
  }
}
