// Audits the built extensions (run after build). Fails on:
//   - import-boundary violations, from esbuild metafiles
//   - remote code, eval-like constructs, native messaging or network APIs
//   - manifest permissions beyond the spike's empty set
// Lists every URL literal in the bundles for review (informational).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const fail = (message) => failures.push(message);

async function inputs(variant, bundle) {
  const meta = JSON.parse(await readFile(join(root, 'dist/meta', variant, `${bundle}.json`), 'utf8'));
  return Object.keys(meta.inputs);
}

// 1. Import boundaries.
for (const variant of ['extension', 'harness']) {
  const content = await inputs(variant, 'content');
  for (const path of content) {
    if (/^src\/(background|ui)\//.test(path)) fail(`${variant}/content imports privileged code: ${path}`);
  }
  const background = await inputs(variant, 'background');
  for (const path of background) {
    if (path.includes('@duckduckgo')) fail(`${variant}/background imports DuckDuckGo code: ${path}`);
    if (path.startsWith('src/autofill/') || path.startsWith('src/content/')) fail(`${variant}/background imports content code: ${path}`);
  }
  const popup = await inputs(variant, 'popup');
  for (const path of popup) {
    if (!/^src\/(ui|shared)\//.test(path)) fail(`${variant}/popup imports ${path}`);
  }
}
for (const bundle of ['content', 'background', 'popup']) {
  for (const path of await inputs('extension', bundle)) {
    if (path.startsWith('src/harness/')) fail(`production ${bundle} includes test-only harness code: ${path}`);
  }
}

// 2. Forbidden constructs in the production bundles.
const forbidden = [
  [/\beval\s*\(/, 'eval('],
  [/\bnew\s+Function\s*\(/, 'new Function('],
  [/\bimportScripts\s*\(/, 'importScripts('],
  [/\bimport\s*\(/, 'dynamic import('],
  [/\bfetch\s*\(/, 'fetch('],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bWebSocket\b/, 'WebSocket'],
  [/\bsendBeacon\b/, 'sendBeacon'],
  [/\bconnectNative\b|\bsendNativeMessage\b/, 'native messaging'],
  [/harness:/, 'harness message type'],
];
const urls = new Map();
for (const file of ['content.js', 'background.js', 'popup.js']) {
  const code = await readFile(join(root, 'dist/extension', file), 'utf8');
  // Legal comments at the end of the file are not code.
  const body = code.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
  for (const [pattern, label] of forbidden) {
    if (pattern.test(body)) fail(`dist/extension/${file} contains ${label}`);
  }
  for (const match of body.matchAll(/https?:\/\/[a-z0-9.-]+[^\s'"`)]*/gi)) {
    const key = `${file}: ${match[0].slice(0, 80)}`;
    urls.set(key, (urls.get(key) ?? 0) + 1);
  }
}

// 3. Manifest.
for (const variant of ['extension', 'harness']) {
  const manifest = JSON.parse(await readFile(join(root, 'dist', variant, 'manifest.json'), 'utf8'));
  if (manifest.manifest_version !== 3) fail(`${variant}: not MV3`);
  if ((manifest.permissions ?? []).length !== 0) fail(`${variant}: permissions ${manifest.permissions}`);
  for (const key of ['host_permissions', 'optional_permissions', 'web_accessible_resources', 'externally_connectable']) {
    if (key in manifest) fail(`${variant}: unexpected ${key}`);
  }
  const csp = manifest.content_security_policy?.extension_pages ?? '';
  if (/unsafe-|https?:|\*/.test(csp)) fail(`${variant}: weak CSP ${csp}`);
  for (const script of manifest.content_scripts ?? []) {
    if (script.world === 'MAIN') fail(`${variant}: content script in MAIN world`);
    for (const match of script.matches) if (match !== 'https://*.localhost/*') fail(`${variant}: content script matches ${match}`);
  }
}

console.log('URL literals in production bundles (review, not failures):');
for (const [url, count] of [...urls].sort()) console.log(`  ${count}x ${url}`);
if (failures.length > 0) {
  console.error(`\nAUDIT FAILED (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log('\naudit passed: import boundaries, forbidden constructs, manifest');
