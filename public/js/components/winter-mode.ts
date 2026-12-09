/** Подключает снег один раз на всю вкладку, включая переходы между страницами. */
let setWinterMode: (() => void) | null = null;

export function toggleWinterMode(): void {
  setWinterMode?.();
}

export function initWinterMode(): void {
  const storageKey = 'vibemarket-winter-mode';
  let enabled = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved !== null) enabled = saved === 'on';
  } catch {
    // Режим работает и при недоступном хранилище.
  }

  const snow = document.createElement('div');
  snow.className = 'winter-snow';
  snow.setAttribute('aria-hidden', 'true');

  for (let index = 0; index < 32; index += 1) {
    const flake = document.createElement('span');
    flake.className = 'winter-snow__flake';
    flake.textContent = '❄';
    flake.style.left = Math.random() * 100 + '%';
    flake.style.fontSize = 10 + Math.random() * 12 + 'px';
    flake.style.animationDuration = 10 + Math.random() * 12 + 's';
    flake.style.animationDelay = -Math.random() * 22 + 's';
    snow.append(flake);
  }

  function update(): void {
    snow.classList.toggle('winter-snow--off', !enabled);
    snow.classList.toggle('winter-snow--paused', document.hidden);
    document.querySelectorAll<HTMLElement>('[data-winter-toggle]').forEach((toggle) => {
      toggle.setAttribute('aria-pressed', String(enabled));
      toggle.setAttribute('aria-label', enabled ? 'Выключить снегопад' : 'Включить снегопад');
      if (toggle instanceof HTMLInputElement) toggle.checked = enabled;
    });
  }

  setWinterMode = () => {
    enabled = !enabled;
    update();
    try {
      window.localStorage.setItem(storageKey, enabled ? 'on' : 'off');
    } catch {
      // Выбор сохраняется в текущей вкладке.
    }
  };

  update();
  document.addEventListener('visibilitychange', update);
  document.body.append(snow);
  const app = document.getElementById('app');
  if (app) {
    const observer = new MutationObserver(update);
    observer.observe(app, { childList: true });
  }
}
