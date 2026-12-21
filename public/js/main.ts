import { renderPromocodesPage } from './components/promocodes/promocodes.js';
import { renderRecommendationsPage } from './components/recommendations/recommendations.js';
import { loadTemplates } from './templates/templates.js';
import { renderCatalogPage } from './pages/catalog/catalog.js';
import { renderLoginPage } from './pages/login/login.js';
import { renderSignupPage } from './pages/signup/signup.js';
import { renderProfilePage } from './pages/profile/profile.js';
import { renderCartPage } from './pages/cart/cart-page.js';
import { renderCheckoutPage } from './pages/checkout/checkout-page.js';
import { renderOrdersPage } from './pages/orders/orders.js';
import { renderProductPage } from './pages/product/product-page.js';
import { renderCategories } from './components/categories/categories.js';
import { initNotifications } from './components/notifications/notifications.js';
import { initSearch } from './components/search/search.js';
import { initWinterMode, toggleWinterMode } from './components/winter-mode.js';
import { getCurrentUser, logout, restoreSession } from './shared/auth.js';
import { loadSettings } from './shared/onlineconf.js';
import { requiresAuthentication } from './shared/route-guards.js';
import { productRouteFromPath } from './shared/product-url.js';

function requireApp(): HTMLElement {
  const element = document.getElementById('app');
  if (!element) throw new Error('Контейнер приложения не найден');
  return element;
}

const app = requireApp();
const closeSearch = initSearch(app);
initWinterMode();

const themeStorageKey = 'vibemarket-theme';

