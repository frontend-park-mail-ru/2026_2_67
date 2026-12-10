import { loadTemplates } from './templates/templates.js';
import { renderCatalogPage } from './pages/catalog/catalog.js';
import { renderRecommendationsPage } from './pages/recommendations/recommendations.js';
import { renderLoginPage } from './pages/login/login.js';
import { renderSignupPage } from './pages/signup/signup.js';
import { renderProfilePage } from './pages/profile/profile.js';
import { renderCartPage } from './pages/cart/cart-page.js';
import { renderCheckoutPage } from './pages/checkout/checkout-page.js';
import { renderOrdersPage } from './pages/orders/orders.js';
import { renderProductPage } from './pages/product/product-page.js';
import { renderCategories } from './components/categories/categories.js';
import { initSearch } from './components/search/search.js';
import { initWinterMode, toggleWinterMode } from './components/winter-mode.js';
import { getCurrentUser, logout, restoreSession } from './shared/auth.js';
import { loadSettings } from './shared/onlineconf.js';
import { requiresAuthentication } from './shared/route-guards.js';
import { productIdFromPath } from './shared/product-url.js';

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
new MutationObserver(() => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'))
  .observe(app, { childList: true });

const pathsByPage: Record<string, string> = { catalog: '/', recommendations: '/recommendations', login: '/login', signup: '/signup', profile: '/profile', cart: '/cart', checkout: '/checkout', orders: '/orders' };
const pageTitles: Record<string, string> = {
  '/': 'Каталог товаров',
  '/recommendations': 'Рекомендации',
  '/login': 'Вход',
  '/signup': 'Регистрация',
  '/profile': 'Личный кабинет',
  '/cart': 'Корзина',
  '/checkout': 'Оформление заказа',
  '/orders': 'Мои заказы',
};
const routes: Record<string, () => void> = {
  '/': () => renderCatalogPage(app),
  '/recommendations': () => renderRecommendationsPage(app),
  '/login': () => renderLoginPage(app, () => navigate('/')),
  '/signup': () => renderSignupPage(app, () => navigate('/')),
  '/profile': () => renderProfilePage(app),
  '/cart': () => renderCartPage(app),
  '/checkout': () => renderCheckoutPage(app, () => navigate('/cart')),
  '/orders': () => { void renderOrdersPage(app); },
};

/**
 * Renders the page for the current URL and normalizes unknown routes to the catalog.
 * @returns {void}
 */
function renderCurrentRoute(): void {
  void loadSettings();
  closeSearch();
  if (requiresAuthentication(window.location.pathname, getCurrentUser())) {
    window.history.replaceState({}, '', '/login');
  }

  const productId = productIdFromPath(window.location.pathname);
  if (productId !== null) {
    document.title = 'VibeMarket — Товар';
    void renderProductPage(app, productId, navigate);
    void renderCategories(app);
    return;
  }

  const renderPage = routes[window.location.pathname];
  if (renderPage) {
    let title = pageTitles[window.location.pathname];
    if (window.location.pathname === '/') {
      const params = new URLSearchParams(window.location.search);
      const category = params.get('category')?.trim();
      const seller = params.get('seller')?.trim();
      const query = params.get('query')?.trim();
      if (category) title = category;
      if (seller && !category) title = `Продавец: ${seller}`;
      if (query) title = `Поиск: ${query}`;
      if (category && query) title = `${category} — поиск: ${query}`;
      if (seller && query && !category) title = `Продавец: ${seller} — поиск: ${query}`;
    }
    document.title = `VibeMarket — ${title}`;
    renderPage();
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    if (window.location.pathname !== '/') void renderCategories(app);
    return;
  }

  window.history.replaceState({}, '', '/');
  document.title = 'VibeMarket — Каталог товаров';
  routes['/']();
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
}

/**
 * Changes the current SPA route without reloading the document.
 * @param {string} path Frontend route.
 * @returns {void}
 */
function navigate(path: string, fromProductLink = false): void {
  closeCatalogMenu();
  if (window.location.pathname + window.location.search !== path) {
    window.history.pushState(fromProductLink ? { productFrom: window.location.pathname + window.location.search } : {}, '', path);
  }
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

      const noticeToggle = event.target.closest<HTMLElement>('[data-notifications-toggle]');
      if (noticeToggle) {
        const panel = app.querySelector<HTMLElement>('[data-notifications-panel]');
        if (!panel) return;
        panel.hidden = !panel.hidden;
        noticeToggle.setAttribute('aria-expanded', String(!panel.hidden));
        if (!panel.hidden && !panel.dataset.initialized) {
          panel.dataset.initialized = 'true';
          const devFixtures = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
          panel.innerHTML = `<header><h2>Уведомления</h2><button type="button" data-notice-close aria-label="Закрыть">×</button></header><div class="notifications-panel__tools"><label><input type="checkbox" data-notice-unread-only> Только непрочитанные</label><button type="button" data-notice-read-all>Отметить все прочитанными</button></div><div data-notice-list>${devFixtures ? '<article data-notice="1" data-unread="true"><a href="/orders" data-page="orders">Заказ №104 оформлен</a><button type="button" data-notice-delete="1" aria-label="Удалить уведомление">×</button></article><article data-notice="2" data-unread="false"><a href="/orders" data-page="orders">Заказ №103 доставлен</a><button type="button" data-notice-delete="2" aria-label="Удалить уведомление">×</button></article>' : '<p role="status">Уведомления пока недоступны</p>'}</div><footer><button type="button" data-notice-clear>Очистить прочитанные</button><button type="button" data-notice-confirm hidden>Очистить прочитанные?</button></footer>`;
          const count = panel.querySelectorAll('[data-unread="true"]').length;
          const badge = app.querySelector<HTMLElement>('[data-notifications-count]');
          if (badge && count) { badge.textContent = count > 99 ? '99+' : String(count); badge.hidden = false; }
        }
        return;
      }
      if (event.target.closest('[data-notice-close]')) { app.querySelector<HTMLElement>('[data-notifications-panel]')?.setAttribute('hidden', ''); app.querySelector('[data-notifications-toggle]')?.setAttribute('aria-expanded', 'false'); return; }
      if (event.target.closest('[data-notice-read-all]')) { app.querySelectorAll<HTMLElement>('[data-notice][data-unread="true"]').forEach((item) => item.dataset.unread = 'false'); app.querySelector<HTMLElement>('[data-notifications-count]')?.setAttribute('hidden', ''); return; }
      const deleteNotice = event.target.closest<HTMLElement>('[data-notice-delete]');
      if (deleteNotice) { deleteNotice.closest('[data-notice]')?.remove(); return; }
      if (event.target.closest('[data-notice-clear]')) { app.querySelector<HTMLElement>('[data-notice-confirm]')?.removeAttribute('hidden'); return; }
      if (event.target.closest('[data-notice-confirm]')) { app.querySelectorAll('[data-notice][data-unread="false"]').forEach((item) => item.remove()); return; }
      if (event.target.matches('[data-notice-unread-only]')) {
        const onlyUnread = (event.target as HTMLInputElement).checked;
        app.querySelectorAll<HTMLElement>('[data-notice]').forEach((item) => { item.hidden = onlyUnread && item.dataset.unread !== 'true'; });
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
    window.addEventListener('popstate', () => {
      closeCatalogMenu();
      renderCurrentRoute();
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
