import { hasDomain, parseCookieInput, replaceDomain } from './cookieJar';

/**
 * Signing in, for a site that can't see the browser's own YouTube or Spotify
 * session: the user copies the sign-in cookies from a browser where they're
 * signed in and pastes them here. The player's own "Sign In" (Google's page)
 * and the bridge's `spotify.signIn` open this instead (boot.ts, browserShim.ts).
 */

export type Service = 'youtube' | 'spotify';

interface ServiceInfo {
  title: string;
  domain: string;
  /** At least one of these must be among the pasted cookies. */
  required: string[];
  /** The cookie a bare value is taken as. */
  single?: string;
  steps: string[];
  placeholder: string;
}

const SERVICES: Record<Service, ServiceInfo> = {
  youtube: {
    title: 'Sign in to YouTube Music',
    domain: 'youtube.com',
    required: ['SAPISID', '__Secure-3PAPISID', '__Secure-1PAPISID'],
    steps: [
      'On a computer, open a <b>private (incognito) window</b> and sign in at <a href="https://music.youtube.com" target="_blank" rel="noreferrer">music.youtube.com</a>.',
      'Press <b>F12</b>, open the <b>Network</b> tab, and reload the page. Click any request to <code>music.youtube.com</code> (for example <code>browse</code>), and under <b>Request Headers</b> copy the whole value of <code>cookie</code>.',
      'Paste it below. Then close the private window <b>without signing out</b>: signing out there ends this sign-in too.',
    ],
    placeholder: 'SID=…; HSID=…; SAPISID=…; __Secure-3PSID=…\n\nA cookie header, a cookies.txt file, or a JSON cookie export all work.',
  },
  spotify: {
    title: 'Connect Spotify',
    domain: 'spotify.com',
    required: ['sp_dc'],
    single: 'sp_dc',
    steps: [
      'On a computer, sign in at <a href="https://open.spotify.com" target="_blank" rel="noreferrer">open.spotify.com</a>.',
      'Press <b>F12</b>. Open <b>Application</b> (Chrome, Edge) or <b>Storage</b> (Firefox), then <b>Cookies → https://open.spotify.com</b>, and copy the value of <code>sp_dc</code>.',
      'Paste it below.',
    ],
    placeholder: 'The sp_dc value (a long string), or a whole cookie header.',
  },
};

const STYLE = `
.rc-connect { position: fixed; inset: 0; z-index: 2147483000; display: grid; place-items: center; padding: 16px;
  padding-top: max(16px, env(safe-area-inset-top)); padding-bottom: max(16px, env(safe-area-inset-bottom));
  background: rgba(0,0,0,.45); font: 400 14px/1.45 "DM Sans", system-ui, -apple-system, sans-serif; }
.rc-connect__card { width: min(520px, 100%); max-height: 100%; overflow: auto; border-radius: 16px; padding: 20px 22px;
  background: var(--pageBG, #fff); color: var(--systemPrimary, #111); box-shadow: 0 20px 60px rgba(0,0,0,.35); }
.rc-connect h2 { margin: 0 0 10px; font: 700 20px/1.25 inherit; font-family: inherit; }
.rc-connect ol { margin: 0 0 12px; padding-left: 20px; }
.rc-connect li { margin: 4px 0; }
.rc-connect a { color: var(--keyColor, #fa2d48); }
.rc-connect code { font: 12.5px ui-monospace, SFMono-Regular, Menlo, monospace; padding: 0 3px; border-radius: 4px; background: rgba(127,127,127,.15); }
.rc-connect textarea { box-sizing: border-box; width: 100%; min-height: 110px; resize: vertical; border-radius: 10px; padding: 10px;
  border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; font: 12.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; }
.rc-connect__note { margin: 10px 0 0; font-size: 12.5px; color: var(--systemSecondary, #666); }
.rc-connect__error { margin: 8px 0 0; color: #d70015; font-size: 13px; min-height: 1em; }
.rc-connect__actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; margin-top: 14px; }
.rc-connect button { border: 0; border-radius: 999px; padding: 8px 16px; font: 600 14px/1 inherit; font-family: inherit; cursor: pointer;
  background: rgba(127,127,127,.15); color: inherit; }
.rc-connect button.rc-primary { background: var(--keyColor, #fa2d48); color: #fff; }
.rc-connect button.rc-danger { margin-right: auto; background: transparent; color: #d70015; padding-left: 4px; }
`;

let open = false;

export function showConnectDialog(service: Service, onSaved: (service: Service, removed: boolean) => void): void {
  if (open) return;
  open = true;
  const info = SERVICES[service];

  if (!document.getElementById('rc-connect-style')) {
    const style = document.createElement('style');
    style.id = 'rc-connect-style';
    style.textContent = STYLE;
    document.head.appendChild(style);
  }

  const root = document.createElement('div');
  root.className = 'rc-connect';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', info.title);
  const saved = hasDomain(info.domain);
  root.innerHTML = `
    <div class="rc-connect__card">
      <h2>${info.title}</h2>
      ${saved ? '<p class="rc-connect__note" style="margin:0 0 10px">A sign-in is saved in this browser. Paste new cookies to replace it, or remove it.</p>' : ''}
      <ol>${info.steps.map((s) => `<li>${s}</li>`).join('')}</ol>
      <textarea spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="${info.placeholder}"></textarea>
      <p class="rc-connect__error" aria-live="polite"></p>
      <p class="rc-connect__note">These cookies are your signed-in session: anyone who has them can use your account. ReChord keeps them only in this browser, and sends them only through your own ReChord server to ${service === 'youtube' ? 'YouTube' : 'Spotify'}. Remove them here at any time; signing out on ${service === 'youtube' ? 'YouTube' : 'Spotify'}, or changing your password, also ends them.</p>
      <div class="rc-connect__actions">
        ${saved ? '<button type="button" class="rc-danger" data-act="remove">Remove sign-in</button>' : ''}
        <button type="button" data-act="cancel">Cancel</button>
        <button type="button" class="rc-primary" data-act="save">Save</button>
      </div>
    </div>`;

  const textarea = root.querySelector('textarea')!;
  const error = root.querySelector('.rc-connect__error')!;
  const close = () => {
    open = false;
    root.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  root.addEventListener('pointerdown', (event) => {
    if (event.target === root) close();
  });
  // The player's own keyboard shortcuts (space to play, and so on) stay out of the text box.
  textarea.addEventListener('keydown', (event) => event.stopPropagation());

  root.addEventListener('click', (event) => {
    const action = (event.target as HTMLElement).closest('button')?.dataset.act;
    if (action === 'cancel') close();
    if (action === 'remove') {
      replaceDomain(info.domain, []);
      close();
      onSaved(service, true);
    }
    if (action === 'save') {
      const cookies = parseCookieInput(textarea.value, info.domain, info.single);
      if (!cookies.length) {
        error.textContent = 'That doesn’t look like cookies. Paste the cookie header, a cookies.txt file, or a JSON export.';
        return;
      }
      if (!cookies.some((c) => info.required.includes(c.name))) {
        error.textContent = `Those cookies don’t include ${info.required.join(' or ')}, so they aren’t a signed-in session. Make sure you’re signed in, and copy them from ${info.domain}.`;
        return;
      }
      replaceDomain(info.domain, cookies);
      close();
      onSaved(service, false);
    }
  });

  document.body.appendChild(root);
  textarea.focus();
}
