import { authorizedFetch, getCurrentUser } from '../../shared/auth.js';

interface Notification {
  id: number;
  orderId: number;
  title: string;
  message: string;
  statusId: number;
  createdAt: string;
  isRead: boolean;
}

interface NotificationsPage {
  notifications: Notification[];
  unreadCount: number;
  nextCursor: string;
}

const READ_VISIBILITY_DELAY_MS = 1200;
const initialized = new WeakSet<HTMLDetailsElement>();
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const statuses = ['Обрабатывается', 'В пути', 'Ожидает в пункте выдачи', 'Получен', 'Возвращён'];

export function initNotifications(app: HTMLElement): void {
  const panel = app.querySelector<HTMLDetailsElement>('[data-notifications]');
  const buyerId = getCurrentUser()?.userId;
  if (!panel || !buyerId || initialized.has(panel)) return;
  initialized.add(panel);
  const details = panel;
  const badge = details.querySelector<HTMLElement>('[data-unread-badge]')!;
  const summary = details.querySelector<HTMLElement>('summary')!;
  const status = details.querySelector<HTMLElement>('[data-notifications-status]')!;
  const list = details.querySelector<HTMLElement>('[data-notifications-list]')!;
  const more = details.querySelector<HTMLButtonElement>('[data-notifications-more]')!;
  const retry = details.querySelector<HTMLButtonElement>('[data-notifications-retry]')!;
  const readAll = details.querySelector<HTMLButtonElement>('[data-notifications-read-all]')!;
  const undo = details.querySelector<HTMLElement>('[data-notifications-undo]')!;
  const menu = details.querySelector<HTMLDetailsElement>('[data-notifications-menu]')!;
  const confirmation = details.querySelector<HTMLElement>('[data-notifications-confirm]')!;
  const filters = details.querySelectorAll<HTMLButtonElement>('[data-notifications-filter]');
  const path = `/buyers/${encodeURIComponent(buyerId)}/notifications`;
  let deletedId: number | null = null;
  let unreadOnly = false;
  let cursor = '';
  let busy = false;
  let countRequestId = 0;
  let refreshCountAfterLoad = false;
  const pendingReads = new Map<number, Promise<void>>();
  const unreadRows = new WeakMap<Element, number>();
  const visibleUntilRead = new Map<Element, number>();
  let autoReadTimer: number | undefined;

  const readObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    if (!canAutoRead()) return;
    for (const entry of entries) {
      const row = entry.target;
      if (!entry.isIntersecting || entry.intersectionRatio < 0.5) {
        visibleUntilRead.delete(row);
      } else if (unreadRows.has(row) && !visibleUntilRead.has(row)) {
        visibleUntilRead.set(row, entry.time + READ_VISIBILITY_DELAY_MS);
      }
    }
    scheduleAutoRead();
  }, { threshold: 0.5 });

  function canAutoRead(): boolean {
    return details.isConnected && details.open && document.visibilityState === 'visible';
  }

  function scheduleAutoRead(): void {
    window.clearTimeout(autoReadTimer);
    if (!visibleUntilRead.size) return;
    const nextReadTime = Math.min(...visibleUntilRead.values());
    autoReadTimer = window.setTimeout(readVisibleRows, Math.ceil(nextReadTime - performance.now()));
  }

  function readVisibleRows(): void {
    if (!canAutoRead()) return;
    const ready: Element[] = [];
    const now = performance.now();
    for (const [row, readTime] of visibleUntilRead) {
      if (now < readTime) continue;
      visibleUntilRead.delete(row);
      ready.push(row);
    }
    if (ready.length) void markVisibleNotifications(ready);
    scheduleAutoRead();
  }

  function stopWatchingUnreadRows(): void {
    readObserver?.disconnect();
    visibleUntilRead.clear();
    window.clearTimeout(autoReadTimer);
  }

  function updateCount(count: number): void {
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);
    summary.setAttribute('aria-label', count ? `Уведомления, непрочитанных: ${count}` : 'Уведомления');
    readAll.disabled = count === 0;
  }

  async function request(url: string, options?: RequestInit): Promise<Response> {
    const response = await authorizedFetch(path + url, options);
    if (!response.ok) throw new Error('Не удалось обновить уведомления');
    return response;
  }

  async function refreshCount(): Promise<void> {
    if (busy) {
      refreshCountAfterLoad = true;
      return;
    }
    const requestId = ++countRequestId;
    try {
      const { unreadCount } = await (await request('/unread-count')).json() as { unreadCount: number };
      if (!details.isConnected || requestId !== countRequestId) return;
      if (busy) refreshCountAfterLoad = true;
      else updateCount(unreadCount);
    } catch { /* Счётчик обновится при следующем запросе. */ }
  }

  function buildItem(item: Notification): HTMLLIElement {
    const row = document.createElement('li');
    row.className = 'notifications__item';
    row.classList.toggle('notifications__item--unread', !item.isRead);
    if (!item.isRead) unreadRows.set(row, item.id);
    row.innerHTML = `<div class="notifications__item-head"><strong></strong><div><a class="notifications__order-link">К заказу</a>
      <button type="button" aria-label="Удалить уведомление" title="Удалить уведомление">×</button></div></div>
      <p class="notifications__item-title"></p><p class="notifications__message"></p><div class="notifications__meta"><time></time></div>`;
    row.querySelector('strong')!.textContent = `Заказ №${item.orderId}`;
    row.querySelector('.notifications__item-title')!.textContent = statuses[item.statusId - 1] ?? item.title;
    row.querySelector('.notifications__message')!.textContent = item.message;
    const time = row.querySelector('time')!;
    time.dateTime = item.createdAt;
    time.textContent = dateFormat.format(new Date(item.createdAt));
    const link = row.querySelector('a')!;
    link.href = `/orders#order-${item.orderId}`;
    if (!item.isRead) {
      const mark = document.createElement('button');
      mark.type = 'button';
      mark.className = 'notifications__new';
      mark.textContent = 'Новое';
      mark.setAttribute('aria-label', 'Отметить прочитанным');
      mark.onclick = () => void run(async () => { await markRead(item.id); await load(false); });
      row.querySelector('.notifications__meta')!.append(mark);
      link.addEventListener('click', (event) => {
        if (!unreadRows.has(row) || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void markRead(item.id).finally(() => window.location.assign(link.href)).catch(() => {});
      });
    }
    row.querySelector('button')!.onclick = () => void run(async () => {
      await request(`/${item.id}`, { method: 'DELETE' });
      deletedId = item.id;
      undo.hidden = false;
      await load(false);
    });
    return row;
  }

  function markRead(id: number): Promise<void> {
    const pending = pendingReads.get(id);
    if (pending) return pending;
    const read = request(`/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isRead: true }),
    }).then(() => {}).finally(() => pendingReads.delete(id));
    pendingReads.set(id, read);
    return read;
  }

  async function markVisibleNotifications(rows: Element[]): Promise<void> {
    const results = await Promise.all(rows.map(markVisibleNotification));
    if (results.some(Boolean)) await refreshCount();
  }

  async function markVisibleNotification(row: Element): Promise<boolean> {
    const id = unreadRows.get(row);
    if (id === undefined || !list.contains(row)) return false;

    readObserver?.unobserve(row);
    try {
      await markRead(id);
    } catch {
      // Leave it unread. Reopening the panel allows another attempt.
      return false;
    }
    unreadRows.delete(row);
    row.classList.remove('notifications__item--unread');
    const mark = row.querySelector<HTMLButtonElement>('.notifications__new');
    if (mark) {
      mark.disabled = true;
      mark.addEventListener('animationend', () => mark.remove(), { once: true });
      mark.classList.add('notifications__new--fading');
    }
    return true;
  }

  function observeUnreadRows(rows: Iterable<Element>): void {
    if (!canAutoRead()) return;
    for (const row of rows) {
      if (unreadRows.has(row)) readObserver?.observe(row);
    }
  }

  async function load(append: boolean): Promise<void> {
    const query = new URLSearchParams({ limit: '10', unreadOnly: String(unreadOnly) });
    if (append && cursor) query.set('cursor', cursor);
    if (!append) {
      stopWatchingUnreadRows();
      list.replaceChildren();
      more.hidden = true;
      status.textContent = 'Загрузка уведомлений…';
    }
    const page = await (await request(`?${query}`)).json() as NotificationsPage;
    cursor = page.nextCursor;
    more.hidden = !cursor;
    const rows = page.notifications.map(buildItem);
    list.append(...rows);
    observeUnreadRows(rows);
    status.textContent = list.childElementCount ? '' : unreadOnly ? 'Нет непрочитанных уведомлений' : 'У вас пока нет уведомлений';
    countRequestId += 1;
    updateCount(page.unreadCount);
  }

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    retry.hidden = true;
    details.setAttribute('aria-busy', 'true');
    try {
      await action();
    } catch {
      status.textContent = 'Не удалось загрузить уведомления.';
      retry.hidden = false;
    } finally {
      details.removeAttribute('aria-busy');
      busy = false;
      if (refreshCountAfterLoad) {
        refreshCountAfterLoad = false;
        void refreshCount();
      }
    }
  }

  for (const filter of filters) filter.onclick = () => {
    if (busy) return;
    unreadOnly = filter.dataset.notificationsFilter === 'unread';
    for (const other of filters) other.setAttribute('aria-pressed', String(other === filter));
    void run(() => load(false));
  };
  details.addEventListener('toggle', () => {
    if (details.open) {
      details.querySelector<HTMLElement>('.notifications__scroll')!.scrollTop = 0;
      void run(() => load(false));
    } else {
      stopWatchingUnreadRows();
      menu.open = false;
      confirmation.hidden = true;
    }
  });
  const close = () => { details.open = false; summary.focus(); };
  details.querySelector<HTMLButtonElement>('[data-notifications-close]')!.onclick = close;
  details.addEventListener('keydown', (event) => { if (event.key === 'Escape' && details.open) close(); });
  const stopOutside = new AbortController();
  document.addEventListener('visibilitychange', () => {
    stopWatchingUnreadRows();
    observeUnreadRows(list.children);
  }, { signal: stopOutside.signal });
  document.addEventListener('click', (event) => {
    if (!details.open || !(event.target instanceof Node)) return;
    if (menu.open && !menu.contains(event.target)) menu.open = false;
    if (!details.contains(event.target)) details.open = false;
  }, { signal: stopOutside.signal });
  more.onclick = () => void run(() => load(true));
  retry.onclick = () => void run(() => load(false));
  readAll.onclick = () => void run(async () => {
    menu.open = false;
    await request('/read-all', { method: 'PATCH' });
    await load(false);
  });
  async function clear(scope: 'read' | 'all') {
    await request(`?scope=${scope}`, { method: 'DELETE' });
    deletedId = null;
    undo.hidden = true;
    await load(false);
  }
  details.querySelector<HTMLButtonElement>('[data-notifications-clear="read"]')!.onclick = () => {
    menu.open = false;
    void run(() => clear('read'));
  };
  details.querySelector<HTMLButtonElement>('[data-notifications-clear="all"]')!.onclick = () => {
    menu.open = false;
    confirmation.hidden = false;
    confirmation.querySelector('button')?.focus();
  };
  details.querySelector<HTMLButtonElement>('[data-notifications-confirm-clear]')!.onclick = () => void run(async () => {
    confirmation.hidden = true;
    await clear('all');
  });
  details.querySelector<HTMLButtonElement>('[data-notifications-cancel-clear]')!.onclick = () => { confirmation.hidden = true; };
  details.querySelector<HTMLButtonElement>('[data-notifications-restore]')!.onclick = () => void run(async () => {
    if (deletedId === null) return;
    await request(`/${deletedId}/restore`, { method: 'POST' });
    deletedId = null;
    undo.hidden = true;
    await load(false);
  });
  void refreshCount();
  const interval = window.setInterval(() => {
    if (!details.isConnected) {
      window.clearInterval(interval);
      stopWatchingUnreadRows();
      stopOutside.abort();
    } else if (document.visibilityState === 'visible') void refreshCount();
  }, 30_000);
}
