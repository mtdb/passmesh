// Builds the unpacked extensions:
//   dist/extension  the production extension (login and TOTP only, no capture)
//   dist/harness    TEST-ONLY probe of upstream capture and card filling
// Upstream DuckDuckGo Autofill is bundled from its pinned source; its own build
// is not run. Output is deterministic: no timestamps, no source maps.

import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
// One version for every client, from the repository's VERSION file.
const version = (await readFile(join(root, '..', 'VERSION'), 'utf8')).trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('VERSION must be MAJOR.MINOR.PATCH');

const licenses = {
  'duckduckgo-autofill.md': 'node_modules/@duckduckgo/autofill/LICENSE.md',
  'duckduckgo-content-scope-scripts.md': 'node_modules/@duckduckgo/content-scope-scripts/LICENSE.md',
  'openpgp-lgpl-3.0.txt': 'node_modules/openpgp/LICENSE',
};

// Same technique as upstream's production build (scripts/bundle.mjs,
// zodReplacerPlugin): runtime validators are replaced with null so zod is not
// bundled. DeviceApiCall skips validation when a validator is null.
const stripZodValidators = {
  name: 'strip-zod-validators',
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /\.zod\.js$/ }, async (args) => {
      const source = await readFile(args.path, 'utf8');
      const names = source
        .split('\n')
        .filter((line) => line.startsWith('export const '))
        .map((line) => line.split(' ')[2]);
      return { contents: names.map((name) => `export const ${name} = null;`).join('\n'), loader: 'js' };
    });
  },
};

// Draws the passmesh mark in page fields: Form.js's './inputStyles.js' import
// is redirected to passmesh's replacement, which keeps upstream's layout and
// click area. The audit checks that the redirect applied.
const passmeshFieldIcon = {
  name: 'passmesh-field-icon',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^\.\/inputStyles\.js$/ }, (args) =>
      args.importer.includes('/@duckduckgo/autofill/src/Form/')
        ? { path: join(root, 'src/autofill/duckduckgo/input-styles.ts') }
        : undefined,
    );
  },
};

// Content Scope Scripts imports these packages only for DuckDuckGo's remote
// site fixes, which passmesh never loads. pnpm overrides remove them and both
// imports resolve to local stubs. The audit checks that the redirect applied.
const remoteConfigStubs = {
  name: 'remote-config-stubs',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^(immutable-json-patch|urlpattern-polyfill)$/ }, () => ({
      path: join(root, 'src/autofill/duckduckgo/remote-config-stubs.ts'),
    }));
  },
};

const ICON_SIZES = [16, 32, 48, 128];
const icons = Object.fromEntries(ICON_SIZES.map((size) => [String(size), `icons/passmesh-${size}.png`]));

function manifest(variant) {
  const harness = variant === 'harness';
  const fixturePages = variant === 'test' || harness;
  const test = fixturePages || variant === 'reader-test';
  const readerTest = variant === 'reader-test';
  return {
    manifest_version: 3,
    name: harness ? 'passmesh test harness (TEST ONLY)' : 'passmesh',
    version,
    description: 'Fill logins from a passmesh vault.',
    // documentId messaging: 106. checkVisibility options: 121. action.openPopup: 127.
    minimum_chrome_version: '127',
    background: { service_worker: 'background.js' },
    icons,
    action: { default_title: 'passmesh', default_popup: 'popup.html', default_icon: icons },
    options_ui: { page: 'options.html', open_in_tab: true },
    // Production may fill on any HTTPS site (owner decision, 2026-12-18). Fills
    // still need an exact-origin binding and a selection in the trusted popup.
    // alarms: ends a timed unlock kept in storage.session at its deadline.
    permissions: ['activeTab', 'alarms', 'favicon', 'storage'],
    host_permissions: readerTest
      ? ['https://api.localhost/*', 'https://*.localhost/*']
      : test
        ? ['https://api.github.com/*', 'https://*.localhost/*']
        : ['https://api.github.com/*', 'https://*/*'],
    // Test builds inject only into the synthetic localhost fixtures.
    content_scripts: [
      {
        matches: [test ? 'https://*.localhost/*' : 'https://*/*'],
        js: ['content.js'],
        all_frames: true,
        run_at: 'document_idle',
      },
    ],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    },
  };
}

async function bundle(entry, outfile, metafile, variant) {
  const result = await build({
    entryPoints: [join(root, entry)],
    outfile,
    bundle: true,
    format: 'iife',
    target: 'chrome127',
    define: {
      __PASSMESH_TEST__: variant === 'test' ? 'true' : 'false',
      __PASSMESH_FIXTURE__: variant === 'extension' ? 'false' : 'true',
      // Global name of the broker counters for end-to-end tests; empty, and so
      // absent from the bundle, in the production build.
      __PASSMESH_STATS_GLOBAL__: JSON.stringify(variant === 'extension' ? '' : '__passmeshStats'),
      __PASSMESH_GITHUB_API__: JSON.stringify(
        variant === 'reader-test' ? 'https://api.localhost:8443' : 'https://api.github.com',
      ),
    },
    legalComments: 'eof',
    charset: 'utf8',
    minifySyntax: true,
    metafile: true,
    logLevel: 'warning',
    plugins: [stripZodValidators, passmeshFieldIcon, remoteConfigStubs],
    loader: { '.css': 'text', '.svg': 'base64' },
  });
  await writeFile(metafile, JSON.stringify(result.metafile, null, 1));
}

async function buildVariant(variant) {
  const out = join(dist, variant);
  const meta = join(dist, 'meta', variant);
  await mkdir(out, { recursive: true });
  await mkdir(meta, { recursive: true });
  await mkdir(join(out, 'icons'));
  const harness = variant === 'harness';
  await Promise.all([
    bundle(
      harness ? 'src/harness/content.ts' : 'src/content/index.ts',
      join(out, 'content.js'),
      join(meta, 'content.json'),
      variant,
    ),
    bundle(
      harness ? 'src/harness/background.ts' : 'src/background/index.ts',
      join(out, 'background.js'),
      join(meta, 'background.json'),
      variant,
    ),
    bundle('src/ui/popup.ts', join(out, 'popup.js'), join(meta, 'popup.json'), variant),
    bundle('src/ui/options.ts', join(out, 'options.js'), join(meta, 'options.json'), variant),
    copyFile(join(root, 'src/ui/popup.html'), join(out, 'popup.html')),
    copyFile(join(root, 'src/ui/options.html'), join(out, 'options.html')),
    copyFile(join(root, 'src/ui/popup.css'), join(out, 'popup.css')),
    copyFile(join(root, 'src/brand/passmesh-light.svg'), join(out, 'passmesh-light.svg')),
    copyFile(join(root, 'src/brand/passmesh-dark.svg'), join(out, 'passmesh-dark.svg')),
    ...ICON_SIZES.map((size) =>
      copyFile(join(root, `src/brand/icons/passmesh-${size}.png`), join(out, `icons/passmesh-${size}.png`)),
    ),
    copyFile(join(root, 'THIRD_PARTY_NOTICES.md'), join(out, 'THIRD_PARTY_NOTICES.md')),
    writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest(variant), null, 2)}\n`),
  ]);
  await mkdir(join(out, 'licenses'));
  for (const [name, source] of Object.entries(licenses))
    await copyFile(join(root, source), join(out, 'licenses', name));
}

await rm(dist, { recursive: true, force: true });
await buildVariant('extension');
await buildVariant('harness');
await buildVariant('test');
await buildVariant('reader-test');
console.log('built dist/extension, dist/harness, dist/test and dist/reader-test');
