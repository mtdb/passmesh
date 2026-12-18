// A synthetic Go-generated vault served through the fixture GitHub API, for
// end-to-end tests of the real reader. Every key and value is throwaway.
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as openpgp from 'openpgp';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const SAMPLE_PASSPHRASE = 'passmesh-test';

/** Generates a fresh sample vault with the Go writer. Remove it with removeSampleVault. */
export async function createSampleVault() {
  const work = await mkdtemp(join(tmpdir(), 'passmesh-vault-'));
  const sampleDir = join(work, 'sample');
  await mkdir(join(work, 'gocache'));
  const generated = spawnSync(
    'go',
    ['test', './internal/vault', '-run', 'TestSampleVault', '-args', '-sample', sampleDir],
    { cwd: root, encoding: 'utf8', env: { ...process.env, GOCACHE: join(work, 'gocache') } },
  );
  if (generated.status !== 0) {
    await rm(work, { recursive: true, force: true });
    throw new Error(generated.stderr || generated.stdout || 'sample vault generation failed');
  }
  const info = JSON.parse(await readFile(join(sampleDir, 'sample.json'), 'utf8'));
  const repository = join(sampleDir, 'repository');
  const descriptor = info.entries[0];
  const lockedReaderKey = await openpgp.readPrivateKey({
    armoredKey: await readFile(join(sampleDir, 'keys/reader-ck.asc'), 'utf8'),
  });
  const catalogKey = await openpgp.decryptKey({ privateKey: lockedReaderKey, passphrase: SAMPLE_PASSPHRASE });
  return {
    work,
    info,
    entryId: descriptor.id,
    entryPath: descriptor.path,
    vaultBytes: await readFile(join(repository, 'vault.json')),
    catalogBytes: await readFile(join(repository, 'catalogs', `${info.reader_id}.pgp`)),
    entryBytes: await readFile(join(repository, 'entries', `${descriptor.id}.pgp`)),
    enrollment: {
      state: 'pending',
      repository: 'synthetic/vault',
      token: 'synthetic-old-token',
      deviceId: info.reader_id,
      deviceName: 'synthetic reader',
      group: 'work',
      catalogPublicKey: catalogKey.toPublic().armor(),
      catalogPrivateKey: catalogKey.armor(),
      secretPublicKey: '',
      secretPrivateKey: await readFile(join(sampleDir, 'keys/reader-sk.asc'), 'utf8'),
      requestJson: '{}',
      requestCode: 'test-only',
      masterFingerprint: info.master_fingerprint,
    },
  };
}

export async function removeSampleVault(vault) {
  if (vault) await rm(vault.work, { recursive: true, force: true });
}

export function sendBytes(response, data) {
  response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(data);
}

/**
 * Serves the vault at commit aaaa…; `onCatalog` may delay or replace the
 * catalog response and `onRequest` observes every API path.
 */
export function vaultApi(vault, options = {}) {
  return (request, response) => {
    const path = new URL(request.url ?? '/', 'https://api.localhost').pathname;
    options.onRequest?.(path);
    if (path === '/repos/synthetic/vault/git/ref/heads/main') {
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: { type: 'commit', sha: 'a'.repeat(40) } }));
    } else if (path === '/repos/synthetic/vault/contents/vault.json') {
      sendBytes(response, vault.vaultBytes);
    } else if (path === `/repos/synthetic/vault/contents/catalogs/${vault.info.reader_id}.pgp`) {
      if (options.onCatalog) options.onCatalog(response);
      else sendBytes(response, vault.catalogBytes);
    } else if (path === `/repos/synthetic/vault/contents/entries/${vault.entryId}.pgp`) {
      sendBytes(response, vault.entryBytes);
    } else {
      response.writeHead(404).end('not found');
    }
  };
}

/** Stores the vault's pinned, not yet approved enrollment from an extension page. */
export async function seedEnrollment(page, vault, overrides = {}) {
  await page.evaluate((record) => chrome.storage.local.set({ 'passmesh.enrollment.v1': record }), {
    ...vault.enrollment,
    ...overrides,
  });
}
