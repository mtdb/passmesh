// Chromium end-to-end reset coverage: confirmation, cleanup, re-enrollment,
// worker invalidation, and races with pending sync, enrollment and mappings.
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as openpgp from 'openpgp';
import {
  ALPHA,
  clickIndicator,
  decorated,
  expect,
  openOptions,
  openPopup,
  pendingView,
  stats,
  test,
  waitForRequest,
} from '../support/fixtures.mjs';

test.use({ variant: 'reader-test' });

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const SAMPLE_PASSPHRASE = 'passmesh-test';
const GUIDANCE =
  'This browser device is removed locally. Revoke its device in the master vault to remove future access; previously shared entries may remain readable from Git history.';
const LOCAL_KEYS = [
  'passmesh.enrollment.v1',
  'passmesh.rollback.v1',
  'passmesh.secret.timeout.v1',
  'passmesh.origin-mappings.v1',
  'passmesh.entry-icons.v1',
];

let work;
let vault;

test.beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'passmesh-reset-'));
  const sampleDir = join(work, 'sample');
  await mkdir(join(work, 'gocache'));
  const generated = spawnSync(
    'go',
    ['test', './internal/vault', '-run', 'TestSampleVault', '-args', '-sample', sampleDir],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GOCACHE: join(work, 'gocache') },
    },
  );
  if (generated.status !== 0) throw new Error(generated.stderr || generated.stdout || 'sample vault generation failed');
  const info = JSON.parse(await readFile(join(sampleDir, 'sample.json'), 'utf8'));
  const repository = join(sampleDir, 'repository');
  const descriptor = info.entries[0];
  const lockedReaderKey = await openpgp.readPrivateKey({
    armoredKey: await readFile(join(sampleDir, 'keys/reader-ck.asc'), 'utf8'),
  });
  const catalogKey = await openpgp.decryptKey({ privateKey: lockedReaderKey, passphrase: SAMPLE_PASSPHRASE });
  vault = {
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
});

test.afterAll(async () => {
  if (work) await rm(work, { recursive: true, force: true });
});

test.afterEach(({ server }) => {
  server.setApiResponder(null);
});

function sendBytes(response, data) {
  response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(data);
}

function apiPath(request) {
  return new URL(request.url ?? '/', 'https://api.localhost').pathname;
}

