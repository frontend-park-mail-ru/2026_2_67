import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

for (const mode of ['public', 'dist']) {
  test('static server returns 404 before headers and preserves valid files (' + mode + ')', { timeout: 10000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'vibe-files-'));
    const staticRoot = join(root, mode);
    const favicon = mode === 'dist' ? 'favicon.ico' : 'images/favicon.ico';
    const cases = [
      ['/', 200, 'text/html', 'home'],
      ['/recommendations', 200, 'text/html', 'home'],
      ['/sample.js', 200, 'text/javascript', 'export {};'],
      ['/sample.css', 200, 'text/css', 'body {}'],
      ['/docs/', 200, 'text/html', 'docs'],
      ['/favicon.ico', 404, null, 'Not found'],
      ['/empty/', 404, null, 'Not found'],
      ['/nested/', 404, null, 'Not found'],
      ['/missing.js', 404, null, 'Not found'],
    ];
    let child;
    let exited;
    try {
      for (const dir of ['empty', 'nested/index.html', 'docs', 'images']) {
        mkdirSync(join(staticRoot, dir), { recursive: true });
      }
      writeFileSync(join(staticRoot, 'index.html'), 'home');
      writeFileSync(join(staticRoot, 'docs/index.html'), 'docs');
      writeFileSync(join(staticRoot, 'sample.js'), 'export {};');
      writeFileSync(join(staticRoot, 'sample.css'), 'body {}');
      const args = [fileURLToPath(new URL('../server.js', import.meta.url))];
      if (mode === 'dist') args.push('--dist');
      child = spawn(process.execPath, args, {
        cwd: root, env: { ...process.env, PORT: '0' }, windowsHide: true,
      });
      exited = once(child, 'close');
      const lines = createInterface({ input: child.stdout });
      const base = await Promise.race([
        once(lines, 'line').then(([line]) => {
          assert.match(line, /http:\/\/localhost:[1-9]\d*$/);
          return line.match(/http:\/\/localhost:\d+$/)[0];
        }),
        exited.then(([code]) => { throw new Error('Server exited: ' + code); }),
      ]);
      for (const [path, status, contentType, body] of cases) {
        const response = await fetch(base + path, { signal: AbortSignal.timeout(2000) });
        assert.equal(response.status, status, path);
        if (contentType) assert.equal(response.headers.get('content-type').split(';')[0], contentType);
        assert.equal(await response.text(), body, path);
      }
      writeFileSync(join(staticRoot, favicon), 'icon');
      const response = await fetch(base + '/favicon.ico', { signal: AbortSignal.timeout(2000) });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'image/x-icon');
      assert.equal(await response.text(), 'icon');
    } finally {
      if (child) {
        child.kill();
        await exited.catch(() => {});
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
}
