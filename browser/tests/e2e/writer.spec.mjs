import { randomUUID } from 'node:crypto';
import * as openpgp from 'openpgp';
import {
  ALPHA,
  choose,
  clickIndicator,
  decorated,
  expect,
  openOptions,
  openPopup,
  test,
  waitForRequest,
} from '../support/fixtures.mjs';
import {
  createSampleVault,
  removeSampleVault,
  SAMPLE_PASSPHRASE,
  seedEnrollment,
  vaultApi,
  writerVaultApi,
} from '../support/vault.mjs';

test.use({ variant: 'reader-test' });

/** Creates an entry in the text editor, after checking that a malformed line blocks it. */
async function createEntryAsText(home, path) {
  await home.getByLabel('Path').fill(path);
  const contents = home.getByLabel('Contents');
  await contents.fill('synthetic-browser-password\nusername');
  await expect(home.locator('.editor-check')).toHaveText('Line 2 is not in the form "name: value".');
  await home.getByRole('button', { name: 'Save and send to master' }).click();
  await expect(home.getByLabel('Secret key passphrase')).toBeHidden();
  await contents.fill('synthetic-browser-password\nusername: synthetic@example.test\n');
  await expect(home.locator('.editor-check')).toHaveText('2 fields: password, username');
  await home.getByRole('button', { name: 'Save and send to master' }).click();
  await home.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
  await home.getByRole('button', { name: 'Unlock', exact: true }).click();
}

test('writer creates and links a site entry, Go master applies it, sync enables fill', async ({
  context,
  worker,
  extensionId,
  server,
}) => {
  test.setTimeout(120_000);
  const vault = await createSampleVault({ writer: true });
  try {
    const writer = await openpgp.generateKey({
      type: 'ecc',
      curve: 'ed25519Legacy',
      userIDs: [{ name: 'passmesh' }],
      subkeys: [{ curve: 'curve25519Legacy' }],
      passphrase: SAMPLE_PASSPHRASE,
      format: 'armored',
    });
    const writerApi = writerVaultApi(vault, writer.publicKey);
    server.setApiResponder(writerApi);
    const site = await context.newPage();
    await site.goto(`${ALPHA}/login.html`);
    await decorated(site.locator('#password'));
    const popup = await openPopup(context, extensionId);
    await seedEnrollment(popup, vault, {
      token: 'synthetic-write-token',
      secretPublicKey: writer.publicKey,
      secretPrivateKey: writer.privateKey,
      access: 'write',
    });
    expect(await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }))).toMatchObject({
      ok: true,
    });
    await popup.close();
    await context.addInitScript((activeUrl) => {
      if (location.protocol !== 'chrome-extension:' || !chrome?.tabs) return;
      const originalQuery = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = (query, callback) => {
        if (query.active === true && query.currentWindow === true) {
          const result = [{ url: activeUrl }];
          if (callback) {
            callback(result);
            return;
          }
          return Promise.resolve(result);
        }
        return originalQuery(query, callback);
      };
    }, `${ALPHA}/login.html`);
    const home = await openPopup(context, extensionId);
    await home.reload();
    await home.getByRole('tab', { name: 'This site', selected: true }).waitFor();
    await home.getByRole('button', { name: 'Sync verified catalog' }).click();
    await expect(home.locator('.catalog-status')).toContainText('Catalog verified', { timeout: 20_000 });
    const catalogView = await home.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:catalog' }));
    expect(catalogView).toMatchObject({ ok: true, access: 'write' });
    await home.getByRole('button', { name: '+ Create entry' }).click();
    const path = `test/browser-${randomUUID().slice(0, 8)}`;
    await createEntryAsText(home, path);
    await expect(home.getByText('Waiting for master. This entry will be linked to this site after publication.'))
      .toBeVisible({ timeout: 30_000 })
      .catch(() => {
        throw new Error(
          `proposal push failed; applied=${writerApi.applied}; Go inbox result: ${writerApi.applyFailure ?? 'no Go apply attempted'}; API: ${writerApi.requests.join(', ')}`,
        );
      });
    const stored = await home.evaluate(() => chrome.storage.local.get(null));
    expect(JSON.stringify(stored)).not.toContain('synthetic-browser-password');
    const pending = await home.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:proposal-state' }));
    expect(pending).toMatchObject({ pending: [{ op: 'create', path, linkedOrigin: ALPHA }] });
    await home.getByRole('button', { name: 'Sync verified catalog' }).click();
    await expect(home.getByText(/^Catalog verified/)).toBeVisible({ timeout: 30_000 });
    const mappings = await home.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:origin-mappings' }));
    expect(mappings).toMatchObject({ ok: true, mappings: [{ origin: ALPHA, entryPath: path }] });
    await home.close();

    await site.bringToFront();
    await clickIndicator(site.locator('#password'));
    await waitForRequest(worker);
    const fillPopup = await openPopup(context, extensionId);
    await expect(fillPopup.getByRole('button', { name: path, exact: true })).toBeVisible();
    const fillResult = choose(fillPopup, path);
    await fillPopup.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
    await fillPopup.getByRole('button', { name: 'Unlock' }).click();
    expect(await fillResult).toBe('Filled: username, password.');
    await expect(site.locator('#username')).toHaveValue('synthetic@example.test');
    await expect(site.locator('#password')).toHaveValue('synthetic-browser-password');
    await fillPopup.close();
  } finally {
    await removeSampleVault(vault);
  }
});

