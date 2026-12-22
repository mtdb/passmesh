// Audits the built extensions (run after build). Fails on:
//   - import-boundary violations, from esbuild metafiles
//   - remote code, eval-like constructs, native messaging or network APIs
//   - manifest permissions beyond the reviewed set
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
for (const variant of ['extension', 'harness', 'test', 'reader-test']) {
  const content = await inputs(variant, 'content');
  for (const path of content) {
    if (/^src\/(background|ui|core)\//.test(path)) fail(`${variant}/content imports privileged code: ${path}`);
    if (path.endsWith('/@duckduckgo/autofill/src/Form/inputStyles.js'))
      fail(`${variant}/content bundles upstream field icons instead of the passmesh mark`);
    if (/\/node_modules\/(immutable-json-patch|urlpattern-polyfill)\//.test(path))
      fail(`${variant}/content bundles a removed remote-configuration dependency: ${path}`);
  }
  if (!content.includes('src/autofill/duckduckgo/input-styles.ts'))
    fail(`${variant}/content lacks the passmesh field icon styles`);
  if (!content.includes('src/autofill/duckduckgo/remote-config-stubs.ts'))
    fail(`${variant}/content lacks the remote-configuration stubs`);
  const background = await inputs(variant, 'background');
  for (const path of background) {
    if (path.includes('@duckduckgo')) fail(`${variant}/background imports DuckDuckGo code: ${path}`);
    if (path.startsWith('src/autofill/') || path.startsWith('src/content/'))
      fail(`${variant}/background imports content code: ${path}`);
  }
  for (const page of ['popup', 'options']) {
    for (const path of await inputs(variant, page)) {
      if (!/^src\/(ui|shared)\//.test(path)) fail(`${variant}/${page} imports ${path}`);
    }
  }
}
for (const bundle of ['content', 'background', 'popup', 'options']) {
  for (const path of await inputs('extension', bundle)) {
    if (path.startsWith('src/harness/')) fail(`production ${bundle} includes test-only harness code: ${path}`);
  }
}
const productionBackground = JSON.parse(await readFile(join(root, 'dist/meta/extension/background.json'), 'utf8'));
for (const output of Object.values(productionBackground.outputs)) {
  for (const [path, info] of Object.entries(output.inputs)) {
    if (path.endsWith('fake-provider.ts') && info.bytesInOutput > 0) fail('production contains the synthetic provider');
  }
}
const productionCode = await readFile(join(root, 'dist/extension/background.js'), 'utf8');
if (!productionCode.includes('https://api.github.com'))
  fail('production GitHub API endpoint is not fixed to api.github.com');
if (productionCode.includes('https://api.localhost')) fail('production contains the test GitHub API endpoint');
if (productionCode.includes('__passmeshStats')) fail('production exposes the test broker counters');
if (productionCode.includes('__passmeshFixture') || productionCode.includes('__passmeshGithubApi'))
  fail('production contains fixture configuration');

// 2. Forbidden constructs in the production bundles.
const forbidden = [
  [/\beval\s*\(/, 'eval('],
  [/\bnew\s+Function\s*\(/, 'new Function('],
  [/\bimportScripts\s*\(/, 'importScripts('],
  [/\bimport\s*\(/, 'dynamic import('],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bWebSocket\b/, 'WebSocket'],
  [/\bsendBeacon\b/, 'sendBeacon'],
  [/\bconnectNative\b|\bsendNativeMessage\b/, 'native messaging'],
  [/harness:/, 'harness message type'],
];
const urls = new Map();
for (const file of ['content.js', 'background.js', 'popup.js', 'options.js']) {
  const code = await readFile(join(root, 'dist/extension', file), 'utf8');
  // Legal comments at the end of the file are not code.
  const body = code
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n');
  for (const [pattern, label] of forbidden) {
    if (pattern.test(body)) fail(`dist/extension/${file} contains ${label}`);
  }
  if (file !== 'background.js' && /\bfetch\s*\(/.test(body)) fail(`dist/extension/${file} contains fetch(`);
  if (file === 'background.js' && [...body.matchAll(/\bfetch\s*\(/g)].length !== 2)
    fail('background must contain exactly the GitHub and site-icon transport fetches');
  for (const match of body.matchAll(/https?:\/\/[a-z0-9.-]+[^\s'"`)]*/gi)) {
    const key = `${file}: ${match[0].slice(0, 80)}`;
    urls.set(key, (urls.get(key) ?? 0) + 1);
  }
}

// 3. Manifest.
for (const variant of ['extension', 'harness', 'test', 'reader-test']) {
  const manifest = JSON.parse(await readFile(join(root, 'dist', variant, 'manifest.json'), 'utf8'));
  const notices = await readFile(join(root, 'dist', variant, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const openpgpLicense = await readFile(join(root, 'dist', variant, 'licenses/openpgp-lgpl-3.0.txt'), 'utf8');
  if (!notices.includes('OpenPGP.js') || !openpgpLicense.includes('GNU LESSER GENERAL PUBLIC LICENSE'))
    fail(`${variant}: OpenPGP.js license or notice missing`);
  if (manifest.manifest_version !== 3) fail(`${variant}: not MV3`);
  const iconPaths = [...Object.values(manifest.icons ?? {}), ...Object.values(manifest.action?.default_icon ?? {})];
  if (!manifest.icons?.['128']) fail(`${variant}: no 128 px icon`);
  for (const path of new Set(iconPaths)) {
    await readFile(join(root, 'dist', variant, path)).catch(() => fail(`${variant}: missing icon ${path}`));
  }
  if (
    JSON.stringify([...(manifest.permissions ?? [])].sort()) !==
    JSON.stringify(['activeTab', 'alarms', 'favicon', 'storage'])
  ) {
    fail(`${variant}: unexpected permissions ${manifest.permissions}`);
  }
  for (const key of [
    'optional_permissions',
    'optional_host_permissions',
    'web_accessible_resources',
    'externally_connectable',
  ]) {
    if (key in manifest) fail(`${variant}: unexpected ${key}`);
  }
  if (variant === 'reader-test') {
    if (
      JSON.stringify(manifest.host_permissions) !== JSON.stringify(['https://api.localhost/*', 'https://*.localhost/*'])
    )
      fail(`${variant}: unexpected fixture permissions`);
  } else if (variant === 'test' || variant === 'harness') {
    if (
      JSON.stringify(manifest.host_permissions) !==
      JSON.stringify(['https://api.github.com/*', 'https://*.localhost/*'])
    )
      fail(`${variant}: unexpected fixture permissions`);
  } else if (JSON.stringify(manifest.host_permissions) !== JSON.stringify(['https://api.github.com/*', 'https://*/*']))
    fail('production has unexpected host permissions');
  const csp = manifest.content_security_policy?.extension_pages ?? '';
  if (/unsafe-|https?:|\*/.test(csp)) fail(`${variant}: weak CSP ${csp}`);
  const expectedMatch = variant === 'extension' ? 'https://*/*' : 'https://*.localhost/*';
  if ((manifest.content_scripts ?? []).length !== 1) fail(`${variant}: expected one content script`);
  for (const script of manifest.content_scripts ?? []) {
    if (script.world === 'MAIN') fail(`${variant}: content script in MAIN world`);
    if (JSON.stringify(script.matches) !== JSON.stringify([expectedMatch]))
      fail(`${variant}: content script matches ${script.matches}`);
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
