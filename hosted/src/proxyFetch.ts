import { applySetCookie, cookieHeaderFor } from './cookieJar';
import { applyRequestRules, hasMatchingRule, type RequestContext } from './dnr';

/**
 * The requests a browser extension would have changed, sent through this
 * site's own server instead (server/server.mjs, POST /__rechord/fetch).
 *
 * In a browser with the ReChord extension, its declarativeNetRequest rules
 * give the page's requests to YouTube the Origin and Referer YouTube wants,
 * and their answers the CORS headers the page needs. Without the extension,
 * those requests go to the server, which makes them with the same headers
 * (dnr.ts applies the extension's rules) and streams the answers back from
 * the page's own origin. Everything else (artwork, other APIs) still goes
 * straight from the browser, exactly as with the extension.
 *
 * Shaka, YouTube.js and googlevideo's SABR adapter all fetch through
 * `window.fetch`, which this replaces before any of them loads.
 */

export const PROXY_PATH = '/__rechord/fetch';

/** What the desktop app sends (its requests were measured with a Chrome agent). */
const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);

const pageFetch = window.fetch.bind(window);

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

async function proxied(input: RequestInfo | URL, init: RequestInit | undefined, context: RequestContext): Promise<Response> {
  const request = input instanceof Request ? input : null;
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  const signal = init?.signal ?? request?.signal ?? null;
  if (signal?.aborted) throw abortError(signal);

  // A free-standing Headers object may hold Origin and Referer; a Request's may not.
  const headers = new Headers(request?.headers);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));

  let body: ArrayBuffer | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const source = init?.body !== undefined ? init.body : request ? await request.clone().arrayBuffer() : null;
    if (source != null) {
      // A throwaway Request does the browser's body handling: bytes, and the default Content-Type.
      const probe = new Request('https://body.invalid/', { method: 'POST', body: source as BodyInit, duplex: 'half' } as RequestInit);
      const type = probe.headers.get('content-type');
      if (type && !headers.has('content-type')) headers.set('content-type', type);
      body = await probe.arrayBuffer();
    }
  }

  applyRequestRules(context, headers);
  // The bridge's signed-in requests (`credentials: 'include'`): the pasted sign-in, as the browser would attach it.
  const host = new URL(context.url).hostname;
  const credentialed = context.own && (init?.credentials ?? request?.credentials) === 'include';
  if (credentialed) {
    const jar = cookieHeaderFor(host);
    if (jar) headers.set('Cookie', headers.has('cookie') ? `${headers.get('cookie')}; ${jar}` : jar);
  }
  // Only the bridge's own requests may carry cookies (a rule sets Spotify's); the page's never do.
  if (!context.own) headers.delete('cookie');
  if (!headers.has('user-agent')) headers.set('User-Agent', CHROME_USER_AGENT);
  if (!headers.has('accept-language')) headers.set('Accept-Language', navigator.languages?.join(',') || 'en-US,en');
  if (!headers.has('accept')) headers.set('Accept', '*/*');

  const plain: Record<string, string> = {};
  headers.forEach((value, key) => (plain[key] = value));

  const answer = await pageFetch(PROXY_PATH, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-RC-URL': context.url,
      'X-RC-Method': method,
      'X-RC-Headers': encodeURIComponent(JSON.stringify(plain)),
    },
    ...(body !== undefined && { body }),
    ...(signal && { signal }),
    cache: 'no-store',
  });

  const status = Number(answer.headers.get('X-RC-Status'));
  if (!status) {
    // The server itself refused (a host it doesn't serve) or isn't reachable: a network error, as fetch reports one.
    throw new TypeError(`ReChord server: ${answer.status} ${(await answer.text().catch(() => '')).slice(0, 200)}`);
  }
  const responseHeaders = new Headers();
  try {
    for (const [key, value] of JSON.parse(decodeURIComponent(answer.headers.get('X-RC-Headers') ?? '%7B%7D')) as [string, string][]) {
      responseHeaders.append(key, value);
    }
  } catch {
    // No headers: the body still stands.
  }
  const nullBody = NULL_BODY_STATUS.has(status) || method === 'HEAD';
  const response = new Response(nullBody ? null : answer.body, {
    status: status >= 200 && status <= 599 ? status : 502,
    headers: responseHeaders,
  });
  const setCookies = answer.headers.get('X-RC-Set-Cookie');
  if (setCookies && headers.has('cookie')) {
    try {
      applySetCookie(host, JSON.parse(decodeURIComponent(setCookies)) as string[]);
    } catch {
      // A refresh missed; the session it came with still works for now.
    }
  }
  const finalUrl = answer.headers.get('X-RC-Final-URL') || context.url;
  Object.defineProperty(response, 'url', { value: finalUrl });
  Object.defineProperty(response, 'redirected', { value: finalUrl !== context.url });
  return response;
}

function contextFor(url: URL, own: boolean): RequestContext {
  return { url: url.href, resourceType: 'xmlhttprequest', own, initiator: own ? null : location.hostname };
}

/** The page's fetch: through the server when an extension rule covers the request, straight otherwise. */
export function patchedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  let url: URL;
  try {
    url = new URL(input instanceof Request ? input.url : String(input), location.href);
  } catch {
    return pageFetch(input, init);
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin === location.origin) return pageFetch(input, init);
  const context = contextFor(url, false);
  return hasMatchingRule(context) ? proxied(input, init, context) : pageFetch(input, init);
}

/**
 * The bridge's own fetch (the extension's lib code): always through the
 * server, as the extension's requests never face CORS; `tabIds: [-1]` rules
 * apply, the page's don't.
 */
export function ownFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  return proxied(input, init, contextFor(url, true));
}

export function installProxyFetch(): void {
  window.fetch = patchedFetch as typeof window.fetch;
}
