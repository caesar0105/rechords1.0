// Builds what the server serves (www/): the web player (web/app) with the
// bootstrap (src/boot.ts) loaded ahead of it, an app manifest and icons for
// "Add to Home Screen", and the list of hosts the server will fetch for the
// page (server/allowed-hosts.json).
//
//   node scripts/build.mjs
//
// VITE_PARTY_SERVER_URL, as web/app's build needs it: set it to the real
// Listen Together server, or a placeholder is used and Listen Together is off.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { Resvg } from '@resvg/resvg-js';

const root = fileURLToPath(new URL('..', import.meta.url));
const web = join(root, '..');
const appDir = join(web, 'app');
const www = join(root, 'www');
const srcDir = join(root, 'src');
const extensionVersion = JSON.parse(readFileSync(join(web, 'extension', 'package.json'), 'utf8')).version;

process.env.VITE_PARTY_SERVER_URL ||= 'https://party.example.com';
process.env.VITE_ANDROID_APP_URL ||= 'https://github.com/dabestakoh/ReChord/releases/latest';

// 1. The web player, with its own Vite config.
const vitePath = createRequire(join(appDir, 'package.json')).resolve('vite');
const vite = await import(pathToFileURL(vitePath).href);
await vite.build({ root: appDir, configFile: join(appDir, 'vite.config.ts'), mode: 'production', logLevel: 'warn' });
rmSync(www, { recursive: true, force: true });
cpSync(join(appDir, 'dist'), www, { recursive: true });
// The extension's zips are for browsers that run it; this site doesn't need it.
rmSync(join(www, 'downloads'), { recursive: true, force: true });
console.log('www/ ← web/app/dist');

// 2. The bootstrap. The extension's lib code gets the site's own `fetch` and
// `browser` as module imports, so neither lands on the page's globals.
const libShim = {
  name: 'extension-lib-shim',
  setup(b) {
    b.onLoad({ filter: /[\\/]extension[\\/]lib[\\/][^\\/]+\.ts$/ }, (args) => {
      const source = readFileSync(args.path, 'utf8');
      const prelude =
        `import { ownFetch as fetch } from ${JSON.stringify(join(srcDir, 'proxyFetch.ts'))};\n` +
        `import { browserShim as browser } from ${JSON.stringify(join(srcDir, 'browserShim.ts'))};\n`;
      return { contents: prelude + source, loader: 'ts', resolveDir: dirname(args.path) };
    });
  },
};

await build({
  entryPoints: [join(srcDir, 'boot.ts')],
  outfile: join(www, 'rechord-web.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['safari16', 'chrome110', 'firefox115'],
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [libShim],
  define: {
    __BRIDGE_VERSION__: JSON.stringify(extensionVersion),
    'import.meta.env.FIREFOX': 'false',
    __DISCORD_PRESENCE__: 'false',
    __ADDON_AUTH_URL__: '""',
  },
});

// 3. Icons and the manifest: installable from Chrome, and from Safari's "Add to Home Screen".
const logo = readFileSync(join(root, 'icon.svg'), 'utf8');
const square = logo.replace(/<rect([^>]*?) rx="[\d.]+"/, '<rect$1 rx="0"');
mkdirSync(join(www, 'icons'), { recursive: true });
const render = (svg, size, file) =>
  writeFileSync(join(www, 'icons', file), new Resvg(svg, { fitTo: { mode: 'width', value: size }, background: '#11131C' }).render().asPng());
render(square, 180, 'apple-touch-icon.png');
render(square, 192, 'icon-192.png');
render(square, 512, 'icon-512.png');
writeFileSync(
  join(www, 'manifest.webmanifest'),
  JSON.stringify(
    {
      name: 'ReChord',
      short_name: 'ReChord',
      description: 'ReChord, the music player, on the web',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#11131C',
      theme_color: '#11131C',
      icons: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    null,
    2,
  ),
);

// 4. index.html: the bootstrap ahead of the app's module scripts (so fetch is
// replaced before Shaka or YouTube.js take it), and the home-screen tags.
const indexPath = join(www, 'index.html');
let html = readFileSync(indexPath, 'utf8');
if (!html.includes('rechord-web.js')) {
  html = html.replace(/<head>/i, '<head>\n    <script src="/rechord-web.js"></script>');
  html = html.replace(
    /<\/head>/i,
    `    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-title" content="ReChord" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  </head>`,
  );
  writeFileSync(indexPath, html);
}
console.log('www/rechord-web.js (bootstrap), manifest and icons → index.html');

// 5. The hosts the server fetches for the page: YouTube's, Spotify's, and the
// lyric providers and Apple hosts the extension may reach (extension/lib/lyricHosts.ts).
const lyricHosts = [...readFileSync(join(web, 'extension', 'lib', 'lyricHosts.ts'), 'utf8').matchAll(/'https:\/\/([a-z0-9.-]+)'/gi)].map((m) => m[1]);
const allowed = {
  suffixes: ['youtube.com', 'googlevideo.com', 'spotify.com', 'spotifycdn.com'],
  hosts: [...new Set(lyricHosts)].sort(),
  // The sites a signed-in request may carry the user's cookies to.
  signIn: ['youtube.com', 'spotify.com'],
};
mkdirSync(join(root, 'server'), { recursive: true });
writeFileSync(join(root, 'server', 'allowed-hosts.json'), JSON.stringify(allowed, null, 2) + '\n');
console.log(`server/allowed-hosts.json: *.${allowed.suffixes.join(', *.')} + ${allowed.hosts.length} lyric hosts`);
