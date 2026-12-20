import { authorizedFetch, getCurrentUser } from '../../shared/auth.js';
import { productPageTemplate } from '../../templates/templates.js';
import { initCart } from '../cart/cart.js';

interface Promocode { code: string; discount: number; category: string; expiresAt: string }
const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short' });
const codeKey = (buyerId: string) => `vibemarket:promo:${buyerId}`;
export function savedPromo(buyerId?: string): string {
  return buyerId ? sessionStorage.getItem(codeKey(buyerId)) ?? '' : '';
}
export function savePromo(buyerId?: string, code = ''): void {
  if (!buyerId) return;
  if (code) sessionStorage.setItem(codeKey(buyerId), code);
  else sessionStorage.removeItem(codeKey(buyerId));
}

async function renderPromos(container: HTMLElement, onSelect?: (code: string) => void, categories?: Set<string>): Promise<void> {
  container.textContent = 'Загружаем промокоды…';
  try {
    const response = await authorizedFetch('/promocodes');
    if (!response.ok) throw new Error();
    const codes = await response.json() as Promocode[];
    if (!container.isConnected) return;
    if (!codes.length) { container.textContent = 'У вас пока нет доступных промокодов'; return; }
    container.replaceChildren();
    const usable = (promo: Promocode) => !categories || (!promo.category ? categories.size > 0 : categories.has(promo.category));
    const groups = onSelect ? [
      { label: 'Можно применить', items: codes.filter(usable) },
      { label: 'Пока не подходят', items: codes.filter((code) => !usable(code)) },
    ] : [{ label: '', items: codes }];
    for (const { label, items } of groups) {
      if (!items.length) continue;
      if (label) {
        const heading = document.createElement('h3');
        heading.className = 'promo-code-list__group';
        heading.textContent = label;
        container.append(heading);
      }
      for (const promo of items) {
        const card = document.createElement('article');
        card.className = 'promo-code-card';
        const title = document.createElement('h3');
        title.textContent = `−${promo.discount}% ${promo.category ? `на товары категории «${promo.category}»` : 'на товары'}`;
        const expires = document.createElement('p');
        expires.textContent = `Действует до ${date.format(new Date(promo.expiresAt))}`;
        const row = document.createElement('div');
        row.className = 'promo-code-card__action';
        const code = document.createElement('code');
        code.textContent = promo.code;
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = onSelect ? 'Применить' : 'Скопировать';
        button.onclick = async () => {
          if (onSelect) onSelect(promo.code);
          else {
            try { await navigator.clipboard.writeText(promo.code); button.textContent = 'Скопирован'; }
            catch { button.textContent = 'Скопируйте код вручную'; }
          }
        };
        row.append(code);
        if (!onSelect || usable(promo)) row.append(button);
        else {
          const hint = document.createElement('p');
          hint.textContent = 'Нет подходящих товаров в корзине';
          card.append(title, expires, hint, row);
          container.append(card);
          continue;
        }
        card.append(title, expires, row);
        container.append(card);
      }
    }
  } catch {
    container.textContent = 'Не удалось загрузить промокоды. ';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Повторить';
    retry.onclick = () => void renderPromos(container, onSelect, categories);
    container.append(retry);
  }
}

export function initPromoChooser(container: HTMLElement, onSelect: (code: string) => void, getCategories?: () => Set<string>): void {
  const button = container.querySelector<HTMLButtonElement>('[data-promo-choose]');
  if (!button) return;
  button.onclick = () => {
    const dialog = document.createElement('dialog');
    dialog.className = 'promo-chooser';
    dialog.setAttribute('aria-label', 'Ваши промокоды');
    dialog.innerHTML = '<h2>Ваши промокоды</h2><div class="promo-code-list"></div><button type="button" class="promo-chooser__close">Закрыть</button>';
    document.body.append(dialog);
    dialog.querySelector('button')!.onclick = () => dialog.close();
    dialog.addEventListener('close', () => { dialog.remove(); if (button.isConnected) button.focus(); }, { once: true });
    dialog.showModal();
    void renderPromos(dialog.querySelector<HTMLElement>('.promo-code-list')!, (code) => {
      dialog.close();
      onSelect(code);
    }, getCategories?.());
  };
}

export function renderPromocodesPage(app: HTMLElement): void {
  const user = getCurrentUser();
  app.innerHTML = productPageTemplate({ user });
  const page = app.querySelector<HTMLElement>('.product-page')!;
  const main = page.querySelector<HTMLElement>('main')!;
  main.className = 'profile-page__content';
  main.innerHTML = `
    <div class="profile-page__layout">
      <h1 id="promos-title" class="profile-page__title">Промокоды</h1>
      <aside class="profile-page__sidebar" aria-labelledby="promos-title">
        <nav class="profile-page__menu" aria-label="Разделы личного кабинета">
          <a class="profile-page__menu-item" href="/profile" data-page="profile">Профиль</a>
          <a class="profile-page__menu-item" href="/orders" data-page="orders">Заказы</a>
          <a class="profile-page__menu-item profile-page__menu-item--current" href="/promocodes" aria-current="page">Промокоды</a>
          <button class="profile-page__menu-item" type="button" data-action="logout">Выход</button>
        </nav>
      </aside>
      <section class="profile-page__information" aria-labelledby="available-promos">
        <div class="profile-page__card">
          <h2 id="available-promos">Ваши промокоды</h2>
          <p>Доступные</p>
          <div class="promo-code-list"></div>
        </div>
      </section>
    </div>`;
  initCart(page, user?.userId);
  void renderPromos(main.querySelector<HTMLElement>('.promo-code-list')!);
}
