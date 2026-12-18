import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile, readdir, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as openpgp from 'openpgp';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';

async function load(path) {
  const result = await build({ entryPoints: [new URL(path, import.meta.url).pathname], bundle: true, format: 'esm', platform: 'node', write: false });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}

test('strict JSON rejects duplicate keys, malformed UTF-8 and trailing data', async () => {
  const { parseStrictJson } = await load('../src/core/strict-json.ts');
  assert.throws(() => parseStrictJson(new TextEncoder().encode('{"a":1,"a":2}'), 100));
  assert.throws(() => parseStrictJson(new Uint8Array([0xff]), 100));
  assert.throws(() => parseStrictJson(new TextEncoder().encode('{} true'), 100));
  assert.throws(() => parseStrictJson(new TextEncoder().encode('{"x":"\\ud800"}'), 100));
  assert.equal(parseStrictJson(new TextEncoder().encode('{"__proto__":{"polluted":true}}'), 100)['__proto__'].polluted, true);
});

test('catalog and entry validate Core bindings and rollback tuple', async () => {
  const core = await load('../src/core/format.ts');
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const hash = 'a'.repeat(64);
  const json = (v) => new TextEncoder().encode(JSON.stringify(v));
  const catalog = core.parseCatalog(json({ schema: 1, kind: 'catalog', device_id: id, generation: 1, issued_at: '2026-12-17T00:00:00Z', entries: [{ id, path: 'example/login', sha256: hash, fields: ['username', 'password'] }] }), id);
  assert.equal(catalog.entries[0].path, 'example/login');
  assert.throws(() => core.parseCatalog(json({ schema: 1, kind: 'catalog', device_id: id, generation: 0, issued_at: '2026-12-17T00:00:00Z', entries: [] }), id));
  for (const issuedAt of ['2026', '2026-12-17', '2026-12-17T00:00:00', '2026-12-17T25:00:00Z', '2026-13-17T00:00:00Z', '2026-02-30T00:00:00Z', '2025-02-29T00:00:00Z']) {
    assert.throws(() => core.parseCatalog(json({ schema: 1, kind: 'catalog', device_id: id, generation: 1, issued_at: issuedAt, entries: [] }), id), `reject non-RFC3339 timestamp ${issuedAt}`);
  }
  assert.equal(core.parseCatalog(json({ schema: 1, kind: 'catalog', device_id: id, generation: 1, issued_at: '2024-02-29T00:00:00Z', entries: [] }), id).issued_at, '2024-02-29T00:00:00Z');
  assert.throws(() => core.parseEntry(json({ schema: 1, kind: 'entry', id, path: 'example/login', fields: [{ name: 'password', value: 'secret' }, { name: 'username', value: 'user' }] }), catalog.entries[0]));
  assert.throws(() => core.checkRollback({ generation: 3, catalogHash: hash }, { generation: 2, catalogHash: hash }));
  assert.throws(() => core.checkRollback({ generation: 3, catalogHash: hash }, { generation: 3, catalogHash: 'b'.repeat(64) }));
});

test('TOTP follows RFC 6238 and supports URI settings', async () => {
  const { otpCode, otpPeriod } = await load('../src/core/otp.ts');
  assert.equal(await otpCode('otpauth://totp/x?digits=8&secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', new Date(59000)), '94287082');
  assert.equal(await otpCode('otpauth://totp/x?digits=8&algorithm=SHA256&secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA====', new Date(59000)), '46119246');
  assert.equal(await otpPeriod('otpauth://totp/demo?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&period=60'), 60);
  await assert.rejects(otpCode('invalid0', new Date()));
});

test('repository identifiers are normalized and reject untrusted hosts/paths', async () => {
  const { parseRepository } = await load('../src/core/github.ts');
  assert.deepEqual(parseRepository('https://github.com/acme/vault.git'), { owner: 'acme', name: 'vault' });
  assert.deepEqual(parseRepository('acme/vault'), { owner: 'acme', name: 'vault' });
  assert.deepEqual(parseRepository('https://github.com/acme/vault_name.git'), { owner: 'acme', name: 'vault_name' });
  for (const value of ['https://evil.example/acme/vault', 'https://user@github.com/acme/vault', 'acme/../vault', 'acme/vault/extra']) assert.throws(() => parseRepository(value));
});

