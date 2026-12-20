// A synthetic Go-generated vault served through the fixture GitHub API, for
// end-to-end tests of the real reader. Every key and value is throwaway.
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as openpgp from 'openpgp';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const SAMPLE_PASSPHRASE = 'passmesh-test';

/** Generates a fresh sample vault with the Go writer. Remove it with removeSampleVault. */
export async function createSampleVault({ writer = false } = {}) {
  const work = await mkdtemp(join(tmpdir(), 'passmesh-vault-'));
  const sampleDir = join(work, 'sample');
  await mkdir(join(work, 'gocache'));
  const generated = spawnSync(
    'go',
    [
      'test',
      './internal/vault',
      '-run',
      'TestSampleVault',
      '-args',
      '-sample',
      sampleDir,
      ...(writer ? ['-writer'] : []),
    ],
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

/** GitHub Data API fixture that runs the Go master inbox apply after a browser push. */
export function writerVaultApi(vault, writerPublicKey, options = {}) {
  let proposalBytes;
  let proposalId;
  let updated = false;
  let applyFailure = null;
  const requests = [];
  const sampleDir = join(vault.work, 'sample');
  const proposalPath = join(vault.work, 'browser-proposal.pgp');
  const writerPath = join(vault.work, 'browser-writer.asc');
  const goCache = join(vault.work, 'go-cache');
  const responder = async (request, response) => {
    const url = new URL(request.url ?? '/', 'https://api.localhost');
    const path = url.pathname;
    requests.push(`${request.method} ${path}`);
    options.onRequest?.(path);
    const json = (body, status = 200) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const body = await requestBody(request).catch((error) => {
      applyFailure = `mock request body failed: ${String(error)}`;
      return {};
    });
    if (path === `/repos/synthetic/vault/git/refs/heads/inbox/${vault.info.reader_id}` && request.method === 'GET')
      return response.writeHead(404).end('not found');
    if (path.endsWith('/git/blobs') && request.method === 'POST') {
      proposalBytes = Buffer.from(body.content, 'base64');
      return json({ sha: 'c'.repeat(40) });
    }
    if (path.endsWith('/git/trees') && request.method === 'POST') {
      const file = body.tree?.find((item) => typeof item.path === 'string' && item.path.startsWith('proposals/'));
      proposalId = file?.path?.slice('proposals/'.length, -'.pgp'.length);
      return json({ sha: 'd'.repeat(40) });
    }
    if (path.endsWith('/git/commits') && request.method === 'POST') return json({ sha: 'e'.repeat(40) });
    if (path.endsWith('/git/refs') && request.method === 'POST') {
      applyFailure = `ref handler entered (${Boolean(proposalBytes)}, ${proposalId ?? 'no proposal id'})`;
      if (!proposalBytes || !proposalId) {
        applyFailure = `proposal capture incomplete (bytes=${proposalBytes?.byteLength ?? 0}, id=${proposalId ?? 'missing'})`;
        return json({ message: 'proposal missing' }, 422);
      }
      let result;
      try {
        await mkdir(goCache, { recursive: true });
        await writeFile(proposalPath, proposalBytes);
        await writeFile(writerPath, writerPublicKey);
        result = spawnSync('go', ['test', './internal/vault', '-run', 'TestApplyBrowserProposalSample'], {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...process.env,
            GOCACHE: goCache,
            ...(options.forceConflict ? { PASSMESH_BROWSER_FORCE_CONFLICT: '1' } : {}),
            PASSMESH_BROWSER_SAMPLE_DIR: sampleDir,
            PASSMESH_BROWSER_PROPOSAL_FILE: proposalPath,
            PASSMESH_BROWSER_WRITER_PUBLIC_FILE: writerPath,
            PASSMESH_BROWSER_PROPOSAL_ID: proposalId,
          },
        });
      } catch (error) {
        applyFailure = `Go harness setup failed: ${String(error)}`;
        return json({ message: 'master fixture unavailable' }, 500);
      }
      if (result.status !== 0) {
        applyFailure = result.error?.message || result.stderr || result.stdout || `go test exited ${result.status}`;
        return json({ message: 'master rejected browser fixture proposal' }, 422);
      }
      updated = true;
      return json({ ref: body.ref, object: { sha: body.sha, type: 'commit' } }, 201);
    }
    if (path === '/repos/synthetic/vault/git/ref/heads/main')
      return json({ object: { type: 'commit', sha: updated ? 'b'.repeat(40) : 'a'.repeat(40) } });
    if (path === '/repos/synthetic/vault/contents/vault.json') return sendBytes(response, vault.vaultBytes);
    if (path.startsWith('/repos/synthetic/vault/contents/')) {
      const relative = path.slice('/repos/synthetic/vault/contents/'.length);
      const from = updated ? join(sampleDir, 'updated-repository', relative) : join(sampleDir, 'repository', relative);
      try {
        return sendBytes(response, await readFile(from));
      } catch {
        return response.writeHead(404).end('not found');
      }
    }
    if (path.endsWith('/git/refs')) applyFailure = `unhandled ref method ${request.method}`;
    return response.writeHead(404).end('not found');
  };
  Object.defineProperty(responder, 'applyFailure', { get: () => applyFailure });
  Object.defineProperty(responder, 'applied', { get: () => updated });
  Object.defineProperty(responder, 'requests', { get: () => [...requests] });
  return responder;
}

async function requestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Stores the vault's pinned, not yet approved enrollment from an extension page. */
export async function seedEnrollment(page, vault, overrides = {}) {
  await page.evaluate((record) => chrome.storage.local.set({ 'passmesh.enrollment.v1': record }), {
    ...vault.enrollment,
    ...overrides,
  });
}
