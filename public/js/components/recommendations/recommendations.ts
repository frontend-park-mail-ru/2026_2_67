import { rememberProducts } from '../../data/product-session.js';
import { productCartControlsTemplate } from '../../templates/templates.js';
import { updateCartMarkup } from '../cart/cart-dom.js';
import type { CartController } from '../cart/cart.js';
import { createProductCard, initProductCard } from '../product-card/product-card.js';
import { mapApiProduct, type ApiProduct } from '../../data/map-api-product.js';
import { authorizedFetch, getCurrentUser } from '../../shared/auth.js';
import { initCart } from '../cart/cart.js';
import { productPageTemplate } from '../../templates/templates.js';

interface Feed {
  products: ApiProduct[];
  nextCursor: string;
}

async function fetchFeed(path: string, limit: number, cursor = ''): Promise<Feed> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  const response = await authorizedFetch(`${path}?${params}`);
  if (!response.ok) throw new Error('Рекомендации сейчас недоступны');
  return response.json() as Promise<Feed>;
}

const recommendationProducts = new WeakMap<HTMLElement, ApiProduct>();

export function updateRecommendationCart(page: Element, cart: CartController, changedId: number | null = null): void {
  for (const card of page.querySelectorAll<HTMLElement>('[data-recommendation-card]')) {
    const product = recommendationProducts.get(card);
    if (!product || (changedId !== null && product.id !== changedId)) continue;
    const controls = card.querySelector('[data-cart-controls]');
    if (!controls) continue;
    if (getCurrentUser() && !cart.canUseCart()) { controls.replaceChildren(); continue; }
    const available = cart.getCheckedAvailableCount(product.id) ?? product.availableCount;
    updateCartMarkup(controls, productCartControlsTemplate({
      title: product.name,
      quantity: cart.getProductQuantity(product.id),
      outOfStock: available === 0,
      stockLimited: cart.isIncreaseDisabled(product.id),
      stockWarning: cart.getDisplayItems().find((item) => item.id === product.id)?.stockWarning,
      availableCountLabel: available === undefined ? '' : `В наличии: ${available} шт.`,
    }));
  }
}

function appendCards(grid: HTMLElement, products: ApiProduct[], cart: CartController): void {
  rememberProducts(products);
  for (const product of products) {
    const mapped = mapApiProduct(product);
    const template = document.createElement('template');
    template.innerHTML = createProductCard(mapped, true).trim();
    const card = template.content.firstElementChild;
    if (card instanceof HTMLElement) {
      initProductCard(card, mapped);
      recommendationProducts.set(card, product);
      card.dataset.recommendationCard = "";
      grid.append(card);
    }
  }
  updateRecommendationCart(grid, cart);
}

export async function renderRecommendations(container: HTMLElement, path: string, title: string, cart: CartController): Promise<void> {
  const primary = path === '/products/recommendations';
  const section = document.createElement('section');
  section.className = 'recommendations';
  section.hidden = !primary;
  section.innerHTML = `
    <div class="recommendations__header">
      <div class="recommendations__heading">
        <h2></h2>
        ${primary ? '<a class="recommendations__all" href="/recommendations" data-page="recommendations">Все рекомендации →</a>' : ''}
      </div>
      <div class="recommendations__actions">
        <button class="carousel-arrow" type="button" aria-label="Предыдущие товары" data-rec-prev hidden>‹</button>
        <button class="carousel-arrow" type="button" aria-label="Следующие товары" data-rec-next hidden>›</button>
      </div>
    </div>
    <div class="recommendations__grid"></div>
    <p role="status"></p><button class="recommendations__more" type="button" hidden>Повторить</button>`;
  section.querySelector('h2')!.textContent = title;
  const grid = section.querySelector<HTMLElement>('.recommendations__grid')!;
  const prev = section.querySelector<HTMLButtonElement>('[data-rec-prev]')!;
  const next = section.querySelector<HTMLButtonElement>('[data-rec-next]')!;
  const status = section.querySelector<HTMLElement>('[role="status"]')!;
  const retry = section.querySelector<HTMLButtonElement>('.recommendations__more')!;
  container.append(section);

  const seenProducts = new Set<number>();
  const usedCursors = new Set<string>();
  let cursor = '';
  let loading = false;
  let finished = false;
  let loadFailed = false;
  let advanceAfterLoad = false;

  function remainingScroll() {
    return grid.scrollWidth - grid.clientWidth - grid.scrollLeft;
  }

  function scrollPage(direction: number) {
    grid.scrollBy({ left: direction * grid.clientWidth, behavior: 'smooth' });
  }

  function syncControls() {
    prev.disabled = grid.scrollLeft <= 1;
    next.disabled = remainingScroll() <= 1 && (finished || advanceAfterLoad);
    // Load before the end so desktop clicks and touch swipes can continue.
    if (cursor && !loadFailed && grid.clientWidth > 0 && remainingScroll() <= grid.clientWidth / 3) {
      void load();
    }
  }

  grid.addEventListener('scroll', syncControls, { passive: true });
  prev.onclick = () => {
    advanceAfterLoad = false;
    scrollPage(-1);
  };
  next.onclick = () => {
    if (remainingScroll() <= 1 && cursor && !finished) {
      advanceAfterLoad = true;
      next.disabled = true;
      void load();
    } else {
      scrollPage(1);
    }
  };

  async function load() {
    if (loading || finished || !section.isConnected) return;
    loading = true;
    loadFailed = false;
    retry.hidden = true;
    if (primary && !grid.childElementCount) status.textContent = 'Загружаем рекомендации…';
    try {
      const feed = await fetchFeed(path, 8, cursor);
      if (!section.isConnected) return;

      const newProducts = feed.products.filter((product) => {
        if (seenProducts.has(product.id)) return false;
        seenProducts.add(product.id);
        return true;
      });
      appendCards(grid, newProducts, cart);

      usedCursors.add(cursor);
      cursor = feed.nextCursor || '';
      finished = !cursor || usedCursors.has(cursor);
      if (finished) cursor = '';
      const hasCards = grid.childElementCount > 0;
      section.hidden = !hasCards && finished;
      prev.hidden = next.hidden = !hasCards;
      status.textContent = '';

      if (advanceAfterLoad && (newProducts.length || finished)) {
        advanceAfterLoad = false;
        if (newProducts.length) scrollPage(1);
      }
    } catch {
      loadFailed = true;
      advanceAfterLoad = false;
      if (section.isConnected && (primary || grid.childElementCount > 0)) {
        status.textContent = grid.childElementCount
          ? 'Не удалось загрузить ещё рекомендации'
          : 'Рекомендации сейчас недоступны';
        retry.hidden = false;
      }
    } finally {
      loading = false;
      if (section.isConnected) syncControls();
    }
  }

  if (typeof ResizeObserver !== 'undefined') {
    const resize = new ResizeObserver(syncControls);
    resize.observe(grid);
    const removal = new MutationObserver(() => {
      if (!grid.isConnected) {
        resize.disconnect();
        removal.disconnect();
      }
    });
    removal.observe(document.querySelector('#app') ?? document.body, { childList: true, subtree: true });
  }
  retry.onclick = () => void load();
  await load();
}

