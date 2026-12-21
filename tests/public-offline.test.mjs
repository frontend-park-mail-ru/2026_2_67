import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

test('worker caches anonymous public data, excludes private reads and writes, handles cache upgrade', async () => {
  const handlers = {};
  const stores = new Map();
  let online = true;
  const messages = [];
  const caches = {
    keys: async () => [...stores.keys()],
    delete: async (key) => stores.delete(key),
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      const key = (request) => typeof request === 'string' ? request : request.url;
      return {
        addAll: async () => {},
        keys: async () => [...store.keys()],
        delete: async (request) => store.delete(key(request)),
        put: async (request, response) => store.set(key(request), response),
        match: async (request) => store.get(key(request))?.clone(),
      };
    },
  };
  const context = {
    URL, Request, Response, caches, OFFLINE_ASSETS: [], OFFLINE_VERSION: 'new',
    location: { origin: 'https://local.invalid' },
    clients: { claim: async () => {}, matchAll: async () => [{ postMessage: (msg) => messages.push(msg) }] },
    addEventListener: (type, handler) => { handlers[type] = handler; },
    fetch: async (request) => {
      assert.equal(request.credentials, 'omit');
      assert.equal(request.headers.has('Authorization'), false);
      if (!online) throw new Error('offline');
      return Response.json({ products: [{ id: 8, name: 'Tea' }] });
    },
  };
  const source = readFileSync(new URL('../public/js/service-worker.ts', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const request = (path, method = 'GET', headers = {}) => {
    let response;
    handlers.fetch({ request: new Request(`https://local.invalid${path}`, { method, headers }),
      respondWith: (promise) => { response = promise; } });
    return response;
  };
  for (const path of ['/api/v1/buyers/7/profile', '/api/v1/orders/', '/api/v1/auth/refresh', '/api/v1/notifications', '/api/v1/products/8/reviews']) {
    assert.equal(request(path), undefined);
  }
  assert.equal(request('/api/v1/products', 'POST'), undefined);
  assert.equal(request('/api/v1/products', 'GET', { Authorization: 'synthetic' }), undefined);
  for (const path of ['/api/v1/products?limit=10', '/api/v1/products/8']) assert.equal((await request(path)).status, 200);
  online = false;
  assert.equal((await request('/api/v1/products/8')).status, 200);
  assert.equal((await request('/api/v1/products/9')).status, 503);
  assert.equal(messages.length, 2);
  online = true;
  assert.equal((await request('/api/v1/products/9')).status, 200);
  stores.set('vibemarket-static-old-public', new Map());
  let activation;
  handlers.activate({ waitUntil: (promise) => { activation = promise; } });
  await activation;
  assert.equal(stores.has('vibemarket-static-old-public'), false);
  assert.equal(stores.has('vibemarket-static-new-public'), true);
});
