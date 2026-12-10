// ReChord on the web: serves the player (../www) and makes, for the page, the
// requests a browser extension would otherwise make or rewrite
// (POST /__rechord/fetch, see src/proxyFetch.ts).
//
//   node server/server.mjs          (PORT, default 10000)
//
// Only the hosts in allowed-hosts.json are fetched (YouTube, googlevideo,
// Spotify and the lyric providers), and only for this site's own pages.
// Cookies: none of its own. A signed-in request carries the user's sign-in
// from their browser (src/cookieJar.ts), only to YouTube or Spotify; the
// server passes it on and keeps nothing.

import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url));
const WWW = normalize(join(here, '..', 'www'));
const PORT = Number(process.env.PORT) || 10000;
const allowed = JSON.parse(readFileSync(join(here, 'allowed-hosts.json'), 'utf8'));
// RECHORD_EXTRA_HOSTS (comma-separated): more hosts to fetch, e.g. a Listen Together server's.
const allowedHosts = new Set([...allowed.hosts, ...(process.env.RECHORD_EXTRA_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean)]);

const MAX_BODY = 8 * 1024 * 1024;
const METHODS = new Set(['GET', 'POST', 'HEAD']);
/** Headers the page may not choose for the server's request. */
const BLOCKED_REQUEST_HEADERS = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding', 'keep-alive', 'upgrade', 'te', 'trailer']);
/** Headers of the upstream answer the page doesn't get: Node already decoded the body, and there are no cookies here. */
const DROPPED_RESPONSE_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie', 'alt-svc', 'strict-transport-security']);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt', '.map', '.wasm']);
const gzipCache = new Map();

/** The only sites a Cookie header goes to: the ones the user can sign in to. */
function cookiesAllowed(hostname) {
  return (allowed.signIn ?? []).some((s) => hostname === s || hostname.endsWith(`.${s}`));
}

function hostAllowed(hostname) {
  return allowedHosts.has(hostname) || allowed.suffixes.some((s) => hostname === s || hostname.endsWith(`.${s}`));
}

function fail(res, status, message) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(message);
}

