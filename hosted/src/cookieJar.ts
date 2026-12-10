/**
 * The sign-in cookies the user pasted (connectDialog.ts), kept in this
 * browser's localStorage and nowhere else. They stand in for the browser's
 * own cookie jar, which the extension reads in a browser that has it:
 * browserShim.ts serves `browser.cookies` from here, and proxyFetch.ts sends
 * them, as a Cookie header, with the bridge's own credentialed requests to
 * their site. The server passes them on and keeps nothing.
 *
 * Google refreshes some of its cookies as they're used; the replacements come
 * back from the server (X-RC-Set-Cookie) and are kept here (applySetCookie).
 */

export interface JarCookie {
  name: string;
  value: string;
  /** Without a leading dot: the cookie goes to this host and its subdomains. */
  domain: string;
}

type Listener = (info: { cookie: Browser.cookies.Cookie; removed: boolean; cause: string }) => void;

const KEY = 'rechord.cookies';
const listeners = new Set<Listener>();

function load(): JarCookie[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '[]') as JarCookie[];
    return Array.isArray(parsed) ? parsed.filter((c) => c && typeof c.name === 'string' && typeof c.value === 'string') : [];
  } catch {
    return [];
  }
}

function store(list: JarCookie[]): void {
  localStorage.setItem(KEY, JSON.stringify(list));
}

function domainMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** As `browser.cookies` describes one. */
export function asBrowserCookie(cookie: JarCookie): Browser.cookies.Cookie {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: `.${cookie.domain}`,
    path: '/',
    secure: true,
    httpOnly: true,
    hostOnly: false,
    session: false,
    sameSite: 'no_restriction',
    storeId: '0',
  } as Browser.cookies.Cookie;
}

function notify(cookie: JarCookie, removed: boolean): void {
  for (const listener of listeners) {
    try {
      listener({ cookie: asBrowserCookie(cookie), removed, cause: removed ? 'explicit' : 'explicit' });
    } catch (error) {
      console.warn('ReChord: cookie listener failed', error);
    }
  }
}

export function onCookieChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The cookies a request to [host] carries. */
export function cookiesFor(host: string): JarCookie[] {
  return load().filter((c) => domainMatches(host, c.domain));
}

export function cookieHeaderFor(host: string): string | null {
  const list = cookiesFor(host);
  return list.length ? list.map((c) => `${c.name}=${c.value}`).join('; ') : null;
}

export function getCookie(url: string, name: string): JarCookie | null {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  return cookiesFor(host).find((c) => c.name === name) ?? null;
}

export function getAllCookies(filter: { url?: string; domain?: string; name?: string }): JarCookie[] {
  let list = load();
  if (filter.url) {
    try {
      const host = new URL(filter.url).hostname;
      list = list.filter((c) => domainMatches(host, c.domain));
    } catch {
      return [];
    }
  }
  if (filter.domain) {
    const domain = filter.domain.replace(/^\./, '');
    list = list.filter((c) => domainMatches(c.domain, domain));
  }
  if (filter.name) list = list.filter((c) => c.name === filter.name);
  return list;
}

/** Replaces every cookie of [domain] with [cookies] (a new sign-in), telling the listeners. */
export function replaceDomain(domain: string, cookies: { name: string; value: string }[]): void {
  const all = load();
  const removed = all.filter((c) => c.domain === domain);
  const added = cookies.map((c) => ({ name: c.name, value: c.value, domain }));
  store([...all.filter((c) => c.domain !== domain), ...added]);
  for (const cookie of removed) notify(cookie, true);
  for (const cookie of added) notify(cookie, false);
}

export function hasDomain(domain: string): boolean {
  return load().some((c) => c.domain === domain);
}

/**
 * The Set-Cookie answers to a credentialed request to [host]: a new value for
 * a cookie the jar already holds for that site replaces it; an expired one
 * removes it. Cookies the user didn't give aren't added.
 */
export function applySetCookie(host: string, setCookies: string[]): void {
  if (!setCookies.length) return;
  const all = load();
  let changed = false;
  for (const line of setCookies) {
    const [pair, ...attributes] = line.split(';');
    const eq = pair?.indexOf('=') ?? -1;
    if (!pair || eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    let domain = host;
    let expired = false;
    for (const attribute of attributes) {
      const [key, raw = ''] = attribute.split('=');
      const k = key?.trim().toLowerCase();
      const v = raw.trim();
      if (k === 'domain' && v) domain = v.replace(/^\./, '').toLowerCase();
      if (k === 'max-age' && Number(v) <= 0) expired = true;
      if (k === 'expires' && Date.parse(v) < Date.now()) expired = true;
    }
    const index = all.findIndex((c) => c.name === name && (domainMatches(domain, c.domain) || domainMatches(c.domain, domain)));
    if (index < 0) continue;
    const existing = all[index]!;
    if (expired) {
      all.splice(index, 1);
      changed = true;
    } else if (existing.value !== value) {
      all[index] = { ...existing, value };
      changed = true;
    }
  }
  if (changed) store(all);
}

/**
 * What the user pasted, in any of the shapes cookies are usually copied in:
 * - a Cookie header (`a=1; b=2`, with or without `Cookie:` in front),
 * - a Netscape cookies.txt file (the "Get cookies.txt" extensions),
 * - a JSON export (an array of `{ name, value, domain }`, as cookie-editor extensions write),
 * - for a single cookie ([single]), just its value.
 */
export function parseCookieInput(text: string, site: string, single?: string): { name: string; value: string }[] {
  const input = text.trim();
  if (!input) return [];
  const found = new Map<string, string>();
  const forSite = (domain: string | undefined) => !domain || domainMatches(domain.replace(/^\./, '').toLowerCase(), site) || domainMatches(site, domain.replace(/^\./, '').toLowerCase());

  if (input.startsWith('[') || input.startsWith('{')) {
    try {
      const json = JSON.parse(input) as unknown;
      const list = (Array.isArray(json) ? json : (json as { cookies?: unknown[] }).cookies ?? []) as { name?: string; value?: string; domain?: string }[];
      for (const c of list) if (c?.name && typeof c.value === 'string' && forSite(c.domain)) found.set(c.name, c.value);
      return [...found].map(([name, value]) => ({ name, value }));
    } catch {
      // Not JSON after all; read it as text.
    }
  }

  const lines = input.split(/\r?\n/);
  const tabbed = lines.filter((l) => l.split('\t').length >= 7);
  if (tabbed.length) {
    for (const line of tabbed) {
      const fields = line.replace(/^#HttpOnly_/, '').split('\t');
      const [domain, , , , , name, value] = fields;
      if (name && value !== undefined && forSite(domain)) found.set(name.trim(), value.trim());
    }
    return [...found].map(([name, value]) => ({ name, value }));
  }

  const header = input.replace(/^cookie:\s*/i, '');
  if (header.includes('=')) {
    for (const part of header.split(/;\s*/)) {
      const eq = part.indexOf('=');
      if (eq > 0) found.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
    }
    return [...found].map(([name, value]) => ({ name, value }));
  }

  return single && /^[\w.%-]+$/.test(input) ? [{ name: single, value: input }] : [];
}