test('secret session enforces absolute expiry, one-use timeout and operation invalidation', async () => {
  const { SecretSession, SessionError } = await load('../src/background/session.ts');
  let time = 10;
  let unlocks = 0;
  const session = new SecretSession(async (passphrase) => {
    unlocks++;
    if (passphrase !== 'synthetic-passphrase') throw new SessionError('invalid-passphrase');
    return { key: 'synthetic-key' };
  }, 60_000, () => time);
  await assert.rejects(session.unlock(''), (error) => error.code === 'invalid-passphrase');
  await session.unlock('synthetic-passphrase');
  assert.equal(session.unlocked, true);
  assert.equal(session.remainingMs, 60_000);
  assert.equal(session.deadline, time + 60_000);
  assert.equal(await session.withKey(null, async (key) => key.key), 'synthetic-key');
  time += 30_000;
  assert.equal(session.remainingMs, 30_000);
  time += 30_001;
  assert.equal(session.unlocked, false);
  assert.equal(session.remainingMs, 0);
  assert.equal(session.deadline, time - 1);
  await assert.rejects(session.withKey(null, async () => 'secret'), (error) => error.code === 'locked');

  const oneUse = new SecretSession(async () => ({ key: 'ephemeral' }), 0, () => time);
  assert.equal(oneUse.remainingMs, 0);
  await assert.rejects(oneUse.withKey(null, async () => 'secret'), (error) => error.code === 'locked');
  assert.equal(await oneUse.withKey('pass', async (key) => key.key), 'ephemeral');
  assert.equal(unlocks, 1);

  for (const timeout of [0, 60_000]) {
    let resolveKey;
    let wiped = 0;
    let operations = 0;
    const derived = new Promise((resolve) => { resolveKey = resolve; });
    const racing = new SecretSession(async () => derived, timeout, () => time, () => { wiped++; });
    const pending = timeout === 0
      ? racing.withKey('pass', async () => { operations++; return 'secret'; })
      : racing.unlock('pass');
    await Promise.resolve();
    racing.lock();
    resolveKey({ key: 'late-key' });
    await assert.rejects(pending, (error) => error.code === 'invalidated');
    assert.equal(wiped, 1, 'a key derived after invalidation is wiped');
    assert.equal(operations, 0, 'one-use operations do not start with a stale key');
  }

  let release;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const pending = session.withKey('synthetic-passphrase', () => new Promise((resolve) => { release = resolve; markStarted(); }));
  await started;
  session.lock();
  release('late result');
  await assert.rejects(pending, (error) => error.code === 'invalidated');
  assert.equal(session.unlocked, false);
});

test('GitHub transport pins every read to one commit and keeps credentials out of URLs', async () => {
  const { GitHubReader, parseRepository } = await load('../src/core/github.ts');
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const sha = 'a'.repeat(40);
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    requests.push({ url, init });
    if (url.pathname.endsWith('/git/ref/heads/main')) return new Response(JSON.stringify({ object: { type: 'commit', sha } }), { status: 200 });
    if (url.pathname.endsWith('/contents/vault.json')) return new Response('{"schema":1}', { status: 200 });
    if (url.pathname.endsWith(`/contents/catalogs/${id}.pgp`)) return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    if (url.pathname.endsWith(`/contents/entries/${id}.pgp`)) return new Response(new Uint8Array([4, 5]), { status: 200 });
    return new Response('', { status: 404 });
  };
  try {
    const reader = new GitHubReader(parseRepository('acme/vault'), 'synthetic-token');
    const snapshot = await reader.sync(id);
    assert.equal(snapshot.commit, sha);
    assert.deepEqual([...snapshot.catalog], [1, 2, 3]);
    const entry = await reader.fetchEntry(sha, id);
    assert.deepEqual([...entry], [4, 5]);
    assert.equal(requests.length, 4);
    for (const { url, init } of requests) {
      assert.equal(url.origin, 'https://api.github.com');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, 'Bearer synthetic-token');
      assert.equal(url.href.includes('synthetic-token'), false);
    }
    assert.equal(requests[0].url.searchParams.get('ref'), null, 'ref is resolved before Contents requests');
    for (const { url, init } of requests.slice(1)) assert.equal(url.searchParams.get('ref'), sha);
    assert.equal(requests[1].init.headers.Accept, 'application/vnd.github.raw+json');
  } finally { globalThis.fetch = originalFetch; }
});