function createApiResponder(options = {}) {
  return (request, response) => {
    const path = apiPath(request);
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

async function seedEnrollment(popup, overrides = {}) {
  await popup.evaluate((record) => chrome.storage.local.set({ 'passmesh.enrollment.v1': record }), {
    ...vault.enrollment,
    ...overrides,
  });
}

async function prepopulateState(popup) {
  await popup.evaluate(
    async ({ localKeys, identity, entryId, entryPath, origin }) => {
      await chrome.storage.local.set({
        'passmesh.rollback.v1': {
          repository: { owner: 'synthetic', name: 'vault' },
          ...identity,
          masterPublicKey: 'synthetic',
          generation: 1,
          catalogHash: 'a'.repeat(64),
          commit: 'b'.repeat(40),
        },
        'passmesh.secret.timeout.v1': 60000,
        'passmesh.origin-mappings.v1': [{ origin, entryId, entryPath }],
        'passmesh.entry-icons.v1': { [entryId]: 'data:image/png;base64,c3ludGhldGlj' },
      });
      await chrome.storage.session.set({ 'passmesh.enrollment.repositoryDraft': 'https://github.com/example/vault' });
      return localKeys;
    },
    {
      localKeys: LOCAL_KEYS,
      identity: { deviceId: vault.info.reader_id, masterFingerprint: vault.info.master_fingerprint },
      entryId: vault.entryId,
      entryPath: vault.entryPath,
      origin: ALPHA,
    },
  );
}

async function storedState(popup) {
  return popup.evaluate(
    async (keys) => ({
      local: await chrome.storage.local.get(keys),
      session: await chrome.storage.session.get(null),
    }),
    LOCAL_KEYS,
  );
}

/** Seeds a pinned but not yet approved enrollment; setup resumes at step 5. */
async function seedAndOpen(context, extensionId) {
  const options = await openOptions(context, extensionId);
  await seedEnrollment(options);
  await options.reload();
  await expect(options.getByRole('button', { name: 'Start over' })).toBeVisible();
  return options;
}

async function acceptReset(options, label = 'Start over') {
  options.once('dialog', (dialog) => dialog.accept());
  await options.getByRole('button', { name: label }).click();
  await expect(options.getByText(GUIDANCE)).toBeVisible();
}

async function enrollAgain(popup) {
  await expect(popup.getByText('Connect your vault')).toBeVisible();
  await popup.getByLabel('GitHub repository (owner/repo or URL)').fill('synthetic/new-vault');
  await popup.getByLabel('Fine-grained GitHub token (Contents: read only)').fill('synthetic-new-token');
  await popup.getByRole('button', { name: 'Continue' }).click();
  await popup.getByLabel('Device name').fill('new-device');
  await popup.getByRole('button', { name: 'Continue' }).click();
  await popup.getByRole('textbox', { name: 'Secret key passphrase', exact: true }).fill('synthetic-new-passphrase');
  await popup
    .getByRole('textbox', { name: 'Confirm secret key passphrase', exact: true })
    .fill('synthetic-new-passphrase');
  await popup.getByRole('button', { name: 'Create enrollment request' }).click();
  await popup.getByText('Show request').click({ timeout: 20_000 });
  await expect(popup.getByRole('textbox', { name: 'Public enrollment request' })).toHaveValue(/^passmesh-request:/, {
    timeout: 20_000,
  });
}

test('confirmation cancel keeps local state; accepted reset clears it and allows re-enrollment', async ({
  context,
  extensionId,
  worker,
}) => {
  test.setTimeout(60_000);
  const popup = await openOptions(context, extensionId);
  await seedEnrollment(popup, { syncInitialized: true });
  await prepopulateState(popup);
  await popup.reload();
  const reset = popup.getByRole('button', { name: 'Remove this browser device' });
  await expect(reset).toBeVisible();

  popup.once('dialog', async (dialog) => {
    expect(dialog.type()).toBe('confirm');
    expect(dialog.message()).toContain('Remove this browser’s local keys, token, rollback state and linked sites?');
    await dialog.dismiss();
  });
  await reset.click();
  await popup.waitForTimeout(200);
  expect((await stats(worker)).messages['passmesh:reset']).toBeUndefined();
  let state = await storedState(popup);
  expect(state.local['passmesh.enrollment.v1']).toBeTruthy();
  expect(state.local['passmesh.origin-mappings.v1']).toHaveLength(1);

  await acceptReset(popup, 'Remove this browser device');
  await expect.poll(async () => (await storedState(popup)).local).toEqual({});
  state = await storedState(popup);
  expect(state.session).toEqual({});
  expect(await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:enrollment-state' }))).toBeNull();

  await popup.getByRole('button', { name: 'Set up again' }).click();
  await enrollAgain(popup);
  const record = (await storedState(popup)).local['passmesh.enrollment.v1'];
  expect(record.repository).toBe('synthetic/new-vault');
  expect(record.token).toBe('synthetic-new-token');
  expect(record.deviceId).not.toBe(vault.info.reader_id);
  expect(JSON.stringify(record)).not.toContain('synthetic-old-token');
});

async function configureReader(popup) {
  const result = await popup.evaluate(
    async ({ origin, entryId, passphrase }) => {
      const sync = await chrome.runtime.sendMessage({ type: 'passmesh:sync' });
      const mapping = await chrome.runtime.sendMessage({ type: 'passmesh:set-origin-mapping', origin, entryId });
      const unlock = await chrome.runtime.sendMessage({ type: 'passmesh:unlock', passphrase });
      const session = await chrome.runtime.sendMessage({ type: 'passmesh:session-state' });
      return { sync, mapping, unlock, session };
    },
    { origin: ALPHA, entryId: vault.entryId, passphrase: SAMPLE_PASSPHRASE },
  );
  expect(result.sync).toEqual({ ok: true, status: 'synced' });
  expect(result.mapping).toEqual({ ok: true });
  expect(result.unlock).toEqual({ ok: true });
  expect(result.session).toMatchObject({ ok: true, unlocked: true });
}

async function verifyPostReset(popup) {
  const result = await popup.evaluate(async () => ({
    catalog: await chrome.runtime.sendMessage({ type: 'passmesh:catalog' }),
    mappings: await chrome.runtime.sendMessage({ type: 'passmesh:origin-mappings' }),
    session: await chrome.runtime.sendMessage({ type: 'passmesh:session-state' }),
    sync: await chrome.runtime.sendMessage({ type: 'passmesh:sync' }),
  }));
  expect(result.catalog).toEqual({ ok: false });
  expect(result.mappings).toEqual({ ok: false });
  expect(result.session).toMatchObject({ ok: true, unlocked: false, remainingMs: 0 });
  expect(result.sync).toEqual({ ok: false, status: 'pending' });
}

test('reset clears worker catalog, session and pending fill grants', async ({
  context,
  extensionId,
  server,
  worker,
}) => {
  test.setTimeout(90_000);
  server.setApiResponder(createApiResponder());
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  const options = await seedAndOpen(context, extensionId);
  // Fill grants are visible only to the toolbar popup page.
  const popup = await openPopup(context, extensionId);
  await page.reload();
  await decorated(page.locator('#password'));
  await configureReader(options);

  await page.bringToFront();
  await clickIndicator(page.locator('#password'));
  await waitForRequest(worker);
  const pending = await pendingView(popup);
  expect(pending.origin).toBe(ALPHA);
  expect(pending.candidates.map((candidate) => candidate.label)).toEqual([vault.entryPath]);
  const before = await popup.evaluate(async () => ({
    catalog: await chrome.runtime.sendMessage({ type: 'passmesh:catalog' }),
    mappings: await chrome.runtime.sendMessage({ type: 'passmesh:origin-mappings' }),
  }));
  expect(before.catalog.ok).toBe(true);
  expect(before.mappings.mappings).toHaveLength(1);

  await acceptReset(options);
  const replay = await popup.evaluate(
    ({ requestId, entryId }) => chrome.runtime.sendMessage({ type: 'passmesh:authorize', requestId, entryId }),
    { requestId: pending.requestId, entryId: vault.entryId },
  );
  expect(replay).toEqual({ ok: false, reason: 'request-expired' });
  await expect(page.locator('#password')).toHaveValue('');
  await verifyPostReset(options);
  expect((await storedState(options)).local).toEqual({});

  await page.bringToFront();
  await clickIndicator(page.locator('#password'));
  await page.waitForTimeout(300);
  expect(await pendingView(popup)).toBeNull();
  await expect(page.locator('#username')).toHaveValue('');
});

test('reset during a pending sync waits, blocks concurrent resets and leaves no stale state', async ({
  context,
  extensionId,
  server,
}) => {
  test.setTimeout(90_000);
  let releaseCatalog;
  const catalogGate = new Promise((done) => {
    releaseCatalog = done;
  });
  let markCatalogStarted;
  const catalogStarted = new Promise((done) => {
    markCatalogStarted = done;
  });
  server.setApiResponder(
    createApiResponder({
      onCatalog: async (response) => {
        markCatalogStarted();
        await catalogGate;
        sendBytes(response, vault.catalogBytes);
      },
    }),
  );
  const popup = await seedAndOpen(context, extensionId);
  await popup.evaluate(() => {
    window.syncResult = undefined;
    window.syncDone = chrome.runtime.sendMessage({ type: 'passmesh:sync' }).then((value) => {
      window.syncResult = value;
    });
  });
  await catalogStarted;

  popup.once('dialog', (dialog) => dialog.accept());
  await popup.getByRole('button', { name: 'Start over' }).click();
  await expect
    .poll(() => popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:catalog' })))
    .toEqual({ ok: false, reason: 'reset-in-progress' });
  expect(await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:reset' }))).toEqual({
    ok: false,
    reason: 'reset-in-progress',
  });

  releaseCatalog();
  await expect(popup.getByText(GUIDANCE)).toBeVisible();
  await popup.evaluate(() => window.syncDone);
  expect(await popup.evaluate(() => window.syncResult)).toEqual({ ok: false, status: 'error' });
  await expect.poll(async () => (await storedState(popup)).local).toEqual({});
  expect((await storedState(popup)).session).toEqual({});
  await verifyPostReset(popup);
  expect((await storedState(popup)).local).toEqual({});
});

test('reset rejects a stale enrollment save', async ({ context, extensionId, worker }) => {
  test.setTimeout(60_000);
  const popup = await openPopup(context, extensionId);
  const result = await popup.evaluate(
    async (message) => {
      const enrollment = chrome.runtime.sendMessage(message).then(
        (value) => ({ ok: value?.ok === true, error: value?.error }),
        () => ({ rejected: true }),
      );
      const reset = chrome.runtime.sendMessage({ type: 'passmesh:reset' });
      return { enrollment: await enrollment, reset: await reset };
    },
    {
      type: 'passmesh:enroll',
      repository: 'synthetic/vault',
      token: 'synthetic-race-token',
      deviceName: 'race-device',
      group: '',
      passphrase: 'synthetic-passphrase',
      confirmPassphrase: 'synthetic-passphrase',
    },
  );
  expect(result.enrollment.ok).not.toBe(true);
  expect(result.reset).toEqual({ ok: true, status: 'reset', guidance: GUIDANCE });
  expect((await stats(worker)).messages['passmesh:enroll']).toBe(1);
  expect((await stats(worker)).messages['passmesh:reset']).toBe(1);
  expect(await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:enrollment-state' }))).toBeNull();
  expect((await storedState(popup)).local).toEqual({});
  const options = await openOptions(context, extensionId);
  await expect(options.getByText('Connect your vault')).toBeVisible();
});

test('reset racing with mapping writes cannot leave or recreate mappings', async ({ context, extensionId, server }) => {
  test.setTimeout(90_000);
  server.setApiResponder(createApiResponder());
  const popup = await seedAndOpen(context, extensionId);
  expect(await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }))).toEqual({
    ok: true,
    status: 'synced',
  });
  const race = await popup.evaluate(
    async ({ origin, entryId }) => {
      const writes = Array.from({ length: 8 }, () =>
        chrome.runtime.sendMessage({ type: 'passmesh:set-origin-mapping', origin, entryId }),
      );
      const reset = chrome.runtime.sendMessage({ type: 'passmesh:reset' });
      const settled = await Promise.allSettled([...writes, reset]);
      return settled.map((item) => (item.status === 'fulfilled' ? item.value : { rejected: true }));
    },
    { origin: ALPHA, entryId: vault.entryId },
  );
  expect(race.at(-1)).toEqual({ ok: true, status: 'reset', guidance: GUIDANCE });
  await popup.waitForTimeout(100);
  expect((await storedState(popup)).local).toEqual({});
  await verifyPostReset(popup);
  expect((await storedState(popup)).local).toEqual({});
});