/** Применяет тему ко всем страницам и обновляет подпись кнопки после отрисовки. */
function applyTheme(theme: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = theme;
  app.querySelectorAll<HTMLElement>('[data-theme-toggle]').forEach((button) => {
    button.setAttribute('aria-label', theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему');
    button.setAttribute('aria-pressed', String(theme === 'dark'));
    if (button instanceof HTMLInputElement) button.checked = theme === 'dark';
    const icon = button.querySelector('[data-theme-icon]');
    const label = button.querySelector('[data-theme-label]');
    if (icon) icon.textContent = theme === 'dark' ? '☀' : '☾';
    if (label) label.textContent = theme === 'dark' ? 'Светлая тема' : 'Тёмная тема';
    if (!icon && !label && button instanceof HTMLButtonElement) button.textContent = theme === 'dark' ? '☀' : '☾';
  });
}

try {
  applyTheme(window.localStorage.getItem(themeStorageKey) === 'dark' ? 'dark' : 'light');
} catch {
  applyTheme('light');
}
new MutationObserver(() => {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  initNotifications(app);
}).observe(app, { childList: true });

const pathsByPage: Record<string, string> = { catalog: '/', login: '/login', signup: '/signup', profile: '/profile', cart: '/cart', checkout: '/checkout', orders: '/orders', recommendations: '/recommendations', promocodes: '/promocodes' };
const pageTitles: Record<string, string> = {
  '/': 'Каталог товаров',
  '/login': 'Вход',
  '/signup': 'Регистрация',
  '/profile': 'Личный кабинет',
  '/cart': 'Корзина',
  '/checkout': 'Оформление заказа',
  '/orders': 'Мои заказы',
  '/recommendations': 'Рекомендуем вам',
  '/promocodes': 'Ваши промокоды',
};
const routes: Record<string, (historyNavigation?: boolean) => boolean | void> = {
  '/promocodes': () => renderPromocodesPage(app),
  '/recommendations': () => renderRecommendationsPage(app),
  '/': (historyNavigation) => renderCatalogPage(app, 'new', historyNavigation),
  '/login': () => renderLoginPage(app, () => navigate('/')),
  '/signup': () => renderSignupPage(app, () => navigate('/')),
  '/profile': () => renderProfilePage(app),
  '/cart': () => renderCartPage(app),
  '/checkout': () => renderCheckoutPage(app, () => navigate('/cart')),
  '/orders': () => { void renderOrdersPage(app); },
};

/**
 * Renders the page for the current URL and normalizes unknown routes to the catalog.
 * Returns true when the catalog restores a saved product-card position.
 */
function renderCurrentRoute(historyNavigation = false): boolean {
  void loadSettings();
  closeSearch();
  if (requiresAuthentication(window.location.pathname, getCurrentUser())) {
    window.history.replaceState({}, '', '/login');
  }

  const productRoute = productRouteFromPath(window.location.pathname);
  if (productRoute) {
    document.title = 'VibeMarket — Товар';
    void renderProductPage(app, productRoute.id, navigate, productRoute.slug);
    void renderCategories(app);
    return false;
  }

  const renderPage = routes[window.location.pathname];
  if (renderPage) {
    if (window.location.pathname !== '/') {
      document.title = `VibeMarket — ${pageTitles[window.location.pathname]}`;
    }
    const restoredCatalog = renderPage(historyNavigation) === true;
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    if (window.location.pathname !== '/') void renderCategories(app);
    return restoredCatalog;
  }

  window.history.replaceState({}, '', '/');
  document.title = 'VibeMarket — Каталог товаров';
  routes['/']();
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  return false;
}

let cancelScrollRestore = () => {};

function restorePageScroll(savedY: number): void {
  if (savedY <= 0) return;

  // The target may be below content that is still loading.
  const listeners = new AbortController();
  function tryRestore() {
    window.scrollTo(0, savedY);
    if (Math.abs(window.scrollY - savedY) <= 1) cancelScrollRestore();
  }
  const resize = new ResizeObserver(tryRestore);
  const timeout = window.setTimeout(() => {
    tryRestore();
    cancelScrollRestore();
  }, 4000);
  cancelScrollRestore = () => {
    resize.disconnect();
    window.clearTimeout(timeout);
    listeners.abort();
    cancelScrollRestore = () => {};
  };
  for (const event of ['pointerdown', 'wheel', 'touchstart', 'keydown']) {
    window.addEventListener(event, cancelScrollRestore, { signal: listeners.signal, passive: true });
  }
  resize.observe(app);
  tryRestore();
}

/**
 * Changes the current SPA route without reloading the document.
 * @param {string} path Frontend route.
 * @returns {void}
 */
function navigate(path: string, fromProductLink = false): void {
  cancelScrollRestore();
  closeCatalogMenu();
  if (window.location.href !== new URL(path, window.location.href).href) {
    window.history.replaceState({ ...window.history.state, pageScrollY: window.scrollY }, '');
    window.history.pushState(fromProductLink ? { productFrom: window.location.pathname + window.location.search } : {}, '', path);
  }
  window.scrollTo(0, 0);
  renderCurrentRoute();
}

/** Закрывает список категорий и снова разрешает прокрутку страницы. */
function closeCatalogMenu(): void {
  const menu = app.querySelector('#catalog-menu');
  if (menu instanceof HTMLElement) menu.hidden = true;
  app.querySelectorAll('[data-catalog-toggle]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
  document.body.style.overflow = '';
}

/** Открывает или закрывает список категорий при повторном нажатии. */
function toggleCatalogMenu(): void {
  const menu = app.querySelector('#catalog-menu');
  if (!(menu instanceof HTMLElement)) throw new Error('Меню каталога не найдено');
  const shouldOpen = menu.hidden;
  menu.hidden = !shouldOpen;
  app.querySelectorAll('[data-catalog-toggle]').forEach((button) => button.setAttribute('aria-expanded', String(shouldOpen)));
  document.body.style.overflow = shouldOpen ? 'hidden' : '';
}

/** Загружает шаблоны и подключает переключение экранов без перезагрузки. */
async function startApplication(): Promise<void> {
  try {
    await loadTemplates();
    app.addEventListener('submit', (event) => {
      if (!(event.target instanceof HTMLFormElement) || !event.target.matches('[data-catalog-search]')) return;
      event.preventDefault();
      const input = event.target.querySelector('input[name="query"]');
      if (!(input instanceof HTMLInputElement)) return;
      const query = input.value.trim();
      navigate(query ? `/?${new window.URLSearchParams({ query })}` : '/');
    });
    app.addEventListener('click', (event) => {
      if (event.defaultPrevented) {
        return;
      }
      if (!(event.target instanceof Element)) return;

      const themeButton = event.target.closest('[data-theme-toggle]');
      if (themeButton) {
        const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        applyTheme(theme);
        try {
          window.localStorage.setItem(themeStorageKey, theme);
        } catch {
          // Если браузер запретил хранилище, тема всё равно меняется до обновления страницы.
        }
        return;
      }

      if (event.target.closest('[data-winter-toggle]')) {
        toggleWinterMode();
        return;
      }

      if (event.target.closest('[data-catalog-close]')) {
        closeCatalogMenu();
        const toggle = app.querySelector<HTMLElement>('[data-catalog-toggle]:not(.site-header__mobile-catalog)');
        (window.matchMedia('(max-width: 900px)').matches ? app.querySelector<HTMLElement>('.site-header__mobile-catalog') : toggle)?.focus();
        return;
      }

      const catalogButton = event.target.closest('[data-catalog-toggle]');
      if (catalogButton) {
        toggleCatalogMenu();
        return;
      }

      // Открываем каталог с категорией в адресе, чтобы ссылку можно было сохранить.
      const categoryButton = event.target.closest('[data-category]');
      if (categoryButton) {
        navigate(`/?${new window.URLSearchParams({ category: categoryButton.getAttribute('data-category') ?? '' })}`);
        return;
      }

      const sellerButton = event.target.closest('[data-seller]');
      if (sellerButton) {
        navigate(`/?${new window.URLSearchParams({ seller: sellerButton.getAttribute('data-seller') ?? '' })}`);
        return;
      }

      const logoutButton = event.target.closest('[data-action="logout"]');
      if (logoutButton) {
        logout().finally(() => navigate('/'));
        return;
      }

      const productLink = event.target.closest('a[data-product-link]');
      if (productLink instanceof HTMLAnchorElement) {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
          || productLink.target === '_blank' || productLink.origin !== window.location.origin) return;
        event.preventDefault();
        navigate(productLink.pathname, true);
        return;
      }

      const link = event.target.closest('a[data-page]');
      if (!link) {
        return;
      }
      const path = pathsByPage[link.getAttribute('data-page') ?? ''];
      if (!path) {
        return;
      }
      event.preventDefault();
      navigate(path);
    });
    // Клик вне панели и кнопки закрывает список без перехода на другую страницу.
    document.addEventListener('click', (event) => {
      const menu = app.querySelector('#catalog-menu');
      if (menu instanceof HTMLElement && !menu.hidden && (!(event.target instanceof Element) || !event.target.closest('#catalog-menu, [data-catalog-toggle]'))) {
        closeCatalogMenu();
      }
    });
    // Escape закрывает панель и возвращает фокус на кнопку «Каталог».
    document.addEventListener('keydown', (event) => {
      const menu = app.querySelector('#catalog-menu');
      if (event.key === 'Escape' && menu instanceof HTMLElement && !menu.hidden) {
        closeCatalogMenu();
        const button = app.querySelector(window.matchMedia('(max-width: 900px)').matches ? '.site-header__mobile-catalog' : '.site-header__section');
        if (button instanceof HTMLElement) button.focus();
      }
    });
    window.history.scrollRestoration = 'manual';
    window.addEventListener('popstate', (event) => {
      cancelScrollRestore();
      closeCatalogMenu();
      const target = window.location.href;
      window.scrollTo(0, 0);
      const restoredCatalog = renderCurrentRoute(true);
      const savedY = event.state?.pageScrollY;
      if (!restoredCatalog && target === window.location.href && !window.location.hash && typeof savedY === 'number') {
        restorePageScroll(savedY);
      }
    });
    await restoreSession();
    window.setInterval(loadSettings, 15000);
    renderCurrentRoute();
  } catch {
    app.textContent = 'Не удалось загрузить приложение. Обновите страницу';
  }
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/service-worker.js').catch((error: unknown) => {
    console.warn('Service Worker registration failed:', error);
  });
}

startApplication();

const offlineNotice = document.createElement('p');
offlineNotice.setAttribute('role', 'status');
offlineNotice.textContent = 'Офлайн: ранее загруженные публичные данные могут быть устаревшими. Непосещённые страницы недоступны. Оформление заказа требует сети.';
offlineNotice.hidden = navigator.onLine;
document.body.prepend(offlineNotice);
window.addEventListener('offline', () => { offlineNotice.hidden = false; });
window.addEventListener('online', () => { offlineNotice.hidden = true; });
navigator.serviceWorker?.addEventListener('message', (event) => {
  if (event.data?.offline === true) offlineNotice.hidden = false;
});
