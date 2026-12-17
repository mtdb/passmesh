// Builds the unpacked extensions:
//   dist/extension  production-shaped spike (login and TOTP only, no capture)
//   dist/harness    TEST-ONLY probe of upstream capture and card filling
// Upstream DuckDuckGo Autofill is bundled from its pinned source; its own build
// is not run. Output is deterministic: no timestamps, no source maps.
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

const licenses = {
  'duckduckgo-autofill.md': 'node_modules/@duckduckgo/autofill/LICENSE.md',
  'duckduckgo-content-scope-scripts.md': 'node_modules/@duckduckgo/content-scope-scripts/LICENSE.md',
  'immutable-json-patch.md': 'node_modules/.pnpm/immutable-json-patch@6.0.2/node_modules/immutable-json-patch/LICENSE.md',
  'urlpattern-polyfill.txt': 'node_modules/.pnpm/urlpattern-polyfill@10.1.0/node_modules/urlpattern-polyfill/LICENSE',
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

function manifest(variant) {
  const harness = variant === 'harness';
  return {
    manifest_version: 3,
    name: harness ? 'passmesh M0 harness (TEST ONLY)' : 'passmesh (M0 spike)',
    version: '0.0.0',
    description: 'Feasibility spike. Synthetic data only.',
    // documentId messaging: 106. checkVisibility options: 121. action.openPopup: 127.
    minimum_chrome_version: '127',
    background: { service_worker: 'background.js' },
    action: { default_title: 'passmesh', default_popup: 'popup.html' },
    // Spike scope: local fixtures only. Site access for M1+ is an owner decision.
    content_scripts: [
      { matches: ['https://*.localhost/*'], js: ['content.js'], all_frames: true, run_at: 'document_idle' },
    ],
    permissions: [],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    },
  };
}

async function bundle(entry, outfile, metafile) {
  const result = await build({
    entryPoints: [join(root, entry)],
    outfile,
    bundle: true,
    format: 'iife',
    target: 'chrome127',
    legalComments: 'eof',
    charset: 'utf8',
    metafile: true,
    logLevel: 'warning',
    plugins: [stripZodValidators],
    loader: { '.css': 'text' },
  });
  await writeFile(metafile, JSON.stringify(result.metafile, null, 1));
}

async function buildVariant(variant) {
  const out = join(dist, variant);
  const meta = join(dist, 'meta', variant);
  await mkdir(out, { recursive: true });
  await mkdir(meta, { recursive: true });
  const harness = variant === 'harness';
  await Promise.all([
    bundle(harness ? 'src/harness/content.ts' : 'src/content/index.ts', join(out, 'content.js'), join(meta, 'content.json')),
    bundle(
      harness ? 'src/harness/background.ts' : 'src/background/index.ts',
      join(out, 'background.js'),
      join(meta, 'background.json'),
    ),
    bundle('src/ui/popup.ts', join(out, 'popup.js'), join(meta, 'popup.json')),
    copyFile(join(root, 'src/ui/popup.html'), join(out, 'popup.html')),
    copyFile(join(root, 'src/ui/popup.css'), join(out, 'popup.css')),
    copyFile(join(root, 'THIRD_PARTY_NOTICES.md'), join(out, 'THIRD_PARTY_NOTICES.md')),
    writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest(variant), null, 2)}\n`),
  ]);
  await mkdir(join(out, 'licenses'));
  for (const [name, source] of Object.entries(licenses)) await copyFile(join(root, source), join(out, 'licenses', name));
}

await rm(dist, { recursive: true, force: true });
await buildVariant('extension');
await buildVariant('harness');
console.log('built dist/extension and dist/harness');
