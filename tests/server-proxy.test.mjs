import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

test('proxy forwards a complete response and closes upstream when the client leaves', async () => {
  const requestReceived = Promise.withResolvers();
  const upstreamClosed = Promise.withResolvers();
  const upstream = createServer((incoming, response) => {
    let body = '';
    incoming.setEncoding('utf8');
    incoming.on('data', (chunk) => { body += chunk; });
    incoming.on('end', () => {
      if (incoming.url.endsWith('/slow')) {
        response.once('close', upstreamClosed.resolve);
        requestReceived.resolve(body);
      } else {
        response.writeHead(201, { 'Content-Type': 'text/plain' });
        response.end('received ' + body);
      }
    });
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');

  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: { ...process.env, PORT: '0', ONLINECONF_URL: 'http://127.0.0.1:' + upstream.address().port },
    windowsHide: true,
  });
  const exited = once(child, 'close');
  let client;
  try {
    const lines = createInterface({ input: child.stdout });
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(3000) });
    const base = line.match(/http:\/\/localhost:\d+$/)[0] + '/api/v1/onlineconf';
    const normal = await fetch(base + '/normal', {
      method: 'POST', body: 'normal', signal: AbortSignal.timeout(3000),
    });
    assert.equal(normal.status, 201);
    assert.equal(await normal.text(), 'received normal');

    client = request(base + '/slow', { method: 'POST' });
    client.on('error', () => {});
    client.end('already sent');
    await waitFor(requestReceived.promise, 'upstream did not receive the request body');
    assert.equal(await requestReceived.promise, 'already sent');
    client.destroy();
    await waitFor(upstreamClosed.promise, 'the proxy kept the upstream response open');
  } finally {
    client?.destroy();
    child.kill();
    upstream.close();
    upstream.closeAllConnections();
    await exited.catch(() => {});
  }
});

async function waitFor(promise, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 2500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
