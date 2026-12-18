import { expect, openPopup, test } from '../support/fixtures.mjs';

const REPOSITORY = 'https://github.com/example/vault';
const TOKEN = 'synthetic-token';
const PASSPHRASE = 'synthetic-passphrase';
const FINGERPRINT = 'a'.repeat(40);

async function openSetup(context, extensionId) {
  const popup = await openPopup(context, extensionId);
  await popup.waitForTimeout(500);
  await expect(popup.getByText('Connect your vault')).toBeVisible();
  await popup.getByRole('button', { name: 'Continue' }).click();
  await expect(popup.getByText('Enter a repository and token to continue.')).toBeVisible();
  return popup;
}

async function fillConnectionDraft(popup) {
  const fields = popup.getByRole('textbox');
  await fields.nth(0).fill(REPOSITORY);
  await expect(popup.getByRole('link', { name: 'Create a fine-grained token ↗' })).toHaveAttribute(
    'href',
    'https://github.com/settings/personal-access-tokens/new',
  );
  await popup.getByLabel('Fine-grained GitHub token (Contents: read only)').fill(TOKEN);
  await expect
    .poll(() => popup.evaluate(() => chrome.storage.session.get('passmesh.enrollment.repositoryDraft')))
    .toEqual({ 'passmesh.enrollment.repositoryDraft': REPOSITORY });
}

async function reopenWithDraft(context, extensionId) {
  const popup = await openPopup(context, extensionId);
  await expect(popup.getByLabel('GitHub repository (owner/repo or URL)')).toHaveValue(REPOSITORY);
  await expect(popup.getByLabel('Fine-grained GitHub token (Contents: read only)')).toHaveValue('');
  return popup;
}

async function submitEnrollmentForm(popup) {
  await popup.getByLabel('Fine-grained GitHub token (Contents: read only)').fill(TOKEN);
  await popup.getByRole('button', { name: 'Continue' }).click();
  await expect(popup.getByText('Name this browser')).toBeVisible();
  await popup.getByRole('button', { name: 'Back' }).click();
  await expect(popup.getByLabel('GitHub repository (owner/repo or URL)')).toHaveValue(REPOSITORY);
  await popup.getByRole('button', { name: 'Continue' }).click();
  await popup.getByLabel('Device name').fill('test-browser');
  await popup.getByLabel('Requested group (optional)').fill('test-group');
  await popup.getByRole('button', { name: 'Continue' }).click();
  await expect(popup.getByText('Protect your secret key')).toBeVisible();
  await popup.getByRole('textbox', { name: 'Secret key passphrase', exact: true }).fill(PASSPHRASE);
  await popup.getByRole('textbox', { name: 'Confirm secret key passphrase', exact: true }).fill(PASSPHRASE);
  await popup.getByRole('button', { name: 'Create enrollment request' }).click();
}

async function verifyRequest(popup) {
  const request = popup.getByRole('textbox', { name: 'Public enrollment request' });
  await expect(request).toHaveValue(/^passmesh-request:/);
  await expect
    .poll(() => popup.evaluate(() => chrome.storage.session.get('passmesh.enrollment.repositoryDraft')))
    .toEqual({});
  const text = await request.inputValue();
  await popup.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (value) => {
        window.copiedCommand = value;
      },
      configurable: true,
    });
  });
  await popup.getByRole('button', { name: 'Copy command' }).click();
  await expect(popup.getByRole('button', { name: 'Command copied' })).toBeVisible();
  expect(await popup.evaluate(() => window.copiedCommand)).toBe(`passmesh device add ${text}`);
  const status = await popup.locator('#app').textContent();
  expect(status).toContain('compare code');
  expect(status).not.toContain(TOKEN);
  expect(status).not.toContain(PASSPHRASE);
  const decoded = await popup.evaluate((value) => {
    const encoded = value.slice('passmesh-request:'.length).replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(encoded));
  }, text);
  expect(decoded).toMatchObject({ schema: 1, kind: 'request', name: 'test-browser', group: 'test-group' });
  expect(decoded.ssh_key).toBeUndefined();
  expect(JSON.stringify(decoded)).not.toContain(TOKEN);
  expect(JSON.stringify(decoded)).not.toContain(PASSPHRASE);
  return text;
}

