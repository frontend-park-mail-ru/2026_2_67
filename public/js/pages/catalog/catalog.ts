import { renderRecommendations, updateRecommendationCart } from '../../components/recommendations/recommendations.js';
import {
  createProductCard,
  initProductCard,
} from '../../components/product-card/product-card.js';
import { catalogTemplate } from '../../templates/templates.js';
import { mapApiProduct } from '../../data/map-api-product.js';
import { rememberProducts } from '../../data/product-session.js';
import type { ApiProduct, ProductCard } from '../../data/map-api-product.js';
import { initCart } from '../../components/cart/cart.js';
import { updateCartMarkup } from '../../components/cart/cart-dom.js';
import { initCatalogFilters } from '../../components/catalog-filters/catalog-filters.js';
import { renderCategories } from '../../components/categories/categories.js';
import {
  authorizedFetch,
  getCurrentUser,
  loadCurrentUser,
} from '../../shared/auth.js';

interface SavedCatalog {
  entryId: number;
  url: string;
  products: ProductCard[];
  nextCursor: string;
  seenCursors: string[];
  maxPrice: number | null;
  minPrice: number | null;
  productId: string;
  cardTop: number;
}

let savedCatalog: SavedCatalog | undefined;

const defaultCatalogHeading = 'Каталог товаров';

function getCatalogHeading(filters: URLSearchParams): string {
  const categories = filters.getAll('category').filter(Boolean);
  const sellers = filters.getAll('seller').filter(Boolean);
  return categories.length === 1 && sellers.length <= 1 ? categories[0] : defaultCatalogHeading;
}

function setCatalogTitle(heading: string, query: string): void {
  const search = query ? `Поиск: ${query}` : '';
  const title = search && heading !== defaultCatalogHeading ? `${heading} — ${search}` : search || heading;
  document.title = `VibeMarket — ${title}`;
}

type ProductsCallback = (products: ProductCard[], cursor: string, minPrice: number | null, maxPrice: number | null) => void;

function requireHTMLElement(parent: Element, selector: string): HTMLElement {
  const element = parent.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`Не найден элемент каталога: ${selector}`);
  return element;
}