test('a verified read catalog rejects proposal messages before any inbox write', async ({
  context,
  extensionId,
  server,
}) => {
  const vault = await createSampleVault();
  try {
    const requests = [];
    server.setApiResponder(vaultApi(vault, { onRequest: (path) => requests.push(path) }));
    const options = await openOptions(context, extensionId);
    await seedEnrollment(options, vault);
    const synced = await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }));
    expect(synced).toMatchObject({ ok: true, status: 'synced' });
    expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:catalog' }))).toMatchObject({
      ok: true,
      access: 'read',
    });
    const response = await options.evaluate(() =>
      chrome.runtime.sendMessage({
        type: 'passmesh:propose-create',
        path: 'synthetic/forbidden',
        fields: [{ name: 'password', value: 'synthetic-value' }],
      }),
    );
    expect(response).toEqual({ ok: false });
    expect(requests.some((path) => path.includes('/git/blobs'))).toBe(false);
  } finally {
    await removeSampleVault(vault);
  }
});

test('an evicted proposal outcome displays the unknown-result notice', async ({ context, extensionId, server }) => {
  const vault = await createSampleVault();
  try {
    server.setApiResponder(vaultApi(vault));
    const popup = await openPopup(context, extensionId);
    await seedEnrollment(popup, vault);
    expect(await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }))).toMatchObject({
      ok: true,
      status: 'synced',
    });
    await popup.evaluate(() => chrome.storage.local.set({ 'passmesh.proposal-notice.v1': 'unknown' }));
    await popup.reload();
    await popup.getByRole('tab', { name: 'All entries' }).click();
    await expect(
      popup.getByText('The master processed a change, but its outcome is no longer available. Check the entry.'),
    ).toBeVisible();
  } finally {
    await removeSampleVault(vault);
  }
});