async function pinMaster(popup) {
  const denied = await popup.evaluate(() =>
    chrome.runtime.sendMessage({ type: 'passmesh:pin-master', fingerprint: 'bad' }),
  );
  expect(denied.ok).toBe(false);
  await popup.getByLabel('Master fingerprint from a trusted channel').fill(FINGERPRINT);
  await popup.getByRole('button', { name: 'Pin master fingerprint' }).click();
  await expect(popup.getByRole('button', { name: 'Sync verified catalog' })).toBeVisible();
  await expect(
    popup.getByText('Master fingerprint pinned. Sync the catalog when the master has published this device.'),
  ).toBeVisible();
}

async function installRuntimeMock(popup) {
  await popup.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.mockState = {
      syncMessages: [],
      catalogMessages: [],
      mappingMessages: [],
      sessionMessages: [],
      unlockMessages: [],
      lockMessages: [],
      mappings: [],
      sessionUnlocked: false,
      catalogPath: '<img src=x onerror=alert(1)>',
      advanceCatalogOnSync: false,
      syncSynced: false,
    };
    window.mockSend = async (message) => {
      const state = window.mockState;
      if (message?.type === 'passmesh:session-state') {
        state.sessionMessages.push(message);
        return { ok: true, unlocked: state.sessionUnlocked };
      }
      if (message?.type === 'passmesh:unlock') {
        state.unlockMessages.push(message);
        state.sessionUnlocked = true;
        return { ok: true };
      }
      if (message?.type === 'passmesh:lock') {
        state.lockMessages.push(message);
        state.sessionUnlocked = false;
        return { ok: true };
      }
      if (message?.type === 'passmesh:origin-mappings') return { ok: true, mappings: state.mappings };
      if (message?.type === 'passmesh:set-origin-mapping') {
        state.mappingMessages.push(message);
        state.mappings.push({ ...message, entryPath: state.catalogPath });
        return { ok: true };
      }
      if (message?.type === 'passmesh:remove-origin-mapping') {
        state.mappingMessages.push(message);
        state.mappings = state.mappings.filter(
          (row) => row.entryId !== message.entryId || row.origin !== message.origin,
        );
        return { ok: true };
      }
      if (message?.type === 'passmesh:sync') {
        if (!state.syncSynced) {
          state.syncMessages.push(message);
          return { ok: false, status: 'pending', detail: 'secret entry name must not be shown' };
        }
        if (state.advanceCatalogOnSync) state.catalogPath = 'renamed/new-entry';
        state.sessionUnlocked = false;
        return { ok: true, status: 'synced' };
      }
      if (message?.type === 'passmesh:catalog') {
        state.catalogMessages.push(message);
        return {
          ok: true,
          entries: [
            { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', path: state.catalogPath, fields: ['username', 'password'] },
          ],
        };
      }
      return send(message);
    };
    chrome.runtime.sendMessage = (message) => window.mockSend(message);
  });
}

async function verifyPendingSync(popup) {
  await popup.getByRole('button', { name: 'Sync verified catalog' }).click();
  await expect(
    popup.getByText('No published catalog is ready yet. Try again after the master publishes.'),
  ).toBeVisible();
  expect(await popup.evaluate(() => window.mockState.syncMessages)).toEqual([{ type: 'passmesh:sync' }]);
  expect(await popup.locator('#app').textContent()).not.toContain('secret entry name');
}

async function verifySyncedCatalog(popup) {
  await popup.evaluate(() => {
    window.mockState.syncSynced = true;
  });
  await popup.getByRole('button', { name: 'Sync verified catalog' }).click();
  await expect(popup.getByText('Catalog verified. You can browse available entries.')).toBeVisible();
  await popup.getByRole('button', { name: 'Show available entries' }).click();
  await expect(popup.getByRole('listitem').getByText('<img src=x onerror=alert(1)>')).toBeVisible();
  await expect(popup.getByText('Fields: username, password')).toBeVisible();
  expect(await popup.locator('#app img').count()).toBe(0);
  expect(await popup.evaluate(() => window.mockState.catalogMessages)).toEqual([{ type: 'passmesh:catalog' }]);
}

