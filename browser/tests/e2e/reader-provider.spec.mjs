// End-to-end synthetic Go-vault integration through the real production provider.
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as openpgp from 'openpgp';
import { clickIndicator, decorated, expect, openPopup, stats, test } from '../support/fixtures.mjs';

test.use({ variant: 'reader-test' });

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ALPHA = 'https://alpha.localhost:8443';
const ALPHA_OTHER_PORT = 'https://alpha.localhost:8444';
const SAMPLE_PASSPHRASE = 'passmesh-test';

test('real provider syncs, binds exact origin, unlocks, fills, and fails closed while locked', async ({
  context,
  extensionId,
  server,
  worker,
}) => {
  // This integration generates a Go vault with a fresh build cache and keys.
  test.setTimeout(90_000);
  const work = await mkdtemp(join(tmpdir(), 'passmesh-reader-provider-'));
  const sampleDir = join(work, 'sample');
  await mkdir(join(work, 'gocache'));
  try {
    const generated = spawnSync(
      'go',
      ['test', './internal/vault', '-run', 'TestSampleVault', '-args', '-sample', sampleDir],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, GOCACHE: join(work, 'gocache') },
      },
    );
    expect(generated.status, generated.stderr || generated.stdout).toBe(0);
    const sample = JSON.parse(await readFile(join(sampleDir, 'sample.json'), 'utf8'));
    const repository = join(sampleDir, 'repository');
    const vaultBytes = await readFile(join(repository, 'vault.json'));
    const catalogBytes = await readFile(join(repository, 'catalogs', `${sample.reader_id}.pgp`));
    const descriptor = sample.entries[0];
    const entryId = descriptor.id;
    const entryBytes = await readFile(join(repository, 'entries', `${entryId}.pgp`));
    const apiRequests = [];
    server.setApiResponder((request, response) => {
      const path = new URL(request.url ?? '/', 'https://api.localhost').pathname;
      apiRequests.push(path);
      if (path === '/repos/synthetic/vault/git/ref/heads/main') {
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ object: { type: 'commit', sha: 'a'.repeat(40) } }));
      } else if (path === '/repos/synthetic/vault/contents/vault.json') {
        response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(vaultBytes);
      } else if (path === `/repos/synthetic/vault/contents/catalogs/${sample.reader_id}.pgp`) {
        response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(catalogBytes);
      } else if (path === `/repos/synthetic/vault/contents/entries/${entryId}.pgp`) {
        response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(entryBytes);
      } else response.writeHead(404).end('not found');
    });

    const page = await context.newPage();
    await page.goto(`${ALPHA}/login.html`);
    const popup = await openPopup(context, extensionId);
    const lockedReaderKey = await openpgp.readPrivateKey({
      armoredKey: await readFile(join(sampleDir, 'keys/reader-ck.asc'), 'utf8'),
    });
    const catalogKey = await openpgp.decryptKey({ privateKey: lockedReaderKey, passphrase: SAMPLE_PASSPHRASE });
    await popup.evaluate(async (record) => chrome.storage.local.set({ 'passmesh.enrollment.v1': record }), {
      state: 'pending',
      repository: 'synthetic/vault',
      token: 'synthetic-read-only-token',
      deviceId: sample.reader_id,
      deviceName: 'synthetic reader',
      group: 'work',
      catalogPublicKey: catalogKey.toPublic().armor(),
      catalogPrivateKey: catalogKey.armor(),
      secretPublicKey: '',
      secretPrivateKey: await readFile(join(sampleDir, 'keys/reader-sk.asc'), 'utf8'),
      requestJson: '{}',
      requestCode: 'test-only',
      masterFingerprint: sample.master_fingerprint,
    });
    await popup.reload();

    const siteAccess = await popup.evaluate(
      (origin) => chrome.runtime.sendMessage({ type: 'passmesh:site-access', origin }),
      ALPHA,
    );
    expect(siteAccess).toEqual({ ok: true });
    await popup.close();
    await page.reload();
    await decorated(page.locator('#password'));

    const setup = await openPopup(context, extensionId);
    await setup.getByRole('button', { name: 'Sync verified catalog' }).click();
    await expect(setup.getByText('Catalog verified. You can browse available entries.')).toBeVisible();
    expect(apiRequests).toContain(`/repos/synthetic/vault/contents/catalogs/${sample.reader_id}.pgp`);
    await setup.getByRole('button', { name: 'Show available entries' }).click();
    const catalogItem = setup.getByRole('listitem').filter({ hasText: descriptor.path });
    await expect(catalogItem).toBeVisible();
    await setup.getByRole('textbox', { name: 'Exact HTTPS origin' }).fill(ALPHA);
    await setup.getByRole('combobox', { name: 'Entry for this origin' }).selectOption(entryId);
    await setup.getByRole('button', { name: 'Map entry to this origin' }).click();
    await expect(setup.getByText(`Mapped ${descriptor.path} to ${ALPHA}.`)).toBeVisible();

    // A same host with a different port shares browser host permission but has
    // no exact local mapping. Ask from an isolated content-script world.
    const otherOriginPage = await context.newPage();
    await otherOriginPage.goto(`${ALPHA_OTHER_PORT}/login.html`);
    await decorated(otherOriginPage.locator('#password'));
    const wrongOriginResult = await setup.evaluate(async (tabUrl) => {
      const [tab] = await chrome.tabs.query({ url: tabUrl });
      return chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'ISOLATED',
        func: async () =>
          chrome.runtime.sendMessage({
            type: 'passmesh:request-fill',
            targetId: crypto.randomUUID(),
            fields: ['password'],
          }),
      });
    }, `${ALPHA_OTHER_PORT}/*`);
    expect(wrongOriginResult[0].result).toBeNull();

    // Locked SK must not release a value even though the trusted popup can
    // list its mapped entry. Unlock through the popup, then fill explicitly.
    await page.bringToFront();
    const locked = await openPopup(context, extensionId);
    await clickIndicator(page.locator('#password'));
    await expect.poll(async () => (await stats(worker)).messages['passmesh:request-fill'] ?? 0).toBeGreaterThan(1);
    await locked.reload();
    const candidate = locked.getByRole('button', { name: descriptor.path, exact: true });
    await expect(candidate).toBeVisible();
    await candidate.click();
    await expect(locked.getByText('Not filled (entry-not-allowed).')).toBeVisible();
    await expect(page.locator('#password')).toHaveValue('');

    const secretPassphrase = locked.getByLabel('Secret key passphrase to unlock');
    await secretPassphrase.fill(SAMPLE_PASSPHRASE);
    await locked.getByRole('button', { name: 'Unlock' }).click();
    await expect(locked.getByRole('button', { name: 'Lock' })).toBeVisible();
    await page.bringToFront();
    await clickIndicator(page.locator('#password'));
    await expect.poll(async () => (await stats(worker)).messages['passmesh:request-fill'] ?? 0).toBeGreaterThan(2);
    await locked.reload();
    await expect(locked.getByRole('button', { name: descriptor.path, exact: true })).toBeVisible();
    await locked.getByRole('button', { name: descriptor.path, exact: true }).click();
    await expect(page.locator('#password')).toHaveValue('value of dev/github');
    expect(apiRequests.some((path) => path.endsWith(`/entries/${entryId}.pgp`))).toBe(true);

    await locked.getByRole('button', { name: 'Lock' }).click();
    await expect(locked.getByText('Secret key locked.')).toBeVisible();
    await page.locator('#password').fill('');
    await page.bringToFront();
    await clickIndicator(page.locator('#password'));
    await expect.poll(async () => (await stats(worker)).messages['passmesh:request-fill'] ?? 0).toBeGreaterThan(3);
    await locked.reload();
    await expect(locked.getByRole('button', { name: descriptor.path, exact: true })).toBeVisible();
    await locked.getByRole('button', { name: descriptor.path, exact: true }).click();
    await expect(locked.getByText('Not filled (entry-not-allowed).')).toBeVisible();
    await expect(page.locator('#password')).toHaveValue('');

    await locked.getByLabel('Secret key timeout').selectOption('0');
    await expect(locked.getByText(/One-time use is active/)).toBeVisible();
    await page.bringToFront();
    await clickIndicator(page.locator('#password'));
    await expect.poll(async () => (await stats(worker)).messages['passmesh:request-fill'] ?? 0).toBeGreaterThan(4);
    await locked.reload();
    locked.on('dialog', (dialog) => dialog.accept(SAMPLE_PASSPHRASE));
    await locked.getByRole('button', { name: descriptor.path, exact: true }).click();
    await expect(page.locator('#password')).toHaveValue('value of dev/github');

    await locked.getByRole('button', { name: 'Sync verified catalog' }).click();
    await expect(locked.getByText('Catalog verified. You can browse available entries.')).toBeVisible();
    await locked.getByRole('button', { name: 'Show available entries' }).click();
    const search = locked.getByRole('searchbox', { name: 'Search entries by name' });
    await search.fill('no-such-entry');
    const searchableItem = locked.getByRole('listitem').filter({ has: locked.getByLabel('password value') });
    await expect(searchableItem).toBeHidden();
    await search.fill(descriptor.path);
    const field = 'password';
    const reveal = locked
      .locator('li')
      .filter({ hasText: descriptor.path })
      .getByLabel(`${field} value`)
      .locator('..')
      .getByRole('button')
      .first();
    const entryReadsBeforeReveal = apiRequests.filter((path) => path.endsWith(`/entries/${entryId}.pgp`)).length;
    await reveal.click();
    const revealedField = locked.getByLabel(`${field} value`);
    await expect(revealedField).toHaveValue('value of dev/github');
    await expect(revealedField).toHaveAttribute('type', 'text');
    const entryReadsAfterReveal = apiRequests.filter((path) => path.endsWith(`/entries/${entryId}.pgp`)).length;
    await reveal.click();
    await expect(revealedField).toHaveAttribute('type', 'password');
    expect(apiRequests.filter((path) => path.endsWith(`/entries/${entryId}.pgp`)).length).toBe(entryReadsAfterReveal);
    expect(entryReadsAfterReveal).toBeGreaterThanOrEqual(entryReadsBeforeReveal);
  } finally {
    server.setApiResponder(null);
    await rm(work, { recursive: true, force: true });
  }
});
