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

const NOTE = 'Recovery codes\n\n  code-one\nusername: not a field\n---\nlast';

/** Creates an entry with a note in the text editor, after checking that a malformed line blocks it. */
async function createEntryAsText(home, path) {
  await home.getByLabel('Path').fill(path);
  const contents = home.getByLabel('Contents');
  await contents.fill('synthetic-browser-password\nusername');
  await expect(home.locator('.editor-check')).toHaveText(
    'Line 2 is not in the form "name: value". A note goes below a line "---".',
  );
  await home.getByRole('button', { name: 'Save and send to master' }).click();
  await expect(home.getByLabel('Secret key passphrase')).toBeHidden();
  await contents.fill(`synthetic-browser-password\nusername: synthetic@example.test\n---\n${NOTE}\n`);
  await expect(home.locator('.editor-check')).toHaveText('2 fields: password, username, and a note');
  await home.getByRole('button', { name: 'Save and send to master' }).click();
  await home.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
  await home.getByRole('button', { name: 'Unlock', exact: true }).click();
}

/** The pending entry is listed with its state, can be revealed, and offers no edit or delete. */
async function expectLocalEntry(home, path) {
  await home.getByRole('tab', { name: 'All entries' }).click();
  await home.getByRole('searchbox', { name: 'Search entries by name' }).fill(path);
  const entry = home.getByRole('button', { name: path, exact: true });
  await expect(entry).toHaveAccessibleDescription('Waiting for master');
  await entry.click();
  await expect(home.locator('.change-state')).toHaveText('Waiting for master');
  await expect(home.getByRole('button', { name: 'Entry actions' })).toHaveCount(0);
  await home.getByRole('button', { name: 'Reveal password' }).click();
  await expect(home.getByLabel('password value')).toHaveValue('synthetic-browser-password');
  await expectNote(home);
}

/** The note has its own card, keeps its line breaks, and is dropped when it is hidden or the key is locked. */
async function expectNote(home) {
  const note = home.getByLabel('note value');
  await expect(home.locator('.field-rows')).toHaveCount(2);
  await expect(home.locator('.field-rows').last().locator('.field-row')).toHaveCount(1);
  await expect(note).toHaveValue('');
  await home.getByRole('button', { name: 'Reveal note' }).click();
  await expect(note).toHaveValue(NOTE);
  await home.getByRole('button', { name: 'Hide note' }).click();
  await expect(note).toHaveValue('');
  await home.getByRole('button', { name: 'Reveal note' }).click();
  await expect(note).toHaveValue(NOTE);
  await home.getByRole('button', { name: 'Lock now' }).click();
  await expect(note).toHaveValue('');
}

/** Fills the login form from the popup, and checks the state shown beside the choice. */
async function fillFrom({ context, worker, extensionId }, site, path, state, requests) {
  await site.bringToFront();
  await clickIndicator(site.locator('#password'));
  await waitForRequest(worker, requests);
  const popup = await openPopup(context, extensionId);
  const choice = popup.getByRole('listitem').filter({ has: popup.getByRole('button', { name: path, exact: true }) });
  await expect(choice).toHaveCount(1);
  if (state === null) await expect(choice).toHaveText(path);
  else await expect(choice).toContainText(state);
  const result = choose(popup, path);
  const passphrase = popup.getByLabel('Secret key passphrase');
  await passphrase.or(popup.getByText('Filled: username, password.')).first().waitFor();
  if (await passphrase.isVisible()) {
    await passphrase.fill(SAMPLE_PASSPHRASE);
    await popup.getByRole('button', { name: 'Unlock' }).click();
  }
  expect(await result).toBe('Filled: username, password.');
  await expect(site.locator('#username')).toHaveValue('synthetic@example.test');
  await expect(site.locator('#password')).toHaveValue('synthetic-browser-password');
  await popup.close();
}

/** Extension pages opened in a tab see `url` as the active tab, as the real popup would. */
async function pretendActiveTab(context, url) {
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
  }, url);
}

