// Opt-in transport check against a private repository holding a synthetic sample vault.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const [repository, sampleDir, tokenFile] = process.argv.slice(2);
if (!repository || !sampleDir || !tokenFile || process.argv.length !== 5) {
  console.error('Usage: node scripts/check-github-live.mjs OWNER/REPO SAMPLE_DIR TOKEN_FILE');
  process.exit(2);
}
const sample = JSON.parse(await readFile(resolve(sampleDir, 'sample.json'), 'utf8'));
const token = (await readFile(tokenFile, 'utf8')).trim();
const bundle = await build({
  entryPoints: [new URL('../src/core/github.ts', import.meta.url).pathname],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { GitHubReader, parseRepository } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
);
const reader = new GitHubReader(parseRepository(repository), token);
const snapshot = await reader.sync(sample.reader_id);
const expected = async (path) => readFile(resolve(sampleDir, 'repository', path));
assert.deepEqual(Buffer.from(snapshot.vault), await expected('vault.json'));
assert.deepEqual(Buffer.from(snapshot.catalog), await expected(`catalogs/${sample.reader_id}.pgp`));
for (const entry of sample.entries) {
  const actual = await reader.fetchEntry(snapshot.commit, entry.id);
  assert.deepEqual(Buffer.from(actual), await expected(`entries/${entry.id}.pgp`));
}
console.log(`GitHub transport passed: pinned commit, vault, catalog and ${sample.entries.length} entries`);