export function renderRecommendationsPage(app: HTMLElement): void {
  const user = getCurrentUser();
  app.innerHTML = productPageTemplate({ user });
  const page = app.querySelector<HTMLElement>('.product-page')!;
  const main = page.querySelector<HTMLElement>('main')!;
  main.className = 'catalog-page__content-inner recommendations__page';
  main.innerHTML = `
    <a class="product-page__back" href="/" data-page="catalog">← На главную</a>
    <h1>Рекомендуем вам</h1>
    <div class="recommendations__feed catalog-page__grid"></div>
    <p role="status"></p>
    <button class="recommendations__more" type="button">Показать ещё</button>`;
  let onCartChange = (_id: number | null): void => {};
  const cart = initCart(page, user?.userId, (id) => onCartChange(id));
  onCartChange = (id) => updateRecommendationCart(page, cart, id);
  const grid = main.querySelector<HTMLElement>('.recommendations__feed')!;
  const status = main.querySelector<HTMLElement>('[role="status"]')!;
  const more = main.querySelector<HTMLButtonElement>('button')!;
  const seen = new Set<number>();
  let cursor = '';
  let loading = false;
  let finished = false;
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    if (!page.isConnected) observer?.disconnect();
    else if (cursor && entries.some((entry) => entry.isIntersecting)) void load();
  });

  async function load() {
    if (loading || finished || !page.isConnected) return;
    loading = true;
    more.disabled = true;
    status.textContent = 'Загрузка рекомендаций…';
    grid.setAttribute('aria-busy', 'true');
    if (!seen.size) {
      const placeholder = createProductCard(mapApiProduct({ id: 0, name: 'Загрузка', sellerName: 'Загрузка',
        pictureUrls: [], priceResult: 0, rating: 0, reviewsCount: 0 }), true);
      grid.innerHTML = placeholder.repeat(20);
      for (const card of grid.querySelectorAll<HTMLElement>('.product-card')) {
        card.classList.add('recommendations__skeleton');
        card.removeAttribute('data-product-card');
        card.setAttribute('data-rec-skeleton', '');
        card.setAttribute('aria-hidden', 'true');
        card.inert = true;
      }
    }
    try {
      const feed = await fetchFeed('/products/recommendations', 20, cursor);
      if (!page.isConnected) return;
      grid.querySelectorAll('[data-rec-skeleton]').forEach((card) => card.remove());
      appendCards(grid, feed.products.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      }), cart);
      finished = !feed.nextCursor || feed.nextCursor === cursor;
      cursor = feed.nextCursor;
      more.hidden = finished;
      if (finished) observer?.disconnect();
      status.textContent = seen.size ? '' : 'Рекомендаций пока нет';
    } catch {
      status.textContent = 'Рекомендации сейчас недоступны';
      more.textContent = 'Повторить';
      observer?.disconnect();
    } finally {
      grid.querySelectorAll('[data-rec-skeleton]').forEach((card) => card.remove());
      grid.setAttribute('aria-busy', 'false');
      loading = false;
      more.disabled = false;
    }
  }

  more.onclick = () => { more.textContent = 'Показать ещё'; void load(); };
  observer?.observe(more);
  void load();
}
