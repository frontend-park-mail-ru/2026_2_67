import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="app"><button data-winter-toggle></button><input type="checkbox" data-winter-toggle></div>', { url: 'http://localhost/' });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'MutationObserver']) globalThis[key] = dom.window[key];
window.matchMedia = () => ({ matches: true });
const { initWinterMode, toggleWinterMode } = await import('../public/js/components/winter-mode.ts');

test('snow setting synchronizes header and profile after SPA redraw', async () => {
  initWinterMode();
  assert.equal(document.querySelector('button').getAttribute('aria-pressed'), 'false');
  toggleWinterMode();
  assert.equal(document.querySelector('button').getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('input').checked, true);
  assert.equal(window.localStorage.getItem('vibemarket-winter-mode'), 'on');
  document.querySelector('#app').innerHTML = '<button data-winter-toggle></button><input type="checkbox" data-winter-toggle>';
  await Promise.resolve();
  assert.equal(document.querySelector('button').getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('input').checked, true);
});
