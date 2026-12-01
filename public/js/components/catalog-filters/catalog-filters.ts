import { getCategories } from '../categories/categories.js';
import { authorizedFetch } from '../../shared/auth.js';

export function initCatalogFilters(page: HTMLElement, category: string | null, seller: string | null, query: string, initial: URLSearchParams, onApply: (filters: URLSearchParams) => void): (minPrice: number, maxPrice: number) => void {
  const form = page.querySelector<HTMLFormElement>('[data-catalog-filters]');
  const min = form?.elements.namedItem('priceMin');
  const max = form?.elements.namedItem('priceMax');
  const minRange = form?.querySelector<HTMLInputElement>('[data-price-min-range]');
  const maxRange = form?.querySelector<HTMLInputElement>('[data-price-max-range]');
  const track = form?.querySelector<HTMLElement>('.catalog-page__price-sliders');
  const error = form?.querySelector<HTMLElement>('[data-price-error]');
  const sellers = form?.querySelector<HTMLElement>('[data-sellers]');
  const toggle = form?.querySelector<HTMLButtonElement>('[data-seller-toggle]');
  const categoryList = form?.querySelector<HTMLElement>('[data-filter-categories]');
  const categoryToggle = form?.querySelector<HTMLButtonElement>('[data-category-toggle]');
  if (!form || !(min instanceof HTMLInputElement) || !(max instanceof HTMLInputElement)
    || !minRange || !maxRange || !track || !error || !sellers || !toggle || !categoryList || !categoryToggle) throw new Error('Не найдены фильтры каталога.');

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
      expanded = false;
      const rows = [...list.querySelectorAll<HTMLElement>('label')];
      const selected = rows.filter((row) => row.querySelector<HTMLInputElement>('input')?.checked);
      list.prepend(...selected);
      [...list.querySelectorAll<HTMLElement>('label')].forEach((row, index) => {
        const hidden = selected.length > 0
          ? !row.querySelector<HTMLInputElement>('input')?.checked
          : index >= visibleCount;
        row.toggleAttribute(`data-${extra}`, hidden);
        row.hidden = hidden;
      });
      button.hidden = !list.querySelector(`[data-${extra}]`);
      button.textContent = 'Показать ещё';
    };
    button.addEventListener('click', () => {
      expanded = !expanded;
      list.querySelectorAll<HTMLElement>(`[data-${extra}]`).forEach((row) => {
        row.hidden = !expanded && !row.querySelector<HTMLInputElement>('input')?.checked;
      });
      button.textContent = expanded ? 'Скрыть' : 'Показать ещё';
    });
    return update;
  }
  const updateSellers = addToggle(toggle, sellers, 'extra-seller');
  const updateCategories = addToggle(categoryToggle, categoryList, 'extra-category');

  const ratingMin = form.querySelector<HTMLInputElement>('[name="ratingMin"]');
  const ratingMax = form.querySelector<HTMLInputElement>('[name="ratingMax"]');
  const ratingMinRange = form.querySelector<HTMLInputElement>('[data-rating-min-range]');
  const ratingMaxRange = form.querySelector<HTMLInputElement>('[data-rating-max-range]');
  const ratingTrack = form.querySelector<HTMLElement>('[data-rating-track]');
  const ratingError = form.querySelector<HTMLElement>('[data-rating-error]');
  if (!ratingMin || !ratingMax || !ratingMinRange || !ratingMaxRange || !ratingTrack || !ratingError) {
    throw new Error('Не найдены фильтры рейтинга.');
  }
  ratingMin.value = initial.get('ratingMin') ?? '';
  ratingMax.value = initial.get('ratingMax') ?? '';

  const updateRating = (): boolean => {
    ratingMinRange.value = ratingMin.value || '0';
    ratingMaxRange.value = ratingMax.value || '5';
    ratingTrack.style.setProperty('--start', Number(ratingMinRange.value) / 5 * 100 + '%');
    ratingTrack.style.setProperty('--end', Number(ratingMaxRange.value) / 5 * 100 + '%');
    const invalid = !ratingMin.validity.valid || !ratingMax.validity.valid
      || Number(ratingMin.value || 0) > Number(ratingMax.value || 5);
    ratingError.textContent = invalid ? 'Укажите рейтинг от 0 до 5. Значение «От» должно быть не больше «До».' : '';
    ratingError.hidden = !invalid;
    return !invalid;
  };

  for (const [field, range] of [[ratingMin, ratingMinRange], [ratingMax, ratingMaxRange]]) {
    field.addEventListener('input', updateRating);
    range.addEventListener('input', () => {
      field.value = range.value;
      updateRating();
    });
  }
  updateRating();

  if (category) {
    addOption(categoryList, 'category', category, true);
    updateCategories();
  }
  else categoryList.textContent = 'Загрузка категорий…';
  getCategories(query).then((categories) => {
    if (!page.isConnected) return;
    if (!category) categoryList.textContent = '';
    const others = categories.filter((item) => item.category !== category);
    others.forEach((item) => addOption(categoryList, 'category', item.category,
      initial.getAll('category').includes(item.category)));
    updateCategories();
  }).catch(() => {
    if (page.isConnected && !category) categoryList.textContent = 'Не удалось загрузить категории.';
  });
  categoryList.addEventListener('change', (event) => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.checked) return;
    categoryList.querySelectorAll<HTMLInputElement>('input').forEach((input) => {
      if (input !== event.target) input.checked = false;
    });
  });

  let scaleMin = 0;
  let scaleMax = 0;
  min.value = initial.get('priceMin') ?? '';
  max.value = initial.get('priceMax') ?? '';
  const updateTrack = () => {
    const span = scaleMax - scaleMin || 1;
    track.style.setProperty('--start', `${(Number(minRange.value) - scaleMin) / span * 100}%`);
    track.style.setProperty('--end', `${(Number(maxRange.value) - scaleMin) / span * 100}%`);
  };
  const validate = (): boolean => {
    const fields = [min, max];
    let message = '';
    if (fields.some((field) => field.validity.badInput || (field.value && !Number.isFinite(Number(field.value))))) message = 'Введите корректную цену.';
    else if (fields.some((field) => field.value && Number(field.value) < 0)) message = 'Цена не может быть отрицательной.';
    else if (fields.some((field) => field.value && Number(field.value) > Number.MAX_SAFE_INTEGER / 100)) message = 'Цена слишком велика.';
    else if (fields.some((field) => field.value && !Number.isInteger(Number(field.value)))) message = 'Укажите цену в целых рублях.';
    else if (min.value && max.value && Number(min.value) > Number(max.value)) message = 'Цена «От» не может превышать цену «До».';
    error.textContent = message;
    error.hidden = !message;
    return !message;
  };
  const syncRange = (field: HTMLInputElement, range: HTMLInputElement) => {
    if (!field.value || field.validity.badInput) range.value = String(field === min ? scaleMin : scaleMax);
    else range.value = String(Math.min(scaleMax, Math.max(scaleMin, Math.round(Number(field.value)))));
    if (Number(minRange.value) > Number(maxRange.value)) range.value = field === min ? maxRange.value : minRange.value;
    updateTrack();
    validate();
  };
  for (const [field, range] of [[min, minRange], [max, maxRange]] as const) {
    field.addEventListener('input', () => syncRange(field, range));
    range.addEventListener('input', () => {
      if (range === minRange && Number(range.value) > Number(maxRange.value)) range.value = maxRange.value;
      if (range === maxRange && Number(range.value) < Number(minRange.value)) range.value = minRange.value;
      field.value = range.value;
      updateTrack();
      validate();
    });
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!validate() || !updateRating() || !form.reportValidity()) return;
    const filters = new URLSearchParams();
    if (ratingMin.value) filters.set('ratingMin', ratingMin.value);
    if (ratingMax.value) filters.set('ratingMax', ratingMax.value);
    if (min.value) filters.set('priceMin', min.value);
    if (max.value) filters.set('priceMax', max.value);
    form.querySelectorAll<HTMLInputElement>('input[name=category]:checked, input[name=seller]:checked').forEach((input) => {
      filters.append(input.name, input.value);
    });
    updateCategories();
    updateSellers();
    onApply(filters);
  });
  form.addEventListener('reset', () => {
    const filters = new URLSearchParams();
    if (category) filters.set('category', category);
    if (seller) filters.set('seller', seller);
    onApply(filters);
    queueMicrotask(() => {
      form.querySelectorAll<HTMLInputElement>('input[name=category], input[name=seller]').forEach((input) => {
        input.checked = (input.name === 'category' && input.value === category)
          || (input.name === 'seller' && input.value === seller);
      });
      updateCategories(); updateSellers();
      updateRating(); syncRange(min, minRange); syncRange(max, maxRange);
    });
  });

  if (seller) {
    addOption(sellers, 'seller', seller, true);
    updateSellers();
  }
  if (seller) sellers.addEventListener('change', (event) => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.checked) return;
    sellers.querySelectorAll<HTMLInputElement>('input').forEach((input) => {
      if (input !== event.target) input.checked = false;
    });
  });
  void (async () => {
    try {
      const found: { id: number; name: string }[] = [];
      const seenIds = new Set<number>();
      for (let offset = 0; page.isConnected; offset += 30) {
        const params = new URLSearchParams({ limit: '30', offset: String(offset) });

        if (query) params.set('query', query);
        if (category) params.set('category', category);
        const response = await authorizedFetch(`/sellers?${params}`);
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
      if (!page.isConnected) return;
      const others = found.filter((item) => item.name !== seller);
      others.forEach((item) => addOption(sellers, 'seller', item.name,
        initial.getAll('seller').includes(item.name)));
      updateSellers();
    } catch {
      if (page.isConnected && !seller) sellers.textContent = 'Не удалось загрузить продавцов.';
    }
  })();

  return (minPrice: number, maxPrice: number) => {
    if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || minPrice < 0 || maxPrice < minPrice) return;
    scaleMin = Math.floor(minPrice);
    scaleMax = Math.ceil(maxPrice);
    minRange.min = maxRange.min = String(scaleMin);
    minRange.max = maxRange.max = String(scaleMax);
    syncRange(min, minRange);
    syncRange(max, maxRange);
  };
}