function requireButton(parent: Element, selector: string): HTMLButtonElement {
  const element = parent.querySelector(selector);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Не найдена кнопка каталога: ${selector}`);
  return element;
}

function requireInput(parent: Element, selector: string): HTMLInputElement {
  const element = parent.querySelector(selector);
  if (!(element instanceof HTMLInputElement)) throw new Error(`Не найдено поле каталога: ${selector}`);
  return element;
}

function renderProducts(grid: HTMLElement, products: ProductCard[], getCartQuantity: (productId: number) => number, isIncreaseDisabled: (productId: number) => boolean, getStockWarning: (productId: number) => string, canUseCart: boolean, append = false): void {
  const showAddToCartButton = !getCurrentUser() || canUseCart;
  const start = append ? grid.children.length : 0;
  const markup = products.map((product) =>
    createProductCard(product, showAddToCartButton && Number.isInteger(product.id), getCartQuantity(product.id), isIncreaseDisabled(product.id), getStockWarning(product.id))).join('');
  if (append) grid.insertAdjacentHTML('beforeend', markup);
  else grid.innerHTML = markup;
  Array.from(grid.querySelectorAll('[data-product-card]')).slice(start).forEach((card, index) => {
    if (card instanceof HTMLElement) initProductCard(card, products[index]);
  });
}

async function loadProducts(page: HTMLElement, category: string | null, seller: string | null, query: string, sortBy: string, filters: URLSearchParams, cursor: string, signal: AbortSignal, onProducts: ProductsCallback): Promise<boolean> {
  try {
    // При следующей загрузке сохраняем категорию и добавляем курсор из прошлого ответа.
    const params = new window.URLSearchParams(filters);


    if (query) params.set('query', query);
    if (filters.size || query || seller || sortBy !== 'new') params.set('sortBy', sortBy);
    if (cursor) params.set('cursor', cursor);
    const path = params.size ? `/products?${params}` : '/products';
    const response = await authorizedFetch(path, { signal });
    if (!response.ok) {
      throw new Error(`Products request failed: ${response.status}`);
    }

    const result: unknown = await response.json();
    if (typeof result !== 'object' || result === null || !('products' in result) || !Array.isArray(result.products)) {
      throw new Error('Products response must contain an array of products.');
    }

    if (signal.aborted || !page.isConnected) {
      return false;
    }

    // The existing API check covers the array only, not the item fields or cursor.
    const apiProducts: unknown[] = result.products;
    rememberProducts(apiProducts as ApiProduct[]);
    const next = 'nextCursor' in result ? result.nextCursor : '';
    if (typeof next !== 'string') throw new Error('Products response has an invalid cursor.');
    const maxPrice = 'priceResultMax' in result && typeof result.priceResultMax === 'number'
      && Number.isFinite(result.priceResultMax) && result.priceResultMax >= 0 ? result.priceResultMax : null;
    const minPrice = 'priceResultMin' in result && typeof result.priceResultMin === 'number'
      && Number.isFinite(result.priceResultMin) && result.priceResultMin >= 0 ? result.priceResultMin : null;
    onProducts(apiProducts.map((product) => mapApiProduct(product as ApiProduct)), next, minPrice, maxPrice);
    return true;
  } catch {
    return false;
  }
}

/**
 * Renders the catalog and connects each product card.
 * @param {HTMLElement} app Main application container.
 */
export function renderCatalogPage(app: HTMLElement, sortBy = 'new', restoreHistory = false): boolean {
  const searchParams = new window.URLSearchParams(window.location.search);
  const savedSort = searchParams.get('sortBy');
  if (savedSort && ['new', 'buy-count', 'asc-price', 'desc-price', 'desc-rating', 'asc-rating'].includes(savedSort)) sortBy = savedSort;
  const selectedCategories = searchParams.getAll('category').filter(Boolean);
  let category = selectedCategories.length === 1 ? selectedCategories[0] : null;
  let seller = searchParams.get('seller')?.trim() || null;
  const query = searchParams.get('query')?.trim() ?? '';
  const advancedCatalog = Boolean(selectedCategories.length || query || seller);
  const heading = getCatalogHeading(searchParams);
  setCatalogTitle(heading, query);
  const showWinterBanner = !advancedCatalog;
  app.innerHTML = catalogTemplate({ productsHtml: '', user: getCurrentUser(), isCatalog: true, advancedCatalog, heading, showWinterBanner });
  void renderCategories(app);
  const page = requireHTMLElement(app, '.catalog-page');
  const recommendations = page.querySelector<HTMLElement>('[data-recommendations]');
  const sort = page.querySelector<HTMLDetailsElement>('.catalog-page__sort');
  if (sort) {
    const toggle = requireHTMLElement(sort, '.catalog-page__sort-toggle');
    const options = sort.querySelectorAll<HTMLButtonElement>('button');
    options.forEach((option) => {
      const selected = option.dataset.sortBy === sortBy;
      option.setAttribute('aria-pressed', String(selected));
      if (selected) {
        toggle.textContent = option.textContent;
        toggle.setAttribute('aria-label', `Сортировка: ${option.textContent}`);
      }
      option.addEventListener('click', () => {
        options.forEach((item) => item.setAttribute('aria-pressed', String(item === option)));
        toggle.textContent = option.textContent;
        toggle.setAttribute('aria-label', `Сортировка: ${option.textContent}`);
        sort.open = false;
        toggle.focus();
        const selectedSort = option.dataset.sortBy;
        if (!selectedSort || selectedSort === sortBy) return;
        sortBy = selectedSort;
        updateUrl();
        void requestProducts();
      });
    });
    sort.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        sort.open = false;
        toggle.focus();
      }
    });
    sort.addEventListener('focusout', (event) => {
      if (!(event.relatedTarget instanceof Node) || !sort.contains(event.relatedTarget)) {
        sort.open = false;
      }
    });
    page.addEventListener('click', (event) => {
      if (event.target instanceof Node && !sort.contains(event.target)) sort.open = false;
    });
  }
  const grid = requireHTMLElement(page, '.catalog-page__grid');
  const refreshError = requireHTMLElement(page, '[data-catalog-refresh-error]');
  const countLabel = document.createElement('p');
  countLabel.dataset.productCount = '';
  countLabel.setAttribute('role', 'status');
  refreshError.before(countLabel);
  const controls = page.querySelector<HTMLElement>('.catalog-page__mobile-row');

  function alignSortWithCards(): void {
    if (!controls) return;
    const firstCard = grid.querySelector<HTMLElement>('[data-product-card]');
    const inset = firstCard ? firstCard.getBoundingClientRect().left - grid.getBoundingClientRect().left : 0;
    controls.style.setProperty('--catalog-card-inset', Math.max(0, inset) + 'px');
  }
  const loadMoreWrap = requireHTMLElement(page, '.catalog-page__load-more-wrap');
  const loadMoreButton = requireButton(loadMoreWrap, 'button');
  const searchForm = requireHTMLElement(page, '[data-catalog-search]');
  const searchInput = requireInput(searchForm, 'input[name="query"]');
  searchInput.value = query;
  const filterPanel = page.querySelector<HTMLElement>('.catalog-page__filters');
  const filterForm = page.querySelector<HTMLFormElement>('[data-catalog-filters]');
  const filterBackdrop = page.querySelector<HTMLElement>('[data-filter-backdrop]');
  const mobileFilterButton = page.querySelector<HTMLButtonElement>('[data-mobile-filters]');
  const activeFilters = page.querySelector<HTMLElement>('[data-active-filters]');
  function closeMobileFilters(flushPending = true): void {
    if (!filterPanel?.classList.contains('catalog-page__filters--open')) return;
    if (flushPending) filterForm?.dispatchEvent(new window.Event('catalog:flush'));
    filterPanel.classList.remove('catalog-page__filters--open');
    if (filterBackdrop) filterBackdrop.hidden = true;
    mobileFilterButton?.setAttribute('aria-expanded', 'false');
    mobileFilterButton?.focus({ preventScroll: true });
  }
  mobileFilterButton?.addEventListener('click', () => {
    if (filterPanel?.classList.contains('catalog-page__filters--open')) { closeMobileFilters(); return; }
    filterPanel?.classList.add('catalog-page__filters--open');
    if (filterBackdrop) filterBackdrop.hidden = false;
    mobileFilterButton.setAttribute('aria-expanded', 'true');
    filterPanel?.querySelector<HTMLElement>('[data-close-filters]')?.focus();
  });
  filterPanel?.querySelector('[data-close-filters]')?.addEventListener('click', () => closeMobileFilters());
  filterBackdrop?.addEventListener('click', () => closeMobileFilters());
  filterPanel?.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeMobileFilters(); });
  let appliedFilters = new URLSearchParams();
  for (const key of advancedCatalog ? ['priceMin', 'priceMax'] : []) {
    const value = searchParams.get(key);
    if (value && /^\d+(?:\.\d{1,2})?$/.test(value)
      && Number.isSafeInteger(Math.round(Number(value) * 100))) appliedFilters.set(key, value);
  }
  if (appliedFilters.has('priceMin') && appliedFilters.has('priceMax')
    && Number(appliedFilters.get('priceMin')) > Number(appliedFilters.get('priceMax'))) {
    appliedFilters.delete('priceMin');
    appliedFilters.delete('priceMax');
  }
  for (const key of advancedCatalog ? ['ratingMin', 'ratingMax'] : []) {
    const value = searchParams.get(key);
    const number = Number(value);
    if (value && /^\d+(\.\d)?$/.test(value) && number >= 0 && number <= 5) appliedFilters.set(key, value);
  }
  if (Number(appliedFilters.get('ratingMin') ?? 0) > Number(appliedFilters.get('ratingMax') ?? 5)) {
    appliedFilters.delete('ratingMin');
    appliedFilters.delete('ratingMax');
  }
  if (advancedCatalog) searchParams.getAll('seller').filter(Boolean).forEach((value) => appliedFilters.append('seller', value));
  selectedCategories.forEach((value) => appliedFilters.append('category', value));
  const initialFilters = appliedFilters.toString();
  let maxPriceForFilters: number | null = null;
  let minPriceForFilters: number | null = null;
  let loadedUrl = '';
  function updateUrl(): void {
    const url = new URL(window.location.href);
    for (const key of ['priceMin', 'priceMax', 'ratingMin', 'ratingMax', 'seller', 'category', 'sortBy']) url.searchParams.delete(key);
    appliedFilters.forEach((value, key) => url.searchParams.append(key, value));
    if (advancedCatalog && sortBy !== 'new') url.searchParams.set('sortBy', sortBy);
    if (url.href !== window.location.href) window.history.pushState({}, '', url);
  }
  function updateActiveFilters(): void {
    if (!activeFilters) return;
    activeFilters.replaceChildren();
    let count = 0;
    appliedFilters.forEach((value, key) => {
      count += 1;
      const chip = document.createElement('button');
      chip.type = 'button';
      const chipLabel = document.createElement('span');
      chipLabel.className = 'catalog-page__active-filter-label';
      chipLabel.textContent = `${key === 'category' ? 'Категория' : key === 'seller' ? 'Продавец' : key.startsWith('price') ? 'Цена' : 'Рейтинг'}: ${value}`;
      const chipRemove = document.createElement('span');
      chipRemove.setAttribute('aria-hidden', 'true');
      chipRemove.textContent = '×';
      chip.append(chipLabel, chipRemove);
      chip.setAttribute('aria-label', `Удалить фильтр ${value}`);
      chip.addEventListener('click', () => {
        if (!filterForm) return;
        const input = [...filterForm.querySelectorAll<HTMLInputElement>('input')].find((item) => item.name === key && (item.type !== 'checkbox' || item.value === value));
        if (!input) return;
        if (input.type === 'checkbox') input.checked = false;
        else input.value = '';
        filterForm.dispatchEvent(new window.Event('catalog:flush'));
      });
      activeFilters.append(chip);
    });
    const counter = page.querySelector<HTMLElement>('[data-filter-count]');
    if (counter) counter.textContent = count ? `(${count})` : '';
  }
  let priceRangeController: AbortController | undefined;
  let priceRangeKey = '';
  const setPriceRange = advancedCatalog ? initCatalogFilters(page, query, appliedFilters, (filters) => {
    appliedFilters = filters;
    updateActiveFilters();
    updateUrl();
    const categories = filters.getAll('category');
    category = categories.length === 1 ? categories[0] : null;
    seller = filters.get('seller');
    const heading = getCatalogHeading(filters);
    requireHTMLElement(page, '.catalog-page__heading h1').textContent = heading;
    setCatalogTitle(heading, query);
    void updatePriceRange(filters);
    void requestProducts();
  }) : null;
  filterForm?.addEventListener('submit', () => {
    if (!filterForm.querySelector(':is([data-price-error], [data-rating-error]):not([hidden])')) closeMobileFilters(false);
  });
  updateActiveFilters();
  async function updatePriceRange(filters: URLSearchParams): Promise<void> {
    // Запрашиваем всю выборку без цены: границы не должны сужаться самим ценовым фильтром.
    const params = new URLSearchParams({ limit: '1' });
    for (const key of ['category', 'seller', 'ratingMin', 'ratingMax']) {
      filters.getAll(key).forEach((value) => params.append(key, value));
    }
    if (query) params.set('query', query);
    if (priceRangeKey === params.toString()) return;
    priceRangeKey = params.toString();
    priceRangeController?.abort();
    setPriceRange?.(null, null);
    minPriceForFilters = null;
    maxPriceForFilters = null;
    priceRangeController = new AbortController();
    const { signal } = priceRangeController;
    try {
      const response = await authorizedFetch(`/products?${params}`, { signal });
      if (!response.ok) throw new Error('Price range request failed');
      const data: unknown = await response.json();
      if (!signal.aborted && page.isConnected && typeof data === 'object' && data !== null && 'priceResultMin' in data
        && typeof data.priceResultMin === 'number' && 'priceResultMax' in data
        && typeof data.priceResultMax === 'number' && Number.isFinite(data.priceResultMin)
        && Number.isFinite(data.priceResultMax) && data.priceResultMin >= 0
        && data.priceResultMax >= data.priceResultMin && 'products' in data
        && Array.isArray(data.products) && data.products.length > 0) {
        setPriceRange?.(data.priceResultMin, data.priceResultMax);
        minPriceForFilters = data.priceResultMin;
        maxPriceForFilters = data.priceResultMax;
      }
    } catch {
      if (!signal.aborted) priceRangeKey = '';
    }
  }
  if (advancedCatalog && initialFilters) void updatePriceRange(appliedFilters);
  let products: ProductCard[] | null = null;
  let nextCursor: string = '';
  let requestController: AbortController | undefined;
  let isLoading = false;
  let failed = false;
  let searchHasProducts: boolean | undefined;
  let popularController: AbortController | undefined;
  const popularProducts: ProductCard[] = [];
  let popularLoaded = false;
  let popularLoading = false;
  let popularCursor = '';
  let popularFailed = false;
  let popularLastScroll = 0;
  const popularSeenIds = new Set<number>();
  const popularSeenCursors = new Set<string>();
  const popular = document.createElement('section');
  popular.className = 'catalog-page__popular';
  popular.hidden = true;
  popular.innerHTML = '<h2>Популярные товары</h2><div class="catalog-page__grid"></div><p class="catalog-page__popular-status" role="status" hidden></p><button class="catalog-page__popular-more" type="button" data-popular-more hidden>Показать ещё</button><div class="catalog-page__popular-sentinel" aria-hidden="true"></div>';
  grid.after(popular);
  const popularGrid = requireHTMLElement(popular, '.catalog-page__grid');
  const popularStatus = requireHTMLElement(popular, '.catalog-page__popular-status');
  const popularMore = requireButton(popular, '[data-popular-more]');
  const popularSentinel = requireHTMLElement(popular, '.catalog-page__popular-sentinel');
  const popularObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    if (!page.isConnected) { popularObserver?.disconnect(); return; }
    if (entries.some((entry) => entry.isIntersecting)) {
      popularObserver?.unobserve(popularSentinel);
      if (popularCursor && !popularFailed && window.scrollY > popularLastScroll + 60) void loadPopular(true);
    }
  });
  const watchPopularScroll = (): void => {
    if (popularCursor && !popularLoading && !popularFailed && window.scrollY > popularLastScroll + 60) popularObserver?.observe(popularSentinel);
  };
  window.addEventListener('scroll', watchPopularScroll, { passive: true });
  popularMore.addEventListener('click', () => { if (!popularLoading) void loadPopular(popularLoaded); });
  const seenCursors = new Set<string>();
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    if (!page.isConnected) { observer?.disconnect(); return; }
    if (entries.some((entry) => entry.isIntersecting) && nextCursor && !isLoading && !failed) void requestProducts(true);
  }, { rootMargin: '300px' });
  const header = page.querySelector<HTMLElement>('.site-header');
  const headerObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    if (header) page.style.setProperty('--catalog-header-height', header.getBoundingClientRect().height + 'px');
    alignSortWithCards();
  });
  if (header) headerObserver?.observe(header);
  if (controls) headerObserver?.observe(grid);
  const removalObserver = new window.MutationObserver(() => {
    if (!page.isConnected) {
      observer?.disconnect();
      requestController?.abort();
      priceRangeController?.abort();
      popularController?.abort();
      popularObserver?.disconnect();
      window.removeEventListener('scroll', watchPopularScroll);
      headerObserver?.disconnect();
      removalObserver.disconnect();
    }
  });
  removalObserver.observe(app, { childList: true });

  const cart = initCart(
    page,
    getCurrentUser()?.userId,
    updateCartControls,
  );
  if (recommendations) void renderRecommendations(recommendations, '/products/recommendations', 'Рекомендуем вам', cart);

  function getStockWarning(productId: number): string {
    return cart.getDisplayItems().find((item) => item.id === productId)?.stockWarning ?? '';
  }

  function updateCartControls(changedProductId: number | null): void {
    updateRecommendationCart(page, cart, changedProductId);
    if (!products) return;

    const cards = grid.querySelectorAll('[data-product-card]');
    for (const [index, product] of products.entries()) {
      // При общей проверке обновляем все товары, при изменении количества — один.
      if (changedProductId !== null && product.id !== changedProductId) continue;

      const card = cards[index];
      if (card) updateProductControls(card, product);
    }
    popularProducts.forEach((product, index) => {
      if (changedProductId !== null && product.id !== changedProductId) return;
      const card = popularGrid.querySelectorAll('[data-product-card]')[index];
      if (card) updateProductControls(card, product);
    });
  }

  function updateProductControls(card: Element, product: ProductCard): void {
    const productId = product.id;
    const oldControls = card.querySelector('[data-cart-controls]');
    if (!Number.isInteger(productId) || (getCurrentUser() && !cart.canUseCart())) {
      oldControls?.remove();
      return;
    }

    const quantity = cart.getProductQuantity(productId);
    const template = document.createElement('template');
    template.innerHTML = createProductCard(
      { ...product, availableCount: cart.getCheckedAvailableCount(productId) ?? product.availableCount },
      true, quantity, cart.isIncreaseDisabled(productId), getStockWarning(productId),
    );
    const newControls = template.content.querySelector('[data-cart-controls]');
    if (!newControls) throw new Error('Не найдены элементы управления корзиной');
    if (!oldControls) {
      card.append(newControls);
      return;
    }
    const hadFocus = oldControls.contains(document.activeElement);
    updateCartMarkup(oldControls, newControls.innerHTML);
    oldControls.setAttribute('aria-busy', String(cart.isUpdating()));
    if (hadFocus && !oldControls.contains(document.activeElement)) {
      const focusTarget = oldControls.querySelector('.product-card__decrease:not(:disabled), .product-card__increase:not(:disabled), .product-card__add-to-cart:not(:disabled), .product-card__stock-warning');
      if (!(focusTarget instanceof HTMLElement)) throw new Error('Не найдена кнопка корзины');
      focusTarget.focus();
    }
  }

  function showProducts(): void {
    if (products === null) {
      return;
    }

    if (products.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'catalog-page__empty';
      empty.setAttribute('role', 'status');
      const title = document.createElement('h2');
      const message = document.createElement('p');
      if (query && searchHasProducts === false && !appliedFilters.size) {
        title.textContent = `По запросу „${query.length > 50 ? `${query.slice(0, 49)}…` : query}“ ничего не нашли`;
        message.textContent = 'Проверьте написание или попробуйте другой запрос';
      } else if (advancedCatalog) {
        title.textContent = 'Товары не найдены';
        message.textContent = 'Измените параметры или сбросьте фильтры';
      } else {
        title.textContent = 'Товары пока не добавлены';
      }
      empty.append(title);
      if (message.textContent) empty.append(message);
      grid.replaceChildren(empty);
      alignSortWithCards();
      if (query && searchHasProducts === false && !appliedFilters.size) {
        const home = document.createElement('a');
        home.href = '/';
        home.textContent = 'На главную';
        home.className = 'catalog-page__empty-action';
        empty.append(home);
      } else if (appliedFilters.size) {
        const reset = document.createElement('button');
        reset.type = 'button';
        reset.className = 'catalog-page__empty-action';
        reset.textContent = 'Сбросить фильтры';
        reset.addEventListener('click', () => page.querySelector<HTMLFormElement>('[data-catalog-filters]')?.reset());
        empty.append(reset);
      }
      return;
    }

    renderProducts(grid, products.map((product) => ({
      ...product, availableCount: cart.getCheckedAvailableCount(product.id) ?? product.availableCount,
    })), cart.getProductQuantity, cart.isIncreaseDisabled, getStockWarning, cart.canUseCart());
    alignSortWithCards();

  }

  async function updateEmptySearch(signal: AbortSignal): Promise<void> {
    if (!query || products === null) return;
    if (products.length) {
      searchHasProducts = true;
    } else if (!appliedFilters.size) {
      searchHasProducts = false;
    } else {
        try {
          const params = new URLSearchParams({ query, limit: '1' });
          const response = await authorizedFetch(`/products?${params}`, { signal });
          if (!response.ok) return;
          const data: unknown = await response.json();
          if (signal.aborted || !page.isConnected) return;
          if (typeof data !== 'object' || data === null || !('products' in data) || !Array.isArray(data.products)) return;
          searchHasProducts = data.products.length > 0;
        } catch { return; }
    }
    if (signal.aborted || !page.isConnected) return;
    const emptySearch = searchHasProducts === false && !appliedFilters.size;
    if (emptySearch && products.length === 0) void loadPopular();
    else { popularController?.abort(); popular.hidden = true; }
    const filters = page.querySelector<HTMLElement>('.catalog-page__filters');
    if (filters) filters.hidden = emptySearch;
    page.querySelector('.catalog-page__layout')?.classList.toggle('catalog-page__layout--category', !emptySearch && advancedCatalog);
    const sort = page.querySelector<HTMLElement>('.catalog-page__sort');
    if (sort) sort.hidden = emptySearch;
    if (!products.length) showProducts();
  }

  async function loadPopular(append = false): Promise<void> {
    // У подборки собственный курсор и набор id; её ответ не меняет основную выдачу.
    if (popularLoaded && !append) { popular.hidden = !popularProducts.length; return; }
    if (popularLoading || (append && (!popularCursor || popularSeenCursors.has(popularCursor)))) return;
    popularLoading = true;
    popularFailed = false;
    popularObserver?.unobserve(popularSentinel);
    popularController = new AbortController();
    const { signal } = popularController;
    const requestedCursor = append ? popularCursor : '';
    popularStatus.hidden = false;
    popularStatus.textContent = 'Загружаем популярные товары…';
    popularMore.hidden = true;
    try {
      const params = new URLSearchParams({ sortBy: 'buy-count', limit: '10' });
      if (requestedCursor) params.set('cursor', requestedCursor);
      const response = await authorizedFetch(`/products?${params}`, { signal });
      if (!response.ok) throw new Error('Popular products request failed');
      const data: unknown = await response.json();
      if (signal.aborted || !page.isConnected) return;
      if (typeof data !== 'object' || data === null || !('products' in data) || !Array.isArray(data.products)
        || !('nextCursor' in data) || typeof data.nextCursor !== 'string') throw new Error('Invalid popular products response');
      const next = data.nextCursor;
      if (next && (next === requestedCursor || popularSeenCursors.has(next))) throw new Error('Repeated popular products cursor');
      const fresh = data.products.map((item: ApiProduct) => mapApiProduct(item))
        .filter((item: ProductCard) => (item.availableCount === undefined || item.availableCount > 0)
          && !popularSeenIds.has(item.id));
      fresh.forEach((item: ProductCard) => popularSeenIds.add(item.id));
      popularProducts.push(...fresh);
      if (fresh.length) renderProducts(popularGrid, fresh, cart.getProductQuantity, cart.isIncreaseDisabled, getStockWarning, cart.canUseCart(), append);
      popularLoaded = true;
      popularCursor = next;
      if (requestedCursor) popularSeenCursors.add(requestedCursor);
      popular.hidden = !popularProducts.length;
      popularStatus.hidden = true;
      popularLastScroll = window.scrollY;
      popularMore.textContent = 'Показать ещё';
      popularMore.hidden = !popularCursor;
    } catch {
      if (!signal.aborted && page.isConnected) {
        popularFailed = true;
        popularStatus.textContent = 'Не удалось загрузить популярные товары';
        popularMore.textContent = 'Повторить';
        popularMore.hidden = false;
        popular.hidden = false;
      }
    } finally {
      popularLoading = false;
      if (popularController?.signal === signal) popularController = undefined;
    }
  }

  function sortLoadedProducts(): void {
    if (!products || (sortBy !== 'asc-price' && sortBy !== 'desc-price')) return;
    const direction = sortBy === 'asc-price' ? 1 : -1;
    products.sort((a, b) => direction * (a.salePrice - b.salePrice) || b.id - a.id);
  }

  function acceptProducts(loadedProducts: ProductCard[], cursor: string, minPrice: number | null, maxPrice: number | null): void {
    loadedUrl = window.location.href;
    // Ответ с ценовым фильтром не является границей всей подходящей выборки.
    if (!priceRangeKey && !appliedFilters.has('priceMin') && !appliedFilters.has('priceMax')
      && minPrice !== null && maxPrice !== null && maxPriceForFilters === null) {
      minPriceForFilters = minPrice;
      maxPriceForFilters = maxPrice;
      setPriceRange?.(minPrice, maxPrice);
    }
    products = loadedProducts;
    sortLoadedProducts();
    nextCursor = cursor;
    loadMoreWrap.hidden = !nextCursor;
    showProducts();
  }

  function appendProducts(loadedProducts: ProductCard[], cursor: string): void {
    if (products === null) throw new TypeError('Товары ещё не загружены');
    const ids = new Set(products.map((product) => product.id));
    const unique = loadedProducts.filter((product) => !ids.has(product.id) && !!ids.add(product.id));
    products.push(...unique);
    sortLoadedProducts();
    nextCursor = cursor;
    loadMoreWrap.hidden = !nextCursor;
    if (unique.length) showProducts();
  }

  async function requestProducts(append = false): Promise<void> {
    if (append && (isLoading || !nextCursor || seenCursors.has(nextCursor))) return;
    observer?.unobserve(loadMoreWrap);
    isLoading = true;
    failed = false;
    requestController?.abort();
    requestController = new AbortController();
    const { signal } = requestController;
    const requestedCursor = nextCursor;
    const hadProducts = products !== null;
    if (!append) {
      seenCursors.clear();
      nextCursor = '';
      loadMoreWrap.hidden = true;
      if (!hadProducts) grid.innerHTML = '<p class="catalog-page__message" role="status">Загрузка товаров…</p>';
    }
    if (!append && hadProducts && countLabel) countLabel.textContent = 'Обновление товаров…';
    refreshError.hidden = true;
    grid.setAttribute('aria-busy', 'true');
    loadMoreButton.disabled = true;
    loadMoreButton.textContent = 'Загрузка…';
    const loaded = await loadProducts(page, category, seller, query, sortBy, appliedFilters, nextCursor, signal,
      append ? appendProducts : acceptProducts);
    if (signal.aborted || !page.isConnected) { if (!page.isConnected) observer?.disconnect(); return; }
    if (loaded && !append) {
      await updateEmptySearch(signal);
      if (signal.aborted || !page.isConnected) return;
    }
    if (!loaded && !append) {
      if (hadProducts) {
        refreshError.hidden = false;
      } else {
        grid.innerHTML = '<p class="catalog-page__message" role="alert">Не удалось загрузить товары <button type="button" data-retry-products>Повторить</button></p>';
      }
    }
    if (loaded && append) seenCursors.add(requestedCursor);
    if (loaded && nextCursor && seenCursors.has(nextCursor)) {
      nextCursor = '';
      loadMoreWrap.hidden = true;
    }
    failed = !loaded;
    countLabel.textContent = '';
    isLoading = false;
    grid.setAttribute('aria-busy', 'false');
    loadMoreButton.disabled = false;
    loadMoreButton.textContent = loaded ? 'Показать ещё' : 'Не удалось загрузить. Повторить';
    if (loaded && nextCursor && !seenCursors.has(nextCursor)) observer?.observe(loadMoreWrap);
  }

  function restoreCatalog(saved: SavedCatalog): void {
    acceptProducts([...saved.products], saved.nextCursor, saved.minPrice, saved.maxPrice);
    for (const cursor of saved.seenCursors) {
      seenCursors.add(cursor);
    }

    window.requestAnimationFrame(() => {
      if (!page.isConnected) return;

      const card = grid.querySelector(`[data-product-id="${saved.productId}"]`);
      if (card) {
        const currentTop = card.getBoundingClientRect().top;
        const distance = currentTop - saved.cardTop;
        window.scrollBy(0, distance);
      }

      if (nextCursor) observer?.observe(loadMoreWrap);
    });
  }

  const entryId = window.history.state?.catalogEntry;
  const saved = restoreHistory && savedCatalog && savedCatalog.entryId === entryId && savedCatalog.url === window.location.href
    ? savedCatalog
    : undefined;
  if (saved) restoreCatalog(saved);
  else void requestProducts();

  loadMoreButton.addEventListener('click', () => {
    if (!loadMoreButton.disabled && nextCursor) void requestProducts(true);
  });

  grid.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('[data-retry-products]')) {
      void requestProducts();
      return;
    }

    const link = event.target.closest<HTMLAnchorElement>('a[data-product-link]');
    if (!link || event.defaultPrevented || event.button !== 0) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (link.target === '_blank' || link.origin !== window.location.origin) return;

    const card = link.closest<HTMLElement>('[data-product-id]');
    if (!card?.dataset.productId) return;
    if (!products || loadedUrl !== window.location.href) return;

    const entryId = (savedCatalog?.entryId ?? 0) + 1;
    savedCatalog = {
      entryId,
      url: loadedUrl,
      products: [...products],
      nextCursor,
      seenCursors: [...seenCursors],
      maxPrice: maxPriceForFilters,
      minPrice: minPriceForFilters,
      productId: card.dataset.productId,
      cardTop: card.getBoundingClientRect().top,
    };

    const historyState = { ...window.history.state, catalogEntry: entryId };
    window.history.replaceState(historyState, '');

  });

  const currentUser = getCurrentUser();
  if (currentUser && !currentUser.name) {
    loadCurrentUser().then((user) => {
      if (user?.name && page.isConnected) {
        renderCatalogPage(app, sortBy, restoreHistory);
      }
    });
  }
  return Boolean(saved);
}
