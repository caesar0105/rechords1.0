// Adds the hosted web app to a checkout of ReChord:
//
//   node overlay/prepare.mjs <path to the ReChord checkout>
//
// - hosted/ becomes web/hosted, a package of ReChord's web workspace.
// - extension/lib/dispatch.ts, the extension's request handling apart from
//   how messages arrive, is added if ReChord doesn't have it yet (it comes
//   from BitChord, which ReChord forks; the web app serves it in the page).
// - pnpm-workspace.yaml lists web/hosted and allows esbuild's install script.
//
// It also prints ReChord's version (from build.gradle.kts) for the workflow.

import { cpSync, existsSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));
const checkout = process.argv[2];
if (!checkout || !existsSync(join(checkout, 'web', 'app'))) {
  console.error('usage: node overlay/prepare.mjs <ReChord checkout with web/app>');
  process.exit(1);
}
const web = join(checkout, 'web');

// web/hosted
const target = join(web, 'hosted');
rmSync(target, { recursive: true, force: true });
cpSync(join(here, 'hosted'), target, { recursive: true });
console.log('web/hosted ← hosted');

// dispatch.ts
const dispatch = join(web, 'extension', 'lib', 'dispatch.ts');
if (existsSync(dispatch)) {
  console.log('web/extension/lib/dispatch.ts: ReChord has its own');
} else {
  cpSync(join(here, 'overlay', 'dispatch.ts'), dispatch);
  console.log('web/extension/lib/dispatch.ts ← overlay');
}

// Playback on a server: YouTube refuses anonymous player requests from many
// cloud servers (HTTP 403), but usually serves a signed-in user. ReChord asks
// again signed in only for age-restricted tracks; here it does so after any
// anonymous failure, when the user has signed in (Sign In on the site).
const enginePath = join(web, 'app', 'src', 'playback', 'youtube', 'engine.ts');
if (existsSync(enginePath)) {
  const engine = readFileSync(enginePath, 'utf8');
  const gate = "if (!(error instanceof UnplayableError && error.ageGated) || signed || !ytAuthSnapshot().signedIn) throw error;";
  if (engine.includes(gate)) {
    writeFileSync(
      enginePath,
      engine
        .replace(gate, 'if (signed || !ytAuthSnapshot().signedIn) throw error;')
        .replace("trackLog.i('age-restricted; asking again signed in', videoId);", "trackLog.i(`refused anonymously (${String(error).slice(0, 80)}); asking again signed in`, videoId);"),
    );
    console.log('web/app engine.ts: retries signed in after any anonymous failure');
  } else {
    console.log('web/app engine.ts: signed-in retry not patched (ReChord changed this code)');
  }
}

// pnpm-workspace.yaml
const workspacePath = join(web, 'pnpm-workspace.yaml');
const lines = readFileSync(workspacePath, 'utf8').split('\n');
function ensureEntry(section, entry, match) {
  const start = lines.findIndex((line) => line.trim() === `${section}:`);
  if (start < 0) {
    lines.push(`${section}:`, entry);
    return;
  }
  let end = start + 1;
  while (end < lines.length && (lines[end].startsWith('  ') || lines[end].trim().startsWith('#') || lines[end].trim() === '')) {
    if (lines[end].trim() !== '' && match(lines[end])) return;
    end++;
  }
  // Insert after the section's last indented line.
  let insertAt = end;
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === '') insertAt--;
  lines.splice(insertAt, 0, entry);
}
ensureEntry('packages', '  - hosted', (line) => line.trim() === '- hosted');
ensureEntry('allowBuilds', '  esbuild: true', (line) => line.trim().startsWith('esbuild:'));
writeFileSync(workspacePath, lines.join('\n'));
console.log('web/pnpm-workspace.yaml: + hosted');

// Version, for the log.
const gradle = readFileSync(join(checkout, 'build.gradle.kts'), 'utf8');
const version = gradle.match(/bitchordVersionName"\]\s*=\s*"([^"]+)"/)?.[1] ?? '1.0.0';
const code = gradle.match(/bitchordVersionCode"\]\s*=\s*(\d+)/)?.[1] ?? '1';
console.log(`ReChord ${version} (${code})`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\ncode=${code}\n`);
