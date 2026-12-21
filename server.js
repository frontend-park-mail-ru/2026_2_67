import { createReadStream, statSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { log } from 'node:console';
import process from 'node:process';
import { pipeline } from 'node:stream';

const staticRoot = process.argv.includes('--dist') ? 'dist' : 'public';
const publicDirectory = resolve(staticRoot);
const faviconPath = resolve(publicDirectory, staticRoot === 'dist' ? 'favicon.ico' : 'images/favicon.ico');
const backendUrl = 'http://localhost:8080';
const onlineConfUrl = process.env.ONLINECONF_URL || 'http://localhost:8025';
const frontendRoutes = new Set(['/', '/login', '/signup', '/profile', '/cart', '/checkout', '/orders', '/promocodes', '/recommendations']);
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.hbs': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function sendFile(response, filePath, contentType) {
  try {
    if (!statSync(filePath).isFile()) {
      response.writeHead(404).end('Not found');
      return;
    }
  } catch {
    response.writeHead(404).end('Not found');
    return;
  }

  const stream = createReadStream(filePath);
  response.once('close', () => stream.destroy());
  stream.once('error', () => {
    if (response.destroyed) return;
    if (response.headersSent) response.destroy();
    else response.writeHead(404).end('Not found');
  });
  stream.once('open', () => {
    if (response.destroyed) {
      stream.destroy();
      return;
    }
    response.writeHead(200, { 'Content-Type': contentType });
    pipeline(stream, response, () => {});
  });
}

const server = createServer((request, response) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  } catch {
    response.writeHead(400).end('Bad request');
    return;
  }

  if (pathname.startsWith('/api/') || pathname.startsWith('/media/')) {
    const isOnlineConf = pathname === '/api/v1/onlineconf' || pathname.startsWith('/api/v1/onlineconf/');
    let target = backendUrl;
    if (isOnlineConf) {
      target = onlineConfUrl;
    } else if (pathname.startsWith('/media/')) {
      target = 'http://localhost:8090';
    }
    const upstreamUrl = new URL(request.url, target);
    const proxyRequest = httpRequest(upstreamUrl, {
      method: request.method,
      headers: {
        ...request.headers,
        host: upstreamUrl.host,
      },
    }, (proxyResponse) => {
      if (response.destroyed) {
        proxyResponse.resume();
        return;
      }
      response.writeHead(proxyResponse.statusCode || 500, proxyResponse.headers);
      pipeline(proxyResponse, response, (error) => {
        if (error && !response.headersSent) {
          response.writeHead(502).end('Bad gateway');
        }
      });
    });

    proxyRequest.on('error', () => {
      if (response.destroyed) return;
      response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Backend unavailable');
    });

    response.once('close', () => {
      if (!response.writableFinished) proxyRequest.destroy();
    });
    request.pipe(proxyRequest);
    return;
  }

  if (pathname === '/favicon.ico') {
    sendFile(response, faviconPath, 'image/x-icon');
    return;
  }

  if (pathname === '/admin' || pathname === '/admin/') {
    response.writeHead(302, { Location: '/onlineconf/' }).end();
    return;
  }

  const requestedPath = (pathname === '/onlineconf' || pathname.startsWith('/onlineconf/')) && !pathname.includes('.') ? 'onlineconf/index.html'
    : frontendRoutes.has(pathname) || /^\/products\/(?:0|[1-9]\d*)(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(pathname) ? 'index.html' : pathname.replace(/^\/+/, '');
  let filePath = resolve(publicDirectory, requestedPath);
  if (filePath !== publicDirectory && !filePath.startsWith(`${publicDirectory}${sep}`)) {
    response.writeHead(403).end('Forbidden');
    return;
  }

  try {
    if (statSync(filePath).isDirectory()) {
      filePath = resolve(filePath, 'index.html');
    }
    sendFile(response, filePath, contentTypes[extname(filePath).toLowerCase()] || 'application/octet-stream');
  } catch {
    response.writeHead(404).end('Not found');
  }
});

const port = Number(process.env.PORT || 8081);
server.listen(port, () => {
  log(`Frontend (${staticRoot}): http://localhost:${server.address().port}`);
});
