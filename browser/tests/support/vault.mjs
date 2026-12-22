// A synthetic Go-generated vault served through the fixture GitHub API, for
// end-to-end tests of the real reader. Every key and value is throwaway.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
  // Go's normal build cache, which the Go checks have already warmed: a fresh
  // cache per test compiled the vault package each time and could outlast a
  // test's timeout. -count=1 still runs the test every time.
  const generated = spawnSync(
    'go',
    [
      'test',
      '-count=1',
      './internal/vault',
      '-run',
      'TestSampleVault',
      '-args',
      '-sample',
      sampleDir,
      ...(writer ? ['-writer'] : []),
    ],
    { cwd: root, encoding: 'utf8' },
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

/**
 * GitHub Data API fixture that runs the Go master inbox apply after a browser push, or when the test
 * calls `applyNow` with `deferApply`. `onPublish` may answer the final request of a push itself.
 */
export function writerVaultApi(vault, writerPublicKey, options = {}) {
  const state = {
    proposalBytes: null,
    proposalId: null,
    updated: false,
    held: false,
    applyFailure: null,
    requests: [],
  };
  const paths = writerFixturePaths(vault);
  const responder = async (request, response) => {
    const url = new URL(request.url ?? '/', 'https://api.localhost');
    const path = url.pathname;
    state.requests.push(`${request.method} ${path}`);
    options.onRequest?.(path);
    const body = await requestBody(request).catch((error) => {
      state.applyFailure = `mock request body failed: ${String(error)}`;
      return {};
    });
    return dispatchWriterApi(request.method, path, body, response, vault, writerPublicKey, options, state, paths);
  };
  responder.applyNow = async () => {
    const failure = await applyWriterProposal(writerPublicKey, options, state, paths);
    state.updated = failure === null;
    // The master deletes the branch once it has published.
    if (failure === null) state.held = false;
    return failure;
  };
  Object.defineProperty(responder, 'applyFailure', { get: () => state.applyFailure });
  Object.defineProperty(responder, 'applied', { get: () => state.updated });
  Object.defineProperty(responder, 'requests', { get: () => [...state.requests] });
  return responder;
}

function writerFixturePaths(vault) {
  return {
    sampleDir: join(vault.work, 'sample'),
    proposalPath: join(vault.work, 'browser-proposal.pgp'),
    writerPath: join(vault.work, 'browser-writer.asc'),
  };
}

async function dispatchWriterApi(method, path, body, response, vault, publicKey, options, state, paths) {
  const routes = [
    () => handleInboxRead(method, path, vault, response, state),
    () => handleWriterBlob(method, path, body, response, state),
    () => handleWriterTree(method, path, body, response, state),
    () => handleWriterCommit(method, path, response),
    () => handleWriterPublish(method, path, body, response, publicKey, options, state, paths),
    () => handleWriterRead(path, response, vault, state, paths),
  ];
  for (const route of routes) {
    const result = await route();
    if (result !== null) return result;
  }
  return response.writeHead(404).end('not found');
}

function handleInboxRead(method, path, vault, response, state) {
  if (method !== 'GET') return null;
  const base = '/repos/synthetic/vault/git';
  if (path === `${base}/ref/heads/inbox/${vault.info.reader_id}`)
    return state.held
      ? jsonResponse(response, { object: { type: 'commit', sha: 'e'.repeat(40) } })
      : response.writeHead(404).end('not found');
  if (path === `${base}/commits/${'e'.repeat(40)}`) return jsonResponse(response, { tree: { sha: 'd'.repeat(40) } });
  if (path === `${base}/trees/${'d'.repeat(40)}`)
    return jsonResponse(response, { tree: [{ path: `proposals/${state.proposalId}.pgp` }], truncated: false });
  return null;
}

function handleWriterBlob(method, path, body, response, state) {
  if (method !== 'POST' || !path.endsWith('/git/blobs')) return null;
  state.proposalBytes = Buffer.from(body.content, 'base64');
  return jsonResponse(response, { sha: 'c'.repeat(40) });
}

function handleWriterTree(method, path, body, response, state) {
  if (method !== 'POST' || !path.endsWith('/git/trees')) return null;
  const file = body.tree?.find((item) => typeof item.path === 'string' && item.path.startsWith('proposals/'));
  state.proposalId = file?.path?.slice('proposals/'.length, -'.pgp'.length);
  return jsonResponse(response, { sha: 'd'.repeat(40) });
}

function handleWriterCommit(method, path, response) {
  if (method !== 'POST' || !path.endsWith('/git/commits')) return null;
  return jsonResponse(response, { sha: 'e'.repeat(40) });
}

async function handleWriterPublish(method, path, body, response, publicKey, options, state, paths) {
  if (method !== 'POST' || !path.endsWith('/git/refs')) return null;
  if (options.onPublish?.(response)) return response;
  if (options.deferApply) state.held = true;
  else {
    const failure = await applyWriterProposal(publicKey, options, state, paths);
    if (failure !== null) return jsonResponse(response, failure.body, failure.status);
    state.updated = true;
  }
  return jsonResponse(response, { ref: body.ref, object: { sha: body.sha, type: 'commit' } }, 201);
}

async function applyWriterProposal(publicKey, options, state, paths) {
  if (!state.proposalBytes || !state.proposalId) {
    state.applyFailure = `proposal capture incomplete (bytes=${state.proposalBytes?.byteLength ?? 0}, id=${state.proposalId ?? 'missing'})`;
    return { status: 422, body: { message: 'proposal missing' } };
  }
  try {
    await writeFile(paths.proposalPath, state.proposalBytes);
    await writeFile(paths.writerPath, publicKey);
  } catch (error) {
    state.applyFailure = `Go harness setup failed: ${String(error)}`;
    return { status: 500, body: { message: 'master fixture unavailable' } };
  }
  const result = runGoApply(paths, state, options);
  if (result.status !== 0) {
    state.applyFailure = result.error?.message || result.stderr || result.stdout || `go test exited ${result.status}`;
    return { status: 422, body: { message: 'master rejected browser fixture proposal' } };
  }
  return null;
}

function runGoApply(paths, state, options) {
  // Go's warm build cache keeps the apply within the extension's 20-second
  // GitHub request timeout; -count=1 makes the apply run every time, because
  // the test cache does not track the repository it changes.
  return spawnSync('go', ['test', '-count=1', './internal/vault', '-run', 'TestApplyBrowserProposalSample'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      ...(options.forceConflict ? { PASSMESH_BROWSER_FORCE_CONFLICT: '1' } : {}),
      PASSMESH_BROWSER_SAMPLE_DIR: paths.sampleDir,
      PASSMESH_BROWSER_PROPOSAL_FILE: paths.proposalPath,
      PASSMESH_BROWSER_WRITER_PUBLIC_FILE: paths.writerPath,
      PASSMESH_BROWSER_PROPOSAL_ID: state.proposalId,
    },
  });
}

async function handleWriterRead(path, response, vault, state, paths) {
  if (path === '/repos/synthetic/vault/git/ref/heads/main') {
    const sha = state.updated ? 'b'.repeat(40) : 'a'.repeat(40);
    return jsonResponse(response, { object: { type: 'commit', sha } });
  }
  if (path === '/repos/synthetic/vault/contents/vault.json') return sendBytes(response, vault.vaultBytes);
  if (!path.startsWith('/repos/synthetic/vault/contents/')) return null;
  const relative = path.slice('/repos/synthetic/vault/contents/'.length);
  const snapshot = state.updated ? 'updated-repository' : 'repository';
  try {
    return sendBytes(response, await readFile(join(paths.sampleDir, snapshot, relative)));
  } catch {
    return response.writeHead(404).end('not found');
  }
}

function jsonResponse(response, body, status = 200) {
  return response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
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
