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
// Optional signup gate. When set, a visitor must supply this exact code to create an account
// (signup or add-teammate). Empty = open signups. The code is validated here and NEVER sent to
// the browser — only a boolean "is it required" is.
const INVITE_TOKEN = process.env.INVITE_TOKEN || '';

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
// proxy handles CORS + websockets, and supplies the tenant. The PROVISIONING KEY is NEVER
// sent to the browser: provisioning runs through the /__provision namespace below, where the
// proxy attaches the key server-side.
function configJs() {
  return 'window.ORCH_CONFIG = ' +
    JSON.stringify({ apiOrigin: '', tenant: TENANT, inviteRequired: !!INVITE_TOKEN }) + ';\n';
}

// The signup / add-teammate chain runs through /__provision/<api-v1-path>. The proxy attaches
// the provisioning API key server-side, so the browser never holds it. To keep this open
// (unauthenticated) endpoint from becoming a general provisioning gateway, only the exact
// operations that chain needs are allowed — everything else 403s. Paths are the part AFTER
// /__provision (i.e. the /api/v1 sub-path), matched WITH any query string.
const PROVISION_PREFIX = '/__provision';
const PROVISION_ALLOW = [
  ['POST',   /^\/users$/],
  ['DELETE', /^\/users\/\d+$/],
  ['GET',    /^\/security_roles(?:\?.*)?$/],
  ['GET',    /^\/security_role_assignments(?:\?.*)?$/],
  ['POST',   /^\/security_role_assignments$/],
  ['DELETE', /^\/security_role_assignments\/\d+$/],
  ['POST',   /^\/teams$/],
  ['DELETE', /^\/teams\/\d+$/],
  ['POST',   /^\/teams\/\d+\/members$/]
];
const provisionAllowed = (method, subpath) =>
  PROVISION_ALLOW.some(([m, re]) => m === method && re.test(subpath));

// Forward a /__provision request to the backend with the provisioning API key attached
// server-side. Any client-sent Authorization is dropped — provisioning runs as the key,
// never as a user.
function proxyProvision(req, res) {
  const subpath = req.url.slice(PROVISION_PREFIX.length) || '/';
  if (!provisionAllowed(req.method, subpath)) {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: false, message: 'Provisioning operation not allowed' }));
    return;
  }
  // Invite gate: account creation (POST /users) requires the configured code. This is the
  // chokepoint for the whole signup / add-teammate chain — no user, no chain.
  if (INVITE_TOKEN && req.method === 'POST' && /^\/users(?:\?.*)?$/.test(subpath) &&
      req.headers['x-invite-token'] !== INVITE_TOKEN) {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: false, message: 'A valid invitation code is required to sign up.' }));
    return;
  }
  const lib = useTls ? https : http;
  const headers = Object.assign({}, req.headers, { host: backendHost, 'api-key': KEY });
  delete headers.authorization;
  delete headers['x-invite-token']; // internal to the proxy — never forward it to the backend
  const preq = lib.request(
    { host: backendHost, port: backendPort, method: req.method, path: '/api/v1' + subpath, headers, servername: backendHost },
    (pres) => { res.writeHead(pres.statusCode, pres.headers); pres.pipe(res); }
  );
  preq.on('error', (e) => { res.writeHead(502); res.end('Proxy error: ' + e.message); });
  req.pipe(preq);
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;

  if (pathname === '/config.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(configJs());
    return;
  }

  if (pathname === PROVISION_PREFIX || pathname.startsWith(PROVISION_PREFIX + '/')) { proxyProvision(req, res); return; }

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