test('GitHub transport rejects unsafe paths, redirects, authorization failures and oversized streams', async () => {
  const { GitHubError, GitHubReader, parseRepository } = await load('../src/core/github.ts');
  const reader = new GitHubReader(parseRepository('acme/vault'), 'synthetic-token');
  const originalFetch = globalThis.fetch;
  try {
    assert.throws(() => reader.fetchEntry('a'.repeat(40), '../vault.json.pgp'), GitHubError);
    globalThis.fetch = async () => { throw new TypeError('redirect blocked'); };
    await assert.rejects(reader.fetchEntry('a'.repeat(40), '123e4567-e89b-42d3-a456-426614174000'), (error) => error.code === 'network');
    globalThis.fetch = async () => new Response('', { status: 401 });
    await assert.rejects(reader.fetchEntry('a'.repeat(40), '123e4567-e89b-42d3-a456-426614174000'), (error) => error.code === 'invalid-token');
    globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 256 * 1024 + 1)); controller.close(); } }), { status: 200 });
    await assert.rejects(reader.fetchEntry('a'.repeat(40), '123e4567-e89b-42d3-a456-426614174000'), (error) => error.code === 'too-large');
  } finally { globalThis.fetch = originalFetch; }
});

test('OpenPGP.js reads Go sample vault and rejects every adversarial crypto fixture', async () => {
  const work = await mkdtemp(join(tmpdir(), 'passmesh-browser-core-'));
  const temp = join(work, 'sample');
  const root = resolve(new URL('../..', import.meta.url).pathname);
  const gocache = join(work, 'gocache'); await mkdir(gocache);
  let cryptoDir;
  let browser, server;
  try {
  const generated = spawnSync('go', ['test', './internal/vault', '-run', 'TestSampleVault', '-args', '-sample', temp], { cwd: root, encoding: 'utf8', env: { ...process.env, GOCACHE: gocache } });
  assert.equal(generated.status, 0, generated.stderr || generated.stdout);
  cryptoDir = await mkdtemp(join(new URL('.', import.meta.url).pathname, '.core-test-'));
  const cryptoFile = join(cryptoDir, 'crypto.mjs');
  await build({ entryPoints: [new URL('../src/core/crypto.ts', import.meta.url).pathname], bundle: true, format: 'esm', platform: 'node', external: ['openpgp'], outfile: cryptoFile });
  const crypto = await import(`${pathToFileURL(cryptoFile).href}?v=${Date.now()}`);
  const format = await load('../src/core/format.ts');
  const sample = JSON.parse(await readFile(join(temp, 'sample.json'), 'utf8'));
  const readKey = async (name) => openpgp.readPrivateKey({ armoredKey: await readFile(join(temp, 'keys', name), 'utf8') });
  const masterPublic = await crypto.parsePublicKey(await readFile(join(temp, 'repository', 'vault.json'), 'utf8').then((s) => JSON.parse(s).master_public_key));
  const readerCK = await openpgp.decryptKey({ privateKey: await readKey('reader-ck.asc'), passphrase: 'passmesh-test' });
  const readerSK = await openpgp.decryptKey({ privateKey: await readKey('reader-sk.asc'), passphrase: 'passmesh-test' });
  const masterPrivate = await openpgp.decryptKey({ privateKey: await readKey('master-sk.asc'), passphrase: 'passmesh-test' });
  const unrelated = await openpgp.generateKey({ type: 'ecc', curve: 'ed25519Legacy', userIDs: [{ name: 'synthetic' }], subkeys: [{ curve: 'curve25519Legacy' }] });
  const unrelatedPrivate = await openpgp.readPrivateKey({ armoredKey: unrelated.privateKey });
  const multiplySigned = await openpgp.encrypt({
    message: await openpgp.createMessage({ binary: new TextEncoder().encode('synthetic multi-signature payload') }),
    encryptionKeys: readerCK.toPublic(), signingKeys: [masterPrivate, unrelatedPrivate], format: 'binary',
  });
  await assert.rejects(crypto.decryptVerified(new Uint8Array(multiplySigned), readerCK, masterPublic), /signature count/,
    'a valid master signature plus any extra signature must be rejected');
  const catalogCipher = new Uint8Array(await readFile(join(temp, 'repository', 'catalogs', `${sample.reader_id}.pgp`)));
  const plainCatalog = await crypto.decryptVerified(catalogCipher, readerCK, masterPublic);
  const catalog = format.parseCatalog(plainCatalog, sample.reader_id);
  const entryDescriptor = catalog.entries.find((item) => item.path === sample.entries[0].path);
  assert.ok(entryDescriptor);
  // Exercise the trusted background entry point against a mocked GitHub API.
  const backgroundModule = join(new URL('.', import.meta.url).pathname, '.sync-integration.mjs');
  await build({ entryPoints: [new URL('../src/background/sync.ts', import.meta.url).pathname], bundle: true, format: 'esm', platform: 'node', external: ['openpgp'], outfile: backgroundModule });
  const background = await import(`${pathToFileURL(backgroundModule).href}?v=${Date.now()}`);
  const storage = new Map();
  let deferredEnrollmentRead = false, enrollmentReadGate = null, enrollmentReadStarted = null;
  const enrollment = {
    state: 'pending', repository: 'synthetic/vault', token: 'synthetic-token', deviceId: sample.reader_id,
    deviceName: 'synthetic reader', group: 'synthetic', catalogPublicKey: '',
    catalogPrivateKey: readerCK.armor(),
    secretPublicKey: '', secretPrivateKey: await readFile(join(temp, 'keys', 'reader-sk.asc'), 'utf8'),
    requestJson: '{}', requestCode: 'synthetic', masterFingerprint: sample.master_fingerprint,
  };
  storage.set('passmesh.enrollment.v1', enrollment);
  globalThis.chrome = { storage: { local: { setAccessLevel: async () => {}, get: async (key) => {
    if (key === 'passmesh.enrollment.v1' && deferredEnrollmentRead) {
      deferredEnrollmentRead = false; enrollmentReadStarted?.(); await enrollmentReadGate;
    }
    return { [key]: storage.get(key) };
  }, set: async (items) => { for (const [key, value] of Object.entries(items)) storage.set(key, value); } }, session: { setAccessLevel: async () => {} } } };
  const vaultBytes = new Uint8Array(await readFile(join(temp, 'repository', 'vault.json')));
  let activeFetches = 0, maxFetches = 0, currentCatalog = catalogCipher;
  let currentEntry = new Uint8Array(await readFile(join(temp, 'repository', 'entries', `${catalog.entries[0].id}.pgp`)));
  let fetchGate = null, fetchStarted = null;
  globalThis.fetch = async (input) => {
    activeFetches++; maxFetches = Math.max(maxFetches, activeFetches);
    if (fetchGate) { fetchStarted?.(); await fetchGate; }
    await new Promise((resolve) => setTimeout(resolve, 5));
    const url = new URL(input);
    let response;
    if (url.pathname.endsWith('/git/ref/heads/main')) response = Response.json({ object: { type: 'commit', sha: 'a'.repeat(40) } });
    else if (url.pathname.endsWith('/contents/vault.json')) response = new Response(vaultBytes);
    else if (url.pathname.endsWith(`/contents/catalogs/${sample.reader_id}.pgp`)) response = new Response(currentCatalog);
    else if (url.pathname.endsWith(`/contents/entries/${catalog.entries[0].id}.pgp`)) response = new Response(currentEntry);
    else response = new Response('', { status: 404 });
    activeFetches--; return response;
  };
  assert.deepEqual(await Promise.all([background.syncVault(), background.syncVault()]), [
    { ok: true, status: 'synced' }, { ok: true, status: 'synced' },
  ]);
  assert.equal(maxFetches, 2, 'only the vault and catalog reads from one sync may overlap');
  assert.equal(background.syncedCatalog().entries.length, catalog.entries.length);
  assert.equal(JSON.stringify(storage.get('passmesh.rollback.v1')).includes(catalog.entries[0].path), false, 'catalog plaintext must not be persisted');
  const opened = await background.readEntry(entryDescriptor.id, 'passmesh-test');
  assert.deepEqual(opened.fields, sample.entries[0].fields);
  for (const signer of ['entry-signed-by-ck', 'entry-signed-by-sk']) {
    currentEntry = new Uint8Array(await readFile(join(temp, 'rejected', signer, 'entries', `${entryDescriptor.id}.pgp`)));
    const rejectedEntry = await background.readEntry(entryDescriptor.id);
    assert.equal(rejectedEntry, null, `${signer} ciphertext must fail the accepted catalog hash without releasing fields`);
  }
  currentEntry = new Uint8Array(await readFile(join(temp, 'repository', 'entries', `${entryDescriptor.id}.pgp`)));
  currentCatalog = catalogCipher;
  let releaseFetch;
  fetchGate = new Promise((resolve) => { releaseFetch = resolve; });
  const started = new Promise((resolve) => { fetchStarted = resolve; });
  const syncing = background.syncVault();
  await started;
  assert.deepEqual(await background.unlockVault('passmesh-test'), { ok: false }, 'unlock is rejected during sync');
  releaseFetch(); fetchGate = null; fetchStarted = null;
  assert.deepEqual(await syncing, { ok: true, status: 'synced' });
  assert.equal(await background.readEntry(entryDescriptor.id), null, 'sync completion leaves SK locked');
  const raceModule = join(new URL('.', import.meta.url).pathname, '.sync-race.mjs');
  await build({ entryPoints: [new URL('../src/background/sync.ts', import.meta.url).pathname], bundle: true, format: 'esm', platform: 'node', external: ['openpgp'], outfile: raceModule });
  const raceBackground = await import(`${pathToFileURL(raceModule).href}?v=${Date.now()}`);
  let releaseEnrollmentRead;
  enrollmentReadGate = new Promise((resolve) => { releaseEnrollmentRead = resolve; });
  deferredEnrollmentRead = true;
  const enrollmentRead = new Promise((resolve) => { enrollmentReadStarted = resolve; });
  const lateUnlock = raceBackground.unlockVault('passmesh-test');
  await enrollmentRead;
  assert.deepEqual(await raceBackground.syncVault(), { ok: true, status: 'synced' });
  releaseEnrollmentRead(); enrollmentReadGate = null; enrollmentReadStarted = null;
  assert.deepEqual(await lateUnlock, { ok: false }, 'unlock started before sync cannot install a key after sync');
  assert.deepEqual(await raceBackground.secretSessionState(), { ok: true, unlocked: false, timeoutMs: 300_000, remainingMs: 0, expiresAt: 0 });
  await rm(raceModule, { force: true });
  for (const signer of ['signed-by-ck', 'signed-by-sk']) {
    currentCatalog = new Uint8Array(await readFile(join(temp, 'rejected', signer, 'catalogs', `${sample.reader_id}.pgp`)));
    assert.deepEqual(await background.syncVault(), { ok: false, status: 'error' }, `${signer} must be rejected`);
    assert.equal(background.syncedCatalog(), null, 'failed sync must release no catalog');
  }
  currentCatalog = catalogCipher;
  storage.delete('passmesh.rollback.v1');
  assert.deepEqual(await background.syncVault(), { ok: false, status: 'error' }, 'missing rollback state after prior sync must fail closed');
  await rm(backgroundModule, { force: true });
  const catalogHash = await format.sha256(catalogCipher);
  const entryCipher = new Uint8Array(await readFile(join(temp, 'repository', 'entries', `${entryDescriptor.id}.pgp`)));
  assert.equal(await format.sha256(entryCipher), entryDescriptor.sha256);
  const plainEntry = await crypto.decryptVerified(entryCipher, readerSK, masterPublic, 1024 * 1024);
  assert.deepEqual(format.parseEntry(plainEntry, entryDescriptor), sample.entries[0]);

  // Exercise the browser-target bundle itself: Node's OpenPGP runtime uses a
  // different legacy-curve backend, so this catches packaging/runtime drift.
  const browserBundle = join(work, 'browser-crypto.js');
  await build({ entryPoints: [new URL('../src/core/crypto.ts', import.meta.url).pathname], bundle: true, format: 'iife', platform: 'browser', globalName: 'PassmeshCrypto', outfile: browserBundle });
  server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><meta charset="utf-8"><title>crypto fixture</title>'); });
  await new Promise((resolveListen, rejectListen) => { server.once('error', rejectListen); server.listen(0, '127.0.0.1', resolveListen); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  browser = await chromium.launch({ headless: true, executablePath: process.env.PASSMESH_CHROMIUM ?? '/usr/bin/chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.addScriptTag({ path: browserBundle });
  const browserPlain = await page.evaluate(async ({ key, pub, cipher }) => {
    const privateKey = await globalThis.PassmeshCrypto.unlockPrivateKey(key, 'passmesh-test');
    const master = await globalThis.PassmeshCrypto.parsePublicKey(pub);
    const data = await globalThis.PassmeshCrypto.decryptVerified(new Uint8Array(cipher), privateKey, master);
    return btoa(String.fromCharCode(...data));
  }, {
    key: await readFile(join(temp, 'keys', 'reader-ck.asc'), 'utf8'),
    pub: JSON.parse(await readFile(join(temp, 'repository', 'vault.json'), 'utf8')).master_public_key,
    cipher: [...catalogCipher],
  });
  assert.equal(browserPlain, Buffer.from(plainCatalog).toString('base64'));

  const rejected = await readdir(join(temp, 'rejected'));
  for (const name of rejected) {
    if (name.startsWith('entry-') || sample.rejected[name]?.stage !== 'join') continue;
    const path = join(temp, 'rejected', name, 'catalogs', `${sample.reader_id}.pgp`);
    await assert.rejects(async () => {
      const ciphertext = new Uint8Array(await readFile(path));
      const plaintext = await crypto.decryptVerified(ciphertext, readerCK, masterPublic);
      format.parseCatalog(plaintext, sample.reader_id);
    }, `catalog fixture should reject: ${name}`);
  }
  for (const name of rejected) {
    if (sample.rejected[name]?.stage !== 'sync') continue;
    const path = join(temp, 'rejected', name, 'catalogs', `${sample.reader_id}.pgp`);
    const ciphertext = new Uint8Array(await readFile(path));
    const plaintext = await crypto.decryptVerified(ciphertext, readerCK, masterPublic);
    const changedCatalog = format.parseCatalog(plaintext, sample.reader_id);
    const changedHash = await format.sha256(ciphertext);
    assert.throws(() => format.checkRollback({ generation: catalog.generation, catalogHash }, { generation: changedCatalog.generation, catalogHash: changedHash }), `rollback fixture should reject: ${name}`);
  }
  for (const name of rejected.filter((n) => n.startsWith('entry-'))) {
    const path = join(temp, 'rejected', name, 'entries', `${entryDescriptor.id}.pgp`);
    if (name === 'entry-wrong-hash') {
      const ciphertext = new Uint8Array(await readFile(path));
      assert.notEqual(await format.sha256(ciphertext), entryDescriptor.sha256, 'wrong-hash fixture must fail the catalog hash binding');
      continue;
    }
    await assert.rejects(async () => {
      const ciphertext = new Uint8Array(await readFile(path));
      const plaintext = await crypto.decryptVerified(ciphertext, readerSK, masterPublic, 1024 * 1024);
      format.parseEntry(plaintext, entryDescriptor);
    }, `entry fixture should reject: ${name}`);
  }
  } finally {
  if (browser) await browser.close();
  if (server) await new Promise((resolveClose) => server.close(resolveClose));
  if (cryptoDir) await rm(cryptoDir, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
  }
});

test('Go accepts browser-generated OpenPGP v4 enrollment keys', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'passmesh-browser-key-'));
  try {
  const [ck, sk] = await Promise.all(['ck', 'sk'].map(() => openpgp.generateKey({
    type: 'ecc', curve: 'ed25519Legacy', userIDs: [{ name: 'passmesh' }],
    subkeys: [{ curve: 'curve25519Legacy' }], format: 'armored',
  })));
  const request = {
    schema: 1, kind: 'request', device_id: randomUUID(), name: 'browser-test',
    ck: ck.publicKey, sk: sk.publicKey,
  };
  const requestPath = join(temp, 'request.json');
  await writeFile(requestPath, JSON.stringify(request));
  const root = resolve(new URL('../..', import.meta.url).pathname);
  await mkdir(join(temp, 'gocache'));
  const result = spawnSync('go', ['test', './internal/format', '-run', 'TestBrowserGeneratedRequest'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, GOCACHE: join(temp, 'gocache'), PASSMESH_BROWSER_REQUEST_FILE: requestPath },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
  await rm(temp, { recursive: true, force: true });
  }
});

test('broker drops in-flight authorization after a newer request or sync invalidation', async () => {
  const savedChrome = globalThis.chrome;
  const tabsMessages = [];
  let listener;
  globalThis.chrome = {
    runtime: {
      id: 'test-extension',
      getURL: () => 'chrome-extension://test-extension/',
      onMessage: { addListener: (value) => { listener = value; } },
    },
    permissions: { contains: async () => true },
    action: { openPopup: async () => undefined },
    tabs: { sendMessage: async (...args) => { tabsMessages.push(args); return { ok: true, filled: ['username'], skipped: 0 }; } },
  };
  try {
    const broker = await load('../src/background/broker.ts');
    let resolveCount = 0;
    const starts = Array.from({ length: 2 }, () => {
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      return { promise, resolve };
    });
    const releases = [];
    const provider = {
      availability: () => ({ username: true, password: false, totp: false }),
      candidates: () => [{ entryId: 'entry-one', label: 'example/login' }],
      resolve: () => {
        const index = resolveCount++;
        starts[index].resolve();
        return new Promise((resolve) => { releases[index] = resolve; });
      },
    };
    broker.startBroker({ provider, fields: ['username', 'password', 'totp'] });
    const pageSender = {
      id: 'test-extension', tab: { id: 1, windowId: 1, url: 'https://example.test/login' },
      frameId: 0, documentId: 'doc-1', origin: 'https://example.test', documentLifecycle: 'active',
    };
    const popupSender = {
      id: 'test-extension', origin: 'null',
      url: 'chrome-extension://test-extension/popup.html',
    };
    const send = (message, sender) => new Promise((resolve) => listener(message, sender, resolve));
    assert.deepEqual(await send({ type: 'passmesh:request-fill', targetId: randomUUID(), fields: ['username'] }, pageSender), { accepted: true });
    const pending = await send({ type: 'passmesh:get-pending' }, popupSender);
    const auth = send({ type: 'passmesh:authorize', requestId: pending.requestId, entryId: 'entry-one' }, popupSender);
    await starts[0].promise;
    assert.deepEqual(await send({ type: 'passmesh:request-fill', targetId: randomUUID(), fields: ['username'] }, pageSender), { accepted: true });
    releases[0]({ username: 'synthetic-user' });
    assert.deepEqual(await auth, { ok: false, reason: 'request-expired' });
    assert.equal(tabsMessages.length, 0);

    const pending2 = await send({ type: 'passmesh:get-pending' }, popupSender);
    const auth2 = send({ type: 'passmesh:authorize', requestId: pending2.requestId, entryId: 'entry-one' }, popupSender);
    await starts[1].promise;
    broker.invalidatePendingAuthorization();
    releases[1]({ username: 'synthetic-user' });
    assert.deepEqual(await auth2, { ok: false, reason: 'request-expired' });
    assert.equal(tabsMessages.length, 0);
  } finally {
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

test('broker rejects provider values outside the fields requested by the user', async () => {
  const savedChrome = globalThis.chrome;
  let listener;
  globalThis.chrome = {
    runtime: {
      id: 'test-extension',
      getURL: () => 'chrome-extension://test-extension/',
      onMessage: { addListener: (value) => { listener = value; } },
    },
    permissions: { contains: async () => true },
    action: { openPopup: async () => undefined },
    tabs: { sendMessage: async () => assert.fail('unexpected fill message') },
  };
  try {
    const broker = await load('../src/background/broker.ts');
    const provider = {
      availability: () => ({ username: true, password: true, totp: false }),
      candidates: () => [{ entryId: 'entry-one', label: 'example/login' }],
      resolve: async () => ({ username: 'synthetic-user', password: 'synthetic-password' }),
    };
    broker.startBroker({ provider, fields: ['username', 'password', 'totp'] });
    const pageSender = {
      id: 'test-extension', tab: { id: 1, windowId: 1, url: 'https://example.test/login' },
      frameId: 0, documentId: 'doc-1', origin: 'https://example.test', documentLifecycle: 'active',
    };
    const popupSender = {
      id: 'test-extension', origin: 'null',
      url: 'chrome-extension://test-extension/popup.html',
    };
    const send = (message, sender) => new Promise((resolve) => listener(message, sender, resolve));
    assert.deepEqual(await send({ type: 'passmesh:request-fill', targetId: randomUUID(), fields: ['username'] }, pageSender), { accepted: true });
    const pending = await send({ type: 'passmesh:get-pending' }, popupSender);
    const result = await send({ type: 'passmesh:authorize', requestId: pending.requestId, entryId: 'entry-one' }, popupSender);
    assert.deepEqual(result, { ok: false, reason: 'entry-not-allowed' });
  } finally {
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

test('Passmesh provider requires an exact local origin binding and verified catalog entry', async () => {
  const savedChrome = globalThis.chrome;
  const data = new Map();
  globalThis.chrome = { storage: { local: {
    get: async (key) => ({ [key]: data.get(key) }),
    set: async (record) => { for (const [key, value] of Object.entries(record)) data.set(key, value); },
  }, session: { setAccessLevel: async () => {} } } };
  try {
    const { OriginMappingStore } = await load('../src/background/origin-mappings.ts');
    const { PassmeshCredentialProvider } = await load('../src/background/passmesh-provider.ts');
    const id = '123e4567-e89b-42d3-a456-426614174000';
    const otherId = '123e4567-e89b-42d3-a456-426614174001';
    const catalog = { schema: 1, kind: 'catalog', device_id: id, generation: 1, issued_at: '2026-12-17T00:00:00Z', entries: [
      { id, path: 'example/login', sha256: 'a'.repeat(64), fields: ['username', 'password'] },
      { id: otherId, path: 'example/backup', sha256: 'b'.repeat(64), fields: ['password'] },
    ] };
    const store = new OriginMappingStore();
    await store.set('https://example.test', id, 'example/login');
    await store.set('https://example.test', otherId, 'example/backup');
    await assert.rejects(store.set('https://sub.example.test/path', id, 'example/login'));
    let reads = 0;
    const reader = {
      syncedCatalog: () => catalog,
      readEntry: async (entryId) => {
        reads++;
        return entryId === id ? { schema: 1, kind: 'entry', id, path: 'example/login', fields: [
          { name: 'username', value: 'synthetic-user' }, { name: 'password', value: 'synthetic-password' },
        ] } : null;
      },
    };
    const provider = new PassmeshCredentialProvider(reader, store);
    await provider.refresh();
    assert.deepEqual(provider.candidates('https://example.test'), [
      { entryId: id, label: 'example/login' }, { entryId: otherId, label: 'example/backup' },
    ]);
    assert.deepEqual(provider.candidates('https://sub.example.test'), []);
    assert.deepEqual(provider.availability('https://example.test'), { username: true, password: true, totp: false });
    assert.deepEqual(await provider.resolve(id, 'https://example.test', ['username']), { username: 'synthetic-user' });
    assert.equal(await provider.resolve(id, 'https://other.test', ['username']), null);
    assert.equal(reads, 1);

    catalog.entries[0].path = 'example/renamed';
    await provider.refresh();
    assert.deepEqual(provider.candidates('https://example.test'), [{ entryId: otherId, label: 'example/backup' }]);
    assert.deepEqual((await store.list()).map(({ entryId }) => entryId), [otherId]);

    await store.set('https://example.test', id, 'example/renamed');
    await provider.refresh();
    let markReadStarted;
    const readStarted = new Promise((resolve) => { markReadStarted = resolve; });
    let releaseRead;
    reader.readEntry = async () => {
      markReadStarted();
      return new Promise((resolve) => { releaseRead = resolve; });
    };
    const pending = provider.resolve(id, 'https://example.test', ['username']);
    await readStarted;
    await store.remove('https://example.test', id);
    releaseRead({ schema: 1, kind: 'entry', id, path: 'example/renamed', fields: [{ name: 'username', value: 'synthetic-user' }] });
    assert.equal(await pending, null);
  } finally {
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});
