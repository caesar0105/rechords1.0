import {
  BRIDGE_CHANNEL,
  BRIDGE_PROTOCOL,
  errorResponse,
  isBridgeRequest,
  type BridgeEvent,
  type BridgeEventMessage,
  type BridgeRequest,
  type Capability,
} from '@bitchord/shared/bridge';
import { createCookieWatcher, createDispatcher } from '../../extension/lib/dispatch';
import { installRules } from '../../extension/lib/rules';
import { browserShim, setSignInHandler } from './browserShim';
import { showConnectDialog, type Service } from './connectDialog';
import { installProxyFetch } from './proxyFetch';

/**
 * ReChord on the web, with no extension: the web player (web/app's build)
 * served by this site's own server (server/server.mjs), with the companion
 * extension's work done here, in the page, before the player loads.
 * scripts/build.mjs puts this script ahead of the app's own in index.html.
 *
 * - Network: the requests the extension's header rules cover go through the
 *   server (proxyFetch.ts), which makes them with those headers.
 * - The bridge: the page finds the "extension" as it finds the Firefox one,
 *   through window messages (the relay transport), and this answers them with
 *   the extension's own request handling (lib/dispatch.ts).
 */

declare const __BRIDGE_VERSION__: string;

/**
 * YouTube Music (signed in or not), lyrics and Spotify. Sign-ins are cookies
 * the user pastes (connectDialog.ts); the server keeps none. No Discord: its
 * presence needs a gateway connection the page would have to hold open.
 */
const CAPABILITIES: Capability[] = ['yt', 'yt.auth', 'yt.stats', 'lyrics', 'spotify'];

installProxyFetch();

// The web player shows phone browsers an "install the Android app" banner
// (lib/platform.ts reads userAgentData.mobile), because they can't run the
// extension. This site doesn't need it, so phones get the player as it is.
try {
  Object.defineProperty(navigator, 'userAgentData', {
    configurable: true,
    value: { mobile: false, brands: [], platform: '' },
  });
} catch {
  // Read-only here: the banner shows, nothing else changes.
}

// Added to an iPhone's home screen, the site runs edge to edge (index.html's
// viewport-fit=cover): the page sits inside the safe area on its own
// background (light or dark, tokens.css), and so do the full-screen layers
// (the full-screen player, dialogs), which are pinned to the viewport. In a
// normal browser tab the insets are zero and this changes nothing.
const style = document.createElement('style');
style.textContent = `
  html { height: 100%; background: var(--pageBG, #fff); -webkit-text-size-adjust: 100%; }
  body {
    height: 100%;
    box-sizing: border-box;
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
    -webkit-tap-highlight-color: transparent;
    -webkit-touch-callout: none;
  }
  .fixed.inset-0 {
    padding-top: env(safe-area-inset-top);
    padding-bottom: env(safe-area-inset-bottom);
  }
`;
document.head.appendChild(style);

function broadcast(event: BridgeEvent): void {
  const message: BridgeEventMessage = { channel: BRIDGE_CHANNEL, direction: 'event', payload: event };
  window.postMessage(message, location.origin);
}

const dispatch = createDispatcher({
  version: __BRIDGE_VERSION__,
  browser: 'chromium',
  capabilities: CAPABILITIES,
  broadcast,
});

// A sign-in or sign-out: the extension's own reaction (re-read the accounts,
// tell the page), as a cookie change in the browser would cause.
const onCookie = createCookieWatcher(broadcast);
browserShim.cookies.onChanged.addListener(({ cookie }) => onCookie(cookie));

let nextId = 0;
/** A bridge call from here, as the page would make it, so its answers reach the page as events. */
function call(method: 'yt.setConnected' | 'spotify.setConnected', params: { connected: boolean }) {
  return dispatch({
    channel: BRIDGE_CHANNEL,
    protocol: BRIDGE_PROTOCOL,
    direction: 'to-extension',
    id: `boot-${nextId++}`,
    method,
    params,
  } as BridgeRequest);
}

/** After the dialog: connected again (a "Disconnect" is undone by signing in), and the page told. */
function signedIn(service: Service, removed: boolean): void {
  if (removed) return;
  void call(service === 'youtube' ? 'yt.setConnected' : 'spotify.setConnected', { connected: true });
}
setSignInHandler((service) => showConnectDialog(service, signedIn));

// The player's "Sign In" (a link) and "Add Account" (window.open) open Google's sign-in page; here they open the dialog.
const GOOGLE_SIGN_IN = /^https:\/\/accounts\.google\.com\//;
document.addEventListener(
  'click',
  (event) => {
    const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!link || !GOOGLE_SIGN_IN.test(link.href)) return;
    event.preventDefault();
    event.stopPropagation();
    showConnectDialog('youtube', signedIn);
  },
  true,
);
const openWindow = window.open.bind(window);
window.open = ((url?: string | URL, target?: string, features?: string) => {
  if (url && GOOGLE_SIGN_IN.test(String(url))) {
    showConnectDialog('youtube', signedIn);
    return null;
  }
  return openWindow(url, target, features);
}) as typeof window.open;

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== location.origin) return;
  if (!isBridgeRequest(event.data)) return;
  const request = event.data;
  dispatch(request)
    .catch((error: unknown) => errorResponse(request.id, 'internal', String(error)))
    .then((response) => window.postMessage(response, location.origin));
});

void installRules([location.origin]).catch((error: unknown) => console.error('ReChord: installing header rules failed', error));
