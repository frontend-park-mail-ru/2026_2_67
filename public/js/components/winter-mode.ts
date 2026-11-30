/** Подключает снег один раз на всю вкладку, включая переходы между страницами. */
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

  for (let index = 0; index < 16; index += 1) {
    const flake = document.createElement('span');
    flake.className = 'winter-snow__flake';
    flake.textContent = '❄';
    flake.style.left = Math.random() * 100 + '%';
    flake.style.fontSize = 10 + Math.random() * 12 + 'px';
    flake.style.animationDuration = 10 + Math.random() * 12 + 's';
    flake.style.animationDelay = -Math.random() * 22 + 's';
    snow.append(flake);
  }

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'winter-toggle';
  toggle.textContent = '❄';

  function update(): void {
    snow.hidden = !enabled;
    toggle.setAttribute('aria-pressed', String(enabled));
    const label = enabled ? 'Выключить зимний режим' : 'Включить зимний режим';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  }

  toggle.addEventListener('click', () => {
    enabled = !enabled;
    update();
    try {
      window.localStorage.setItem(storageKey, enabled ? 'on' : 'off');
    } catch {
      // Выбор сохраняется в текущей вкладке.
    }
  });

  update();
  document.body.append(snow, toggle);
  document.addEventListener('visibilitychange', () => {
    snow.style.animationPlayState = document.hidden ? 'paused' : 'running';
    snow.querySelectorAll<HTMLElement>('.winter-snow__flake').forEach((flake) => {
      flake.style.animationPlayState = document.hidden ? 'paused' : 'running';
    });
  });

  const mobileScreen = window.matchMedia('(max-width: 900px)');
  function placeToggle(): void {
    const navigation = document.querySelector('.site-header__nav');
    if (mobileScreen.matches && navigation) {
      navigation.append(toggle);
    } else {
      document.body.append(toggle);
    }
  }

  mobileScreen.addEventListener('change', placeToggle);
  const app = document.getElementById('app');
  if (app) {
    const observer = new MutationObserver(placeToggle);
    observer.observe(app, { childList: true });
  }
  placeToggle();
}
