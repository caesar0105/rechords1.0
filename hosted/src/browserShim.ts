import { asBrowserCookie, getAllCookies, getCookie, onCookieChanged } from './cookieJar';
import { updateRules } from './dnr';

/**
 * The `browser` object the extension's lib code (web/extension/lib) is
 * written against, for the hosted web app. The bundle maps the lib's `browser` to
 * this (scripts/build.mjs), so nothing is added to the page's globals.
 *
 * - declarativeNetRequest: dnr.ts, applied by proxyFetch.ts.
 * - storage.local: localStorage, under `rechord.ext.`.
 * - cookies: the sign-ins the user pasted (cookieJar.ts, connectDialog.ts).
 * - permissions: always granted; the server makes the requests.
 * - tabs: links open in a new tab; a sign-in page opens the sign-in dialog instead (setSignInHandler).
 */

declare const __BRIDGE_VERSION__: string;

const PREFIX = 'rechord.ext.';
const cookieUnsubscribers = new Map<unknown, () => void>();

/** What a sign-in page opens instead (boot.ts: the sign-in dialog). */
let signInHandler: ((service: 'youtube' | 'spotify') => void) | null = null;
export function setSignInHandler(handler: (service: 'youtube' | 'spotify') => void): void {
  signInHandler = handler;
}
type StorageListener = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void;
const storageListeners = new Set<StorageListener>();

function read(key: string): unknown {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function keysOf(keys?: string | string[] | Record<string, unknown> | null): string[] | null {
  if (keys == null) return null;
  if (typeof keys === 'string') return [keys];
  if (Array.isArray(keys)) return keys;
  return Object.keys(keys);
}

function allKeys(): string[] {
  const found: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(PREFIX)) found.push(key.slice(PREFIX.length));
  }
  return found;
}

function notify(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>): void {
  if (!Object.keys(changes).length) return;
  for (const listener of storageListeners) {
    try {
      listener(changes, 'local');
    } catch (error) {
      console.warn('ReChord: storage listener failed', error);
    }
  }
}

export const browserShim = {
  runtime: {
    id: 'rechord-web',
    getURL: (path: string) => `${location.origin}${path.startsWith('/') ? '' : '/'}${path}`,
    getManifest: () => ({ version: __BRIDGE_VERSION__, manifest_version: 3, name: 'ReChord' }),
    getPlatformInfo: async () => ({ os: 'web', arch: 'x86-64' }),
  },
  cookies: {
    async get({ url, name }: { url: string; name: string }) {
      const cookie = getCookie(url, name);
      return cookie ? asBrowserCookie(cookie) : null;
    },
    async getAll(filter: { url?: string; domain?: string; name?: string } = {}) {
      return getAllCookies(filter).map(asBrowserCookie);
    },
    onChanged: {
      addListener(listener: Parameters<typeof onCookieChanged>[0]) {
        cookieUnsubscribers.set(listener, onCookieChanged(listener));
      },
      removeListener(listener: Parameters<typeof onCookieChanged>[0]) {
        cookieUnsubscribers.get(listener)?.();
        cookieUnsubscribers.delete(listener);
      },
    },
  },
  declarativeNetRequest: {
    async updateDynamicRules(options: { removeRuleIds?: number[]; addRules?: Browser.declarativeNetRequest.Rule[] }) {
      updateRules('dynamic', options);
    },
    async updateSessionRules(options: { removeRuleIds?: number[]; addRules?: Browser.declarativeNetRequest.Rule[] }) {
      updateRules('session', options);
    },
  },
  storage: {
    local: {
      async get(keys?: string | string[] | Record<string, unknown> | null) {
        const wanted = keysOf(keys) ?? allKeys();
        const defaults = keys && typeof keys === 'object' && !Array.isArray(keys) ? keys : {};
        const result: Record<string, unknown> = {};
        for (const key of wanted) {
          const value = read(key);
          if (value !== undefined) result[key] = value;
          else if (key in defaults) result[key] = defaults[key];
        }
        return result;
      },
      async set(items: Record<string, unknown>) {
        const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: read(key), newValue: value };
          localStorage.setItem(PREFIX + key, JSON.stringify(value));
        }
        notify(changes);
      },
      async remove(keys: string | string[]) {
        const changes: Record<string, { oldValue?: unknown }> = {};
        for (const key of typeof keys === 'string' ? [keys] : keys) {
          changes[key] = { oldValue: read(key) };
          localStorage.removeItem(PREFIX + key);
        }
        notify(changes);
      },
      async clear() {
        const keys = allKeys();
        for (const key of keys) localStorage.removeItem(PREFIX + key);
        notify(Object.fromEntries(keys.map((key) => [key, {}])));
      },
    },
    onChanged: {
      addListener(listener: StorageListener) {
        storageListeners.add(listener);
      },
      removeListener(listener: StorageListener) {
        storageListeners.delete(listener);
      },
    },
  },
  permissions: {
    contains: async () => true,
    request: async () => true,
  },
  tabs: {
    async create({ url }: { url: string; active?: boolean }) {
      if (/^https:\/\/accounts\.spotify\.com\//.test(url) && signInHandler) {
        signInHandler('spotify');
        return { id: undefined, url };
      }
      window.open(url, '_blank');
      return { id: undefined, url };
    },
    query: async () => [],
    remove: async () => undefined,
  },
  scripting: {
    async executeScript() {
      throw new Error('Not available in the web app');
    },
  },
};