async function verifyOriginMappings(popup) {
  await popup.getByLabel('Exact HTTPS origin').fill('http://example.com');
  await expect(popup.getByText('Enter an HTTPS origin without a path, query, fragment or credentials.')).toBeVisible();
  await popup.getByLabel('Exact HTTPS origin').fill('https://Example.com:443/');
  await expect(popup.getByText('Confirm destination: https://example.com')).toBeVisible();
  await popup.getByRole('button', { name: 'Map entry to this origin' }).click();
  await expect(popup.getByText('Mapped <img src=x onerror=alert(1)> to https://example.com.')).toBeVisible();
  expect(await popup.evaluate(() => window.mockState.mappingMessages)).toEqual([
    {
      type: 'passmesh:set-origin-mapping',
      origin: 'https://example.com',
      entryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    },
  ]);
  await popup.getByRole('button', { name: 'Remove mapping' }).click();
  expect(await popup.evaluate(() => window.mockState.mappingMessages.at(-1))).toEqual({
    type: 'passmesh:remove-origin-mapping',
    origin: 'https://example.com',
    entryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  });
}

async function verifySessionLifecycle(popup) {
  await popup.getByLabel('Secret key passphrase to unlock').fill('synthetic-unlock-passphrase');
  await popup.getByRole('button', { name: 'Unlock' }).click();
  await expect(popup.getByRole('button', { name: 'Lock' })).toBeVisible();
  expect(await popup.evaluate(() => window.mockState.unlockMessages)).toEqual([
    { type: 'passmesh:unlock', passphrase: 'synthetic-unlock-passphrase' },
  ]);
  await expect(popup.getByLabel('Secret key passphrase to unlock')).toHaveValue('');
  await popup.getByRole('button', { name: 'Lock' }).click();
  expect(await popup.evaluate(() => window.mockState.lockMessages)).toEqual([{ type: 'passmesh:lock' }]);
  expect(await popup.locator('#app').textContent()).not.toContain('synthetic-unlock-passphrase');

  await popup.getByLabel('Exact HTTPS origin').fill('https://example.com');
  await popup.getByRole('button', { name: 'Map entry to this origin' }).click();
  await expect(popup.getByRole('button', { name: 'Remove mapping' })).toBeVisible();
  await popup.getByLabel('Secret key passphrase to unlock').fill('synthetic-unlock-passphrase');
  await popup.getByRole('button', { name: 'Unlock' }).click();
  await expect(popup.getByRole('button', { name: 'Lock' })).toBeVisible();
  await popup.evaluate(() => {
    window.mockState.advanceCatalogOnSync = true;
  });
  await popup.getByRole('button', { name: 'Sync verified catalog' }).click();
  await expect(popup.getByText('Secret key is locked.')).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Unlock' })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Lock', exact: true })).toBeHidden();
  await expect(popup.getByRole('button', { name: 'Show available entries' })).toBeEnabled();
  await expect(popup.getByText('LOCAL ORIGIN MAPPINGS')).toHaveCount(0);
  await popup.getByRole('button', { name: 'Show available entries' }).click();
  await expect(popup.getByRole('listitem').getByText('renamed/new-entry')).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Remove mapping' })).toHaveCount(0);
}

async function verifyReload(popup, firstText) {
  await popup.reload();
  await expect(popup.getByRole('textbox', { name: 'Public enrollment request' })).toHaveValue(firstText);
  await expect(popup.getByRole('button', { name: 'Sync verified catalog' })).toBeVisible();
  const state = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:enrollment-state' }));
  expect(JSON.stringify(state)).not.toContain(TOKEN);
  expect(JSON.stringify(state)).not.toContain('PRIVATE KEY');
  expect(state.masterFingerprint).toBe(FINGERPRINT);
}

test('trusted enrollment creates a stable public request and pins only a manual fingerprint', async ({
  context,
  extensionId,
}) => {
  const popup = await openSetup(context, extensionId);
  await fillConnectionDraft(popup);
  await popup.close();
  const reopened = await reopenWithDraft(context, extensionId);
  await submitEnrollmentForm(reopened);
  const firstText = await verifyRequest(reopened);
  await pinMaster(reopened);
  await installRuntimeMock(reopened);
  await verifyPendingSync(reopened);
  await verifySyncedCatalog(reopened);
  await verifyOriginMappings(reopened);
  await verifySessionLifecycle(reopened);
  await verifyReload(reopened, firstText);
});
