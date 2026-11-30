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

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'winter-toggle';
  const snowman = document.createElement('span');
  snowman.className = 'winter-toggle__snowman';
  snowman.setAttribute('aria-hidden', 'true');
  for (const part of ['body', 'head', 'hat', 'scarf']) {
    const element = document.createElement('span');
    element.className = 'winter-toggle__' + part;
    snowman.append(element);
  }
  toggle.append(snowman);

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
}