/** Only this site's own pages may use the fetch endpoint (a browser says where a request comes from). */
function fromOwnPage(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return false;
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    try {
      if (new URL(origin).host !== req.headers.host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return size ? Buffer.concat(chunks) : undefined;
}

async function proxy(req, res) {
  if (!fromOwnPage(req)) return fail(res, 403, 'Only ReChord’s own pages can use this.');
  let target;
  try {
    target = new URL(String(req.headers['x-rc-url'] ?? ''));
  } catch {
    return fail(res, 400, 'Missing or invalid X-RC-URL');
  }
  if (target.protocol !== 'https:' || !hostAllowed(target.hostname)) return fail(res, 403, `Not a host this server fetches: ${target.hostname}`);
  const method = String(req.headers['x-rc-method'] ?? 'GET').toUpperCase();
  if (!METHODS.has(method)) return fail(res, 405, `Method ${method} isn't allowed`);

  const headers = {};
  try {
    const given = JSON.parse(decodeURIComponent(String(req.headers['x-rc-headers'] ?? '%7B%7D')));
    for (const [key, value] of Object.entries(given)) {
      if (typeof value === 'string' && !BLOCKED_REQUEST_HEADERS.has(key.toLowerCase())) headers[key] = value;
    }
  } catch {
    return fail(res, 400, 'Invalid X-RC-Headers');
  }

  // A redirect elsewhere must not take the sign-in along: kept aside, and only sent to sign-in sites.
  const cookie = Object.entries(headers).find(([key]) => key.toLowerCase() === 'cookie')?.[1];
  for (const key of Object.keys(headers)) if (key.toLowerCase() === 'cookie') delete headers[key];

  let body;
  try {
    body = method === 'POST' ? await readBody(req) : undefined;
  } catch (error) {
    return fail(res, error.status ?? 400, error.message);
  }

  // The page went away (a skipped track, a seek): stop the upstream request too.
  const abort = new AbortController();
  res.on('close', () => abort.abort());

  if (process.env.RECHORD_LOG) console.log(`→ ${method} ${target.host}${target.pathname.slice(0, 60)} origin=${headers.origin ?? headers.Origin ?? '-'} cookie=${cookie ? cookie.slice(0, 40) : 'no'} auth=${(headers.authorization ?? headers.Authorization ?? '-').slice(0, 20)} body=${body?.length ?? 0}`);
  // Redirects are followed here, one hop at a time, and only to hosts on the list.
  let upstream;
  let url = target;
  let currentMethod = method;
  let currentBody = body;
  try {
    for (let hop = 0; ; hop++) {
      const hopHeaders = cookie && cookiesAllowed(url.hostname) ? { ...headers, Cookie: cookie } : headers;
      upstream = await fetch(url, { method: currentMethod, headers: hopHeaders, body: currentBody, redirect: 'manual', signal: abort.signal });
      const location = upstream.headers.get('location');
      if (upstream.status < 300 || upstream.status > 399 || !location) break;
      upstream.body?.cancel().catch(() => {});
      if (hop >= 5) return fail(res, 502, 'Too many redirects');
      url = new URL(location, url);
      if (url.protocol !== 'https:' || !hostAllowed(url.hostname)) return fail(res, 403, `Redirected to a host this server doesn't fetch: ${url.hostname}`);
      if (upstream.status === 303 || ((upstream.status === 301 || upstream.status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
    }
  } catch (error) {
    if (abort.signal.aborted) return;
    return fail(res, 502, `Upstream request failed: ${error.cause?.code ?? error.message}`);
  }

  const pass = [];
  upstream.headers.forEach((value, key) => {
    if (!DROPPED_RESPONSE_HEADERS.has(key.toLowerCase())) pass.push([key, value]);
  });
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-RC-Status': String(upstream.status),
    'X-RC-Final-URL': url.href,
    'X-RC-Headers': encodeURIComponent(JSON.stringify(pass)),
    // Google refreshes its sign-in cookies as they're used: the page keeps the new values.
    ...(cookie && cookiesAllowed(url.hostname) && upstream.headers.getSetCookie().length
      ? { 'X-RC-Set-Cookie': encodeURIComponent(JSON.stringify(upstream.headers.getSetCookie())) }
      : {}),
  });
  if (!upstream.body || method === 'HEAD') return res.end();
  Readable.fromWeb(upstream.body)
    .on('error', () => res.destroy())
    .pipe(res);
}

function serveStatic(req, res) {
  const { pathname } = new URL(req.url, 'http://local');
  let file = normalize(join(WWW, decodeURIComponent(pathname)));
  if (!file.startsWith(WWW)) return fail(res, 400, 'Bad path');
  let isFile = existsSync(file) && statSync(file).isFile();
  // The player is a single-page app: any path that isn't a file is index.html.
  if (!isFile) {
    if (extname(pathname) && !pathname.endsWith('.html')) return fail(res, 404, 'Not found');
    file = join(WWW, 'index.html');
    isFile = true;
  }
  const ext = extname(file).toLowerCase();
  const headers = {
    'Content-Type': TYPES[ext] ?? 'application/octet-stream',
    // Hashed build files never change; the page itself always comes fresh.
    'Cache-Control': file.startsWith(join(WWW, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  if (COMPRESSIBLE.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    let gz = gzipCache.get(file);
    if (!gz) {
      gz = gzipSync(readFileSync(file));
      gzipCache.set(file, gz);
    }
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length, Vary: 'Accept-Encoding' });
    return res.end(req.method === 'HEAD' ? undefined : gz);
  }
  res.writeHead(200, { ...headers, 'Content-Length': statSync(file).size });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

createServer((req, res) => {
  const path = req.url?.split('?')[0] ?? '/';
  if (path === '/__rechord/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    return res.end('ok');
  }
  if (path === '/__rechord/fetch') {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');
    return void proxy(req, res).catch((error) => fail(res, 500, String(error?.message ?? error)));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed');
  serveStatic(req, res);
}).listen(PORT, () => console.log(`ReChord on http://localhost:${PORT}`));