test('a concurrent master edit produces the not-applied notice from the conflict outcome', async ({
  context,
  extensionId,
  server,
}) => {
  test.setTimeout(120_000);
  const vault = await createSampleVault({ writer: true });
  try {
    const secretKey = await openpgp.readPrivateKey({ armoredKey: vault.enrollment.secretPrivateKey });
    const writerApi = writerVaultApi(vault, secretKey.toPublic().armor(), { forceConflict: true });
    server.setApiResponder(writerApi);
    const home = await openPopup(context, extensionId);
    await seedEnrollment(home, vault, { access: 'write' });
    expect(await home.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }))).toMatchObject({
      ok: true,
      status: 'synced',
    });
    await home.reload();
    await home.getByRole('tab', { name: 'All entries' }).click();
    await home.getByRole('button', { name: vault.entryPath, exact: true }).click();
    await expect(home.locator('.detail-title').getByRole('button', { name: 'Entry actions' })).toBeVisible();
    await expect(home.getByText('Change entry icon')).toBeHidden();
    await home.getByRole('button', { name: 'Entry actions' }).click();
    await home.getByRole('button', { name: 'Change icon' }).click();
    await expect(home.getByText('Change entry icon')).toBeVisible();
    await home.getByRole('button', { name: 'Entry actions' }).click();
    await home.getByRole('button', { name: 'Edit entry' }).click();
    await home.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
    await home.getByRole('button', { name: 'Unlock', exact: true }).click();
    const contents = home.getByLabel('Contents');
    await expect(contents).toHaveValue(/^.+\n(.+: .*\n)*$/);
    const text = await contents.inputValue();
    await contents.fill(`synthetic-browser-update\n${text.slice(text.indexOf('\n') + 1)}`);
    await home.getByRole('button', { name: 'Save changes' }).click();
    await expect(home.getByText('Waiting for master.')).toBeVisible({ timeout: 30_000 });
    expect(writerApi.applied).toBe(true);
    await home.getByRole('button', { name: 'Sync verified catalog' }).click();
    await expect(home.getByText('A change was not applied. Edit again.')).toBeVisible({ timeout: 30_000 });
  } finally {
    await removeSampleVault(vault);
  }
});

test('one-time mode asks inline for the passphrase before deleting', async ({ context, extensionId, server }) => {
  test.setTimeout(120_000);
  const vault = await createSampleVault({ writer: true });
  try {
    const secretKey = await openpgp.readPrivateKey({ armoredKey: vault.enrollment.secretPrivateKey });
    const writerApi = writerVaultApi(vault, secretKey.toPublic().armor());
    server.setApiResponder(writerApi);
    const popup = await openPopup(context, extensionId);
    await seedEnrollment(popup, vault, { access: 'write' });
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:set-timeout', timeoutMs: 0 }));
    expect(await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }))).toMatchObject({
      ok: true,
      status: 'synced',
    });
    await popup.reload();
    await popup.getByRole('button', { name: 'Sync verified catalog' }).waitFor();
    await popup.getByRole('tab', { name: 'All entries' }).click();
    await popup.getByRole('button', { name: vault.entryPath, exact: true }).click();
    await popup.getByRole('button', { name: 'Entry actions' }).click();
    popup.once('dialog', (dialog) => dialog.accept());
    await popup.getByRole('button', { name: 'Delete entry' }).click();
    await popup.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
    await popup.getByRole('button', { name: 'Continue' }).click();
    await expect(popup.getByText('Delete is waiting for the master.'))
      .toBeVisible({ timeout: 30_000 })
      .catch(() => {
        throw new Error(
          `delete proposal push failed; applied=${writerApi.applied}; Go inbox result: ${writerApi.applyFailure ?? 'no Go apply attempted'}; API: ${writerApi.requests.join(', ')}`,
        );
      });
    expect(JSON.stringify(await popup.evaluate(() => chrome.storage.local.get(null)))).not.toContain(SAMPLE_PASSPHRASE);
    await popup.getByRole('button', { name: 'Sync verified catalog' }).click();
    await expect(popup.getByText(/^Catalog verified/)).toBeVisible({ timeout: 30_000 });
    await popup.getByRole('tab', { name: 'All entries' }).click();
    await expect(popup.getByRole('button', { name: vault.entryPath, exact: true })).toHaveCount(0);
  } finally {
    await removeSampleVault(vault);
  }
});