/** The new entry was sent with its link, and storage holds no value in clear text. */
async function expectSentEntry(home, writerApi, path) {
  await expect(home.getByText('Waiting for master. It is linked to this site.'))
    .toBeVisible({ timeout: 30_000 })
    .catch(() => {
      throw new Error(
        `proposal push failed; applied=${writerApi.applied}; Go inbox result: ${writerApi.applyFailure ?? 'no Go apply attempted'}; API: ${writerApi.requests.join(', ')}`,
      );
    });
  const stored = await home.evaluate(() => chrome.storage.local.get(null));
  expect(JSON.stringify(stored)).not.toContain('synthetic-browser-password');
  const pending = await home.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:proposal-state' }));
  expect(pending).toMatchObject({
    ok: true,
    changes: [{ op: 'create', path, state: 'waiting', hasLocal: true, origins: [ALPHA] }],
  });
}

test('B-P13: a new site entry fills before approval, and the approved entry after the Go master applies it', async ({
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
    const writerApi = writerVaultApi(vault, writer.publicKey, { deferApply: true });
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
    await pretendActiveTab(context, `${ALPHA}/login.html`);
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
    await expectSentEntry(home, writerApi, path);
    await home.getByRole('button', { name: 'Done' }).click();
    await expect(home.locator('.row').filter({ hasText: path })).toContainText('Waiting for master');
    await expectLocalEntry(home, path);
    await home.close();

    await fillFrom({ context, worker, extensionId }, site, path, 'Waiting for master', 1);

    expect(await writerApi.applyNow()).toBeNull();
    const after = await openPopup(context, extensionId);
    await after.getByRole('button', { name: 'Sync verified catalog' }).click();
    await expect(after.getByText(/^Catalog verified/)).toBeVisible({ timeout: 30_000 });
    expect(await after.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:proposal-state' }))).toEqual({
      ok: true,
      changes: [],
    });
    const mappings = await after.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:origin-mappings' }));
    expect(mappings).toMatchObject({ ok: true, mappings: [{ origin: ALPHA, entryPath: path }] });
    await after.close();
    await site.reload();
    await decorated(site.locator('#password'));
    await fillFrom({ context, worker, extensionId }, site, path, null, 2);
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
    expect(response).toEqual({ ok: false, reason: 'not-allowed' });
    expect(requests.some((path) => path.includes('/git/blobs'))).toBe(false);
  } finally {
    await removeSampleVault(vault);
  }
});

test('full storage keeps the text, and an unconfirmed change stays listed until it is sent again', async ({
  context,
  worker,
  extensionId,
  server,
}) => {
  test.setTimeout(120_000);
  const vault = await createSampleVault({ writer: true });
  try {
    const secretKey = await openpgp.readPrivateKey({ armoredKey: vault.enrollment.secretPrivateKey });
    let lost = true;
    const writerApi = writerVaultApi(vault, secretKey.toPublic().armor(), {
      deferApply: true,
      onPublish: (response) => lost && response.writeHead(502).end('bad gateway'),
    });
    server.setApiResponder(writerApi);
    const home = await openPopup(context, extensionId);
    await seedEnrollment(home, vault, { access: 'write' });
    await home.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }));
    await home.reload();
    await home.getByRole('tab', { name: 'All entries' }).click();
    await home.getByRole('button', { name: '+ New entry' }).click();
    await worker.evaluate(() => {
      const area = chrome.storage.local;
      const set = area.set.bind(area);
      area.set = (items) =>
        'passmesh.pending-proposals.v1' in items ? Promise.reject(new Error('QUOTA_BYTES quota exceeded')) : set(items);
      globalThis.restoreStorage = () => {
        area.set = set;
      };
    });
    await createEntryAsText(home, 'synthetic/unconfirmed');
    await expect(
      home.getByText('This browser has no space left to save the change, so it was not sent.'),
    ).toBeVisible();
    await expect(home.getByLabel('Contents')).toHaveValue(/^synthetic-browser-password\n/);
    expect(writerApi.requests.some((request) => request.startsWith('POST'))).toBe(false);
    await worker.evaluate(() => globalThis.restoreStorage());
    await home.getByRole('button', { name: 'Save and send to master' }).click();
    await expect(home.getByText('Saved in this browser, but its delivery is not confirmed.')).toBeVisible({
      timeout: 30_000,
    });
    await home.getByRole('button', { name: 'Done' }).click();
    await home.getByRole('button', { name: '1 change is not applied or not confirmed. Review it.' }).click();
    const row = home.locator('.change-row');
    await expect(row).toContainText('New entry · Delivery not confirmed');
    home.once('dialog', (dialog) => {
      expect(dialog.message()).toContain('the master could still apply it');
      return dialog.dismiss();
    });
    await row.getByRole('button', { name: 'Discard: synthetic/unconfirmed' }).click();
    lost = false;
    await row.getByRole('button', { name: 'Try again: synthetic/unconfirmed' }).click();
    await expect(home.getByText('There are no unapplied changes.')).toBeVisible({ timeout: 30_000 });
    await home.getByRole('button', { name: 'Back to all entries' }).click();
    await expect(home.getByRole('button', { name: 'synthetic/unconfirmed', exact: true })).toHaveAccessibleDescription(
      'Waiting for master',
    );
  } finally {
    await removeSampleVault(vault);
  }
});

