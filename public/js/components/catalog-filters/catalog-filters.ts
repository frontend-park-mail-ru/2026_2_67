import { getCategories } from '../categories/categories.js';
import { authorizedFetch } from '../../shared/auth.js';

/** Хранит выбор в чекбоксах и передаёт проверенные параметры каталогу. */
export function initCatalogFilters(page: HTMLElement, query: string, initial: URLSearchParams, onApply: (filters: URLSearchParams) => void): (minPrice: number | null, maxPrice: number | null) => void {
  const form = page.querySelector<HTMLFormElement>('[data-catalog-filters]');
  const min = form?.elements.namedItem('priceMin');
  const max = form?.elements.namedItem('priceMax');
  const error = form?.querySelector<HTMLElement>('[data-price-error]');
  const sellers = form?.querySelector<HTMLElement>('[data-sellers]');
  const toggle = form?.querySelector<HTMLButtonElement>('[data-seller-toggle]');
  const categoryList = form?.querySelector<HTMLElement>('[data-filter-categories]');
  const categoryToggle = form?.querySelector<HTMLButtonElement>('[data-category-toggle]');
  if (!form || !(min instanceof HTMLInputElement) || !(max instanceof HTMLInputElement)
    || !error || !sellers || !toggle || !categoryList || !categoryToggle) throw new Error('Не найдены фильтры каталога');

  const visibleCount = 6;
  function addOption(list: HTMLElement, name: string, value: string, checked: boolean): void {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = name;
    checkbox.value = value;
    checkbox.checked = checked;
    label.append(checkbox, document.createTextNode(value));
    list.append(label);
  }

  function addToggle(button: HTMLButtonElement, list: HTMLElement, extra: string): () => void {
    let expanded = false;
    const update = () => {
      const focused = list.contains(document.activeElement) ? document.activeElement : null;
      const rows = [...list.querySelectorAll<HTMLElement>('label')];
      const selected = rows.filter((row) => row.querySelector<HTMLInputElement>('input')?.checked);
      rows.forEach((row, index) => {
        const hidden = selected.length > 0
          ? !row.querySelector<HTMLInputElement>('input')?.checked
          : index >= visibleCount;
        row.toggleAttribute(`data-${extra}`, hidden);
        row.hidden = !expanded && hidden;
      });
      button.hidden = !list.querySelector(`[data-${extra}]`);
      button.textContent = expanded ? 'Скрыть' : 'Показать ещё';
      if (focused instanceof HTMLElement && focused.isConnected && !focused.closest('[hidden]')) {
        focused.focus({ preventScroll: true });
      }
    };
    button.addEventListener('click', () => {
      expanded = !expanded;
      update();
    });
    return update;
  }
  const updateSellers = addToggle(toggle, sellers, 'extra-seller');
  const updateCategories = addToggle(categoryToggle, categoryList, 'extra-category');

  const ratingMin = form.querySelector<HTMLInputElement>('[name="ratingMin"]');
  const ratingMax = form.querySelector<HTMLInputElement>('[name="ratingMax"]');
  const ratingError = form.querySelector<HTMLElement>('[data-rating-error]');
  if (!ratingMin || !ratingMax || !ratingError) {
    throw new Error('Не найдены фильтры рейтинга');
  }
  ratingMin.value = initial.get('ratingMin') ?? '';
  ratingMax.value = initial.get('ratingMax') ?? '';

  const updateRating = (): boolean => {
    let message = '';
    if ([ratingMin, ratingMax].some((field) => field.validity.badInput || (field.value && !Number.isFinite(Number(field.value))))) message = 'Укажите рейтинг числом от 0 до 5';
    else if ([ratingMin, ratingMax].some((field) => field.value && (Number(field.value) < 0 || Number(field.value) > 5))) message = 'Рейтинг должен быть от 0 до 5';
    else if ([ratingMin, ratingMax].some((field) => field.value && !/^\d+(?:\.\d)?$/.test(field.value))) message = 'Укажите рейтинг с точностью до 0,1';
    else if (Number(ratingMin.value || 0) > Number(ratingMax.value || 5)) message = 'Рейтинг «От» не может превышать рейтинг «До»';
    ratingError.textContent = message;
    ratingError.hidden = !message;
    return !message;
  };

  const selectedCategories = initial.getAll('category');
  if (selectedCategories.length) {
    selectedCategories.forEach((value) => addOption(categoryList, 'category', value, true));
    updateCategories();
  }
  else showOptionsMessage(categoryList, 'Загрузка категорий…');

  min.value = initial.get('priceMin') ?? '';
  max.value = initial.get('priceMax') ?? '';
  let priceBounds: [number, number] | null = null;
  const validate = (): boolean => {
    const fields = [min, max];
    let message = '';
    if (fields.some((field) => field.validity.badInput || (field.value && !Number.isFinite(Number(field.value))))) message = 'Введите корректную цену';
    else if (fields.some((field) => field.value && Number(field.value) < 0)) message = 'Цена не может быть отрицательной';
    else if (fields.some((field) => field.value && !Number.isSafeInteger(Math.round(Number(field.value) * 100)))) message = 'Цена слишком большая';
    else if (fields.some((field) => field.value && !/^\d+(?:\.\d{1,2})?$/.test(field.value))) message = 'Укажите цену в рублях с точностью до копейки';
    else if (min.value && max.value && Number(min.value) > Number(max.value)) message = 'Цена «От» не может превышать цену «До»';
    else if (priceBounds && min.value && (Number(min.value) < priceBounds[0] || Number(min.value) > priceBounds[1])) message = `Цена «От» должна быть от ${priceBounds[0]} до ${priceBounds[1]} ₽`;
    else if (priceBounds && max.value && (Number(max.value) < priceBounds[0] || Number(max.value) > priceBounds[1])) message = `Цена «До» должна быть от ${priceBounds[0]} до ${priceBounds[1]} ₽`;
    error.textContent = message;
    error.hidden = !message;
    return !message;
  };
  const numericFields = [min, max, ratingMin, ratingMax];
  const confirmed = new Map(numericFields.map((field) => [field, field.value]));
  const commitGroup = (fields: HTMLInputElement[], check: () => boolean, target: HTMLElement): void => {
    if (check()) {
      fields.forEach((field) => confirmed.set(field, field.value));
      return;
    }
    const message = target.textContent ?? '';
    fields.forEach((field) => { if (field.value !== confirmed.get(field)) field.value = confirmed.get(field) ?? ''; });
    if (!check()) {
      fields.forEach((field) => { field.value = ''; confirmed.set(field, ''); });
      check();
    }
    target.textContent = message;
    target.hidden = false;
  };
  numericFields.forEach((field) => field.addEventListener('input', () => {
    if (field === min || field === max) validate();
    else updateRating();
  }));
  const readFilters = (): URLSearchParams => {
    const filters = new URLSearchParams();
    if (ratingMin.value) filters.set('ratingMin', ratingMin.value);
    if (ratingMax.value) filters.set('ratingMax', ratingMax.value);
    if (min.value) filters.set('priceMin', min.value);
    if (max.value) filters.set('priceMax', max.value);
    form.querySelectorAll<HTMLInputElement>('input[name=category]:checked, input[name=seller]:checked').forEach((input) => {
      filters.append(input.name, input.value);
    });
    return filters;
  };

  initial.getAll('seller').forEach((value) => addOption(sellers, 'seller', value, true));
  updateSellers();

  let optionsController: AbortController | undefined;
  let applyTimer: ReturnType<typeof setTimeout> | undefined;
  let lastApplied = readFilters().toString();

  function showOptions(list: HTMLElement, name: string, values: string[], filters: URLSearchParams): void {
    list.querySelector('[role="status"]')?.remove();
    // Убираем текст загрузки, сохраняя существующие чекбоксы и фокус.
    for (const node of [...list.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) node.remove();
    }
    const selected = filters.getAll(name);
    const available = new Set([...selected, ...values]);
    const existing = new Set<string>();
    list.querySelectorAll<HTMLInputElement>('input').forEach((input) => {
      if (!available.has(input.value)) input.closest('label')?.remove();
      else existing.add(input.value);
    });
    available.forEach((value) => {
      if (!existing.has(value)) addOption(list, name, value, selected.includes(value));
    });
    if (!available.size) showOptionsMessage(list, 'Нет подходящих вариантов');
  }

  function showOptionsMessage(list: HTMLElement, text: string): void {
    list.querySelector('[role="status"]')?.remove();
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = text;
    list.append(message);
  }

  const loadSellers = async (filters: URLSearchParams, signal: AbortSignal): Promise<void> => {
    try {
      const found: { id: number; name: string }[] = [];
      const seenIds = new Set<number>();
      for (let offset = 0; page.isConnected && !signal.aborted; offset += 30) {
        const params = new URLSearchParams({ limit: '30', offset: String(offset) });

        if (query) params.set('query', query);
        for (const key of ['category', 'priceMin', 'priceMax', 'ratingMin', 'ratingMax']) {
          filters.getAll(key).forEach((value) => params.append(key, value));
        }
        const response = await authorizedFetch(`/sellers?${params}`, { signal });
        if (!response.ok) throw new Error('Sellers request failed');
        const data: unknown = await response.json();
        if (typeof data !== 'object' || data === null || !('sellers' in data) || !Array.isArray(data.sellers)) throw new Error('Invalid sellers response');
        const batch = data.sellers.filter((item: unknown): item is { id: number; name: string } =>
          typeof item === 'object' && item !== null && 'id' in item && Number.isInteger(item.id)
          && 'name' in item && typeof item.name === 'string');
        let hasNewSellers = false;
        for (const item of batch) {
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          found.push(item);
          hasNewSellers = true;
        }
        if (!hasNewSellers || data.sellers.length < 30) break;
      }
      if (!page.isConnected || signal.aborted) return;
      showOptions(sellers, 'seller', found.map((item) => item.name), readFilters());
      updateSellers();
    } catch {
      if (page.isConnected && !signal.aborted) showOptionsMessage(sellers, 'Не удалось загрузить продавцов');
    } finally {
      if (!signal.aborted) sellers.setAttribute('aria-busy', 'false');
    }
  };

  const refreshOptions = (filters: URLSearchParams): void => {
    // Новые варианты не должны заменять выбор из более позднего действия пользователя.
    optionsController?.abort();
    optionsController = new AbortController();
    const { signal } = optionsController;
    categoryList.setAttribute('aria-busy', 'true');
    sellers.setAttribute('aria-busy', 'true');
    void getCategories(query, filters, signal).then((categories) => {
      if (!page.isConnected || signal.aborted) return;
      showOptions(categoryList, 'category', categories.map((item) => item.category), readFilters());
      updateCategories();
    }).catch(() => {
      if (page.isConnected && !signal.aborted) showOptionsMessage(categoryList, 'Не удалось загрузить категории');
    }).finally(() => {
      if (!signal.aborted) categoryList.setAttribute('aria-busy', 'false');
    });
    void loadSellers(filters, signal);
  };

  const applyFilters = (commit = true): void => {
    clearTimeout(applyTimer);
    optionsController?.abort();
    categoryList.setAttribute('aria-busy', 'false');
    sellers.setAttribute('aria-busy', 'false');
    if (!page.isConnected) return;
    if (commit) {
      commitGroup([min, max], validate, error);
      commitGroup([ratingMin, ratingMax], updateRating, ratingError);
    } else if (!validate() || !updateRating()) return;
    if (!form.reportValidity()) return;
    const filters = readFilters();
    numericFields.forEach((field) => confirmed.set(field, field.value));
    updateCategories();
    updateSellers();
    if (filters.toString() === lastApplied) return;
    lastApplied = filters.toString();
    onApply(filters);
    refreshOptions(filters);
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    applyFilters();
  });
  form.addEventListener('input', (event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
    if (window.matchMedia?.('(max-width: 780px)').matches ?? window.innerWidth <= 780) return;
    clearTimeout(applyTimer);
    optionsController?.abort();
    categoryList.setAttribute('aria-busy', 'false');
    sellers.setAttribute('aria-busy', 'false');
    if (event.target.type === 'checkbox') applyFilters();
    else applyTimer = setTimeout(() => applyFilters(false), 400);
  });
  numericFields.forEach((field) => field.addEventListener('blur', () => {
    if (window.matchMedia?.('(max-width: 780px)').matches ?? window.innerWidth <= 780) {
      if (field === min || field === max) commitGroup([min, max], validate, error);
      else commitGroup([ratingMin, ratingMax], updateRating, ratingError);
    } else applyFilters();
  }));
  form.addEventListener('catalog:discard', () => {
    const saved = new URLSearchParams(lastApplied);
    numericFields.forEach((field) => {
      field.value = saved.get(field.name) ?? '';
      confirmed.set(field, field.value);
    });
    form.querySelectorAll<HTMLInputElement>('input[name=category], input[name=seller]').forEach((input) => {
      input.checked = saved.getAll(input.name).includes(input.value);
    });
    updateCategories(); updateSellers(); validate(); updateRating();
  });
  form.addEventListener('reset', () => {
    clearTimeout(applyTimer);
    optionsController?.abort();
    queueMicrotask(() => {
      min.value = '';
      max.value = '';
      ratingMin.value = '';
      ratingMax.value = '';
      numericFields.forEach((field) => confirmed.set(field, ''));
      form.querySelectorAll<HTMLInputElement>('input[name=category], input[name=seller]').forEach((input) => {
        input.checked = false;
      });
      updateRating(); validate();
      applyFilters();
    });
  });
  refreshOptions(initial);

  const removal = new window.MutationObserver(() => {
    if (page.isConnected) return;
    clearTimeout(applyTimer);
    optionsController?.abort();
    removal.disconnect();
  });
  if (page.parentElement) removal.observe(page.parentElement, { childList: true });

  return (minPrice: number | null, maxPrice: number | null) => {
    priceBounds = minPrice !== null && maxPrice !== null && Number.isFinite(minPrice) && Number.isFinite(maxPrice)
      && minPrice >= 0 && maxPrice >= minPrice ? [minPrice, maxPrice] : null;
    min.placeholder = priceBounds ? String(Math.floor(minPrice! * 100) / 100) : 'От';
    max.placeholder = priceBounds ? String(Math.ceil(maxPrice! * 100) / 100) : 'До';
    validate();
  };
}
