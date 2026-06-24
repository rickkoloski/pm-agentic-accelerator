#!/usr/bin/env node
'use strict';

/*
 * Agentic Startup Accelerator — standalone portal server.
 *
 * A zero-dependency static file server + API/WebSocket proxy. Run it next to index.html and
 * it will:
 *   1. serve the SPA (index.html + assets) on http://localhost:PORT
 *   2. proxy every /api, /cable, /rails request to your DSiloed backend
 *
 * Because the browser only ever talks to THIS server (same origin), there are no CORS issues
 * and WebSockets (live run updates) work out of the box. The proxy also injects the browser
 * config at /config.js, so you only configure things in ONE place: the env vars below.
 *
 * Usage:
 *   npm start
 *   BACKEND=https://www.dsiloed.com TENANT=portablemind PROVISIONING_KEY=xxxx PORT=8080 npm start
 */

const http  = require('http');
const https = require('https');
const net   = require('net');
const tls   = require('tls');
const fs    = require('fs');
const path  = require('path');
const { URL } = require('url');

// ---- configuration ----
// Set these via environment variables (see README), or just edit the defaults below.
const PORT    = Number(process.env.PORT || 8080);
const BACKEND = (process.env.BACKEND || 'https://dev.dsiloed.com').replace(/\/$/, '');  // API origin to proxy to
const TENANT  = process.env.TENANT || 'harmoniq';                                       // tenant slug
const KEY     = process.env.PROVISIONING_KEY || 'orch-demo-key';                        // provisioning API key (demo)

const backendUrl  = new URL(BACKEND);
const useTls      = backendUrl.protocol === 'https:';
const backendHost = backendUrl.hostname;
const backendPort = Number(backendUrl.port || (useTls ? 443 : 80));

// Paths forwarded to the backend; everything else is served from disk.
const PROXY_PREFIXES = ['/api', '/cable', '/rails', '/healthy', '/up'];
const isProxied = (p) => PROXY_PREFIXES.some(pre => p === pre || p.startsWith(pre + '/'));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',   '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json'
};

// Browser config injected at /config.js — points the SPA at THIS server (same-origin) so the
// proxy handles CORS + websockets, and supplies the tenant + provisioning key.
function configJs() {
  return 'window.ORCH_CONFIG = ' + JSON.stringify({ apiOrigin: '', tenant: TENANT, key: KEY }) + ';\n';
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;

  if (pathname === '/config.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(configJs());
    return;
  }

  if (isProxied(pathname)) { proxyHttp(req, res); return; }

  // static file (with index.html fallback)
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(__dirname, safe);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      fs.readFile(path.join(__dirname, 'index.html'), (e2, idx) => {
        if (e2) { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(idx);
      });
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
});

const REDIRECT_CODES = [301, 302, 303, 307, 308];

function proxyHttp(req, res) {
  const lib = useTls ? https : http;
  const headers = Object.assign({}, req.headers, { host: backendHost });
  const preq = lib.request(
    { host: backendHost, port: backendPort, method: req.method, path: req.url, headers, servername: backendHost },
    (pres) => {
      const loc = pres.headers.location;
      if (REDIRECT_CODES.includes(pres.statusCode) && loc) {
        let locUrl = null;
        try { locUrl = new URL(loc, `${backendUrl.protocol}//${backendHost}:${backendPort}`); } catch (_) { /* ignore */ }
        // A redirect to a DIFFERENT host (e.g. a cloud-storage signed URL for an artifact
        // download) can't be followed by the browser cross-origin — the storage host sends
        // no CORS headers. Follow it here and stream the bytes back so the page only ever
        // sees a same-origin response. Same-host redirects pass through (the browser re-asks
        // via this proxy).
        if (locUrl && locUrl.hostname !== backendHost) { pres.resume(); streamRemote(locUrl, res, 0); return; }
      }
      res.writeHead(pres.statusCode, pres.headers);
      pres.pipe(res);
    }
  );
  preq.on('error', (e) => { res.writeHead(502); res.end('Proxy error: ' + e.message); });
  req.pipe(preq);
}

// Follow a cross-origin redirect (e.g. cloud storage) server-side and stream the file back
// to the browser as a same-origin response — no auth header forwarded to the storage host.
function streamRemote(url, res, hops) {
  if (hops > 3) { res.writeHead(508); res.end('Too many redirects'); return; }
  const lib = url.protocol === 'https:' ? https : http;
  const greq = lib.request(
    { host: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 80),
      method: 'GET', path: url.pathname + url.search, headers: { host: url.hostname }, servername: url.hostname },
    (gres) => {
      if (REDIRECT_CODES.includes(gres.statusCode) && gres.headers.location) {
        gres.resume();
        let next = null;
        try { next = new URL(gres.headers.location, url); } catch (_) { /* ignore */ }
        if (next) { streamRemote(next, res, hops + 1); return; }
      }
      const h = {};
      for (const k of ['content-type', 'content-length', 'content-disposition', 'cache-control', 'etag', 'last-modified']) {
        if (gres.headers[k]) h[k] = gres.headers[k];
      }
      res.writeHead(gres.statusCode, h);
      gres.pipe(res);
    }
  );
  greq.on('error', (e) => { res.writeHead(502); res.end('Proxy error: ' + e.message); });
  greq.end();
}

// Proxy WebSocket upgrades (/cable) by piping raw sockets to the backend.
server.on('upgrade', (req, socket) => {
  const upstream = useTls
    ? tls.connect({ host: backendHost, port: backendPort, servername: backendHost })
    : net.connect(backendPort, backendHost);

  const onReady = () => {
    const headers = Object.assign({}, req.headers, { host: backendHost });
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (const [k, v] of Object.entries(headers)) {
      for (const vv of (Array.isArray(v) ? v : [v])) raw += `${k}: ${vv}\r\n`;
    }
    raw += '\r\n';
    upstream.write(raw);
    upstream.pipe(socket);
    socket.pipe(upstream);
  };

  upstream.on(useTls ? 'secureConnect' : 'connect', onReady);
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.listen(PORT, () => {
  console.log('\n  Agentic Startup Accelerator — standalone portal');
  console.log(`  ▸ Serving on    http://localhost:${PORT}`);
  console.log(`  ▸ Proxying API  → ${BACKEND}   (tenant: ${TENANT})`);
  console.log('  ▸ Open the URL above in your browser. Ctrl+C to stop.\n');
});