/** The entry shows its local version, and switching to the approved one hides what was revealed. */
async function expectBothVersions(home) {
  const password = home.getByLabel('password value');
  const reveal = home.getByRole('button', { name: 'Reveal password' });
  await reveal.click();
  await expect(password).toHaveValue('synthetic-browser-update');
  await home.getByRole('button', { name: 'Show approved version' }).click();
  await expect(password).toHaveValue('');
  await expect(home.getByRole('button', { name: 'Entry actions' })).toHaveCount(0);
  await reveal.click();
  await expect(password).toHaveValue(/.+/);
  await expect(password).not.toHaveValue('synthetic-browser-update');
  await home.getByRole('button', { name: 'Show your version' }).click();
  await expect(password).toHaveValue('');
}

async function expectUnappliedChange(home, path) {
  const notice = home.getByRole('button', { name: '1 change is not applied or not confirmed. Review it.' });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  // It stays after it was seen once.
  await home.reload();
  await home.getByRole('tab', { name: 'All entries' }).click();
  await notice.click();
  await expect(home.locator('.change-row')).toContainText(
    'Not applied: the entry changed before the master reviewed it',
  );
  await home.getByRole('button', { name: `Edit again: ${path}` }).click();
  await home.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
  await home.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(home.getByLabel('Contents')).toHaveValue(/^synthetic-browser-update\n/);
  await expect(home.getByText('Saving replaces the approved version that is shared now with this text.')).toBeVisible();
  await home.getByRole('button', { name: 'Cancel' }).click();
  await home.getByRole('button', { name: `View: ${path}` }).click();
  await home.getByRole('button', { name: 'Reveal password' }).click();
  await expect(home.getByLabel('password value')).toHaveValue('synthetic-browser-update');
  await home.getByRole('button', { name: 'Back to unapplied changes' }).click();
  home.once('dialog', (dialog) => dialog.accept());
  await home.getByRole('button', { name: `Discard: ${path}` }).click();
  await expect(home.getByText('There are no unapplied changes.')).toBeVisible();
  await home.getByRole('button', { name: 'Back to all entries' }).click();
  await expect(notice).toHaveCount(0);
}

test('a change that conflicts stays listed, and can be viewed, edited again and discarded', async ({
  context,
  extensionId,
  server,
}) => {
  test.setTimeout(120_000);
  const vault = await createSampleVault({ writer: true });
  try {
    const secretKey = await openpgp.readPrivateKey({ armoredKey: vault.enrollment.secretPrivateKey });
    const writerApi = writerVaultApi(vault, secretKey.toPublic().armor(), { forceConflict: true, deferApply: true });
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
    await home.getByRole('button', { name: 'Done' }).click();
    await expectBothVersions(home);
    expect(await writerApi.applyNow()).toBeNull();
    await home.getByRole('button', { name: 'Sync verified catalog' }).click();
    await expectUnappliedChange(home, vault.entryPath);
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
    await expect(popup.getByText('Deletion pending'))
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
