import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

test('static server returns 404 before headers for missing favicon and directory index', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vibe-files-'));
  mkdirSync(join(root, 'public', 'empty'), { recursive: true });
  writeFileSync(join(root, 'public', 'index.html'), 'hello');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    cwd: root, env: { ...process.env, PORT: '0' }, windowsHide: true,
  });
  try {
    const output = await Promise.race([
      once(child.stdout, 'data').then(([data]) => String(data)),
      once(child, 'error').then(([error]) => { throw error; }),
    ]);
    const port = output.match(/localhost:(\d+)/)[1];
    for (const path of ['/favicon.ico', '/empty/', '/missing.png']) {
      const response = await fetch(`http://localhost:${port}${path}`);
      assert.equal(response.status, 404);
      assert.equal(await response.text(), 'Not found');
    }
    const response = await fetch(`http://localhost:${port}/`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'hello');
  } finally {
    child.kill();
    if (child.exitCode === null) await once(child, 'exit');
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    rmSync(root, { recursive: true });
  }
});
