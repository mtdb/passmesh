import { readFile } from 'node:fs/promises';
import { expect, openOptions, openPopup, test } from '../support/fixtures.mjs';

const REPOSITORY = 'https://github.com/example/vault';
const TOKEN = 'synthetic-token';
const PASSPHRASE = 'synthetic-passphrase';
const FINGERPRINT = 'a'.repeat(40);

async function openSetup(context, extensionId) {
  const options = await openOptions(context, extensionId);
  await expect(options.getByText('Connect your vault')).toBeVisible();
  await expect(options.getByText('SETUP  /  STEP 1 OF 5')).toBeVisible();
  await options.getByRole('button', { name: 'Continue' }).click();
  await expect(options.getByText('Enter a repository and token to continue.')).toBeVisible();
  return options;
}

async function fillConnectionDraft(options) {
  await options.getByLabel('GitHub repository').fill(REPOSITORY);
  await expect(options.getByRole('link', { name: 'Create a GitHub token ↗' })).toHaveAttribute(
    'href',
    'https://github.com/settings/personal-access-tokens/new',
  );
  await options.getByLabel('Fine-grained access token').fill(TOKEN);
  await expect
    .poll(() => options.evaluate(() => chrome.storage.session.get('passmesh.enrollment.repositoryDraft')))
    .toEqual({ 'passmesh.enrollment.repositoryDraft': REPOSITORY });
}

async function reopenWithDraft(context, extensionId) {
  const options = await openOptions(context, extensionId);
  await expect(options.getByLabel('GitHub repository')).toHaveValue(REPOSITORY);
  await expect(options.getByLabel('Fine-grained access token')).toHaveValue('');
  return options;
}

async function submitEnrollmentForm(options) {
  await options.getByLabel('Fine-grained access token').fill(TOKEN);
  await options.getByRole('button', { name: 'Continue' }).click();
  await expect(options.getByText('Name this browser')).toBeVisible();
  await options.getByRole('button', { name: 'Back' }).click();
  await expect(options.getByLabel('GitHub repository')).toHaveValue(REPOSITORY);
  await options.getByRole('button', { name: 'Continue' }).click();
  await options.getByLabel('Device name').fill('test-browser');
  await options.getByLabel('Requested group (optional)').fill('test-group');
  await options.getByRole('button', { name: 'Continue' }).click();
  await expect(options.getByText('Protect your secret key')).toBeVisible();
  await options.getByRole('textbox', { name: 'Secret key passphrase', exact: true }).fill(PASSPHRASE);
  await options.getByRole('textbox', { name: 'Confirm secret key passphrase', exact: true }).fill(PASSPHRASE);
  await options.getByRole('button', { name: 'Create enrollment request' }).click();
  await expect(options.getByText('Approve this browser on the vault master')).toBeVisible({ timeout: 20_000 });
}

async function verifyRequest(options) {
  await options.getByText('Show request').click();
  const request = options.getByRole('textbox', { name: 'Public enrollment request' });
  await expect(request).toHaveValue(/^passmesh-request:/);
  await expect
    .poll(() => options.evaluate(() => chrome.storage.session.get('passmesh.enrollment.repositoryDraft')))
    .toEqual({});
  const text = await request.inputValue();
  await options.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (value) => {
        window.copiedCommand = value;
      },
      configurable: true,
    });
  });
  await options.getByRole('button', { name: 'Copy command' }).click();
  await expect(options.getByRole('button', { name: 'Command copied' })).toBeVisible();
  expect(await options.evaluate(() => window.copiedCommand)).toBe(`passmesh device add ${text}`);
  const status = await options.locator('#app').textContent();
  expect(status).toContain('request code');
  expect(status).not.toContain(TOKEN);
  expect(status).not.toContain(PASSPHRASE);
  const decoded = await options.evaluate((value) => {
    const encoded = value.slice('passmesh-request:'.length).replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(encoded));
  }, text);
  expect(decoded).toMatchObject({ schema: 1, kind: 'request', name: 'test-browser', group: 'test-group' });
  expect(decoded.ssh_key).toBeUndefined();
  expect(JSON.stringify(decoded)).not.toContain(TOKEN);
  expect(JSON.stringify(decoded)).not.toContain(PASSPHRASE);
  return text;
}

async function pinMaster(options) {
  const denied = await options.evaluate(() =>
    chrome.runtime.sendMessage({ type: 'passmesh:pin-master', fingerprint: 'bad' }),
  );
  expect(denied.ok).toBe(false);
  await options.getByRole('button', { name: 'Continue' }).click();
  await options.getByLabel('Master fingerprint from a trusted channel').fill('not-a-fingerprint');
  await options.getByRole('button', { name: 'Pin master fingerprint' }).click();
  await expect(options.getByText('Fingerprint was not accepted. Enter all 40 hexadecimal digits.')).toBeVisible();
  await options.getByLabel('Master fingerprint from a trusted channel').fill(FINGERPRINT);
  await options.getByRole('button', { name: 'Pin master fingerprint' }).click();
  await expect(options.getByRole('button', { name: 'Check for approval' })).toBeVisible();
  await expect(options.getByLabel('Master fingerprint from a trusted channel')).toBeDisabled();
  await expect(
    options.getByText('Master fingerprint pinned. Check for approval once the master publishes.'),
  ).toBeVisible();
}

const MOCK_ENTRY = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  sha256: 'a'.repeat(64),
  fields: ['username', 'password'],
};

async function installRuntimeMock(popup) {
  await popup.evaluate((entry) => {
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
      entry,
      advanceCatalogOnSync: false,
      syncSynced: false,
    };
    window.mockSend = async (message) => {
      const state = window.mockState;
      if (message?.type === 'passmesh:session-state') {
        state.sessionMessages.push(message);
        return {
          ok: true,
          unlocked: state.sessionUnlocked,
          timeoutMs: 300_000,
          expiresAt: state.sessionUnlocked ? Date.now() + 120_000 : 0,
        };
      }
      if (message?.type === 'passmesh:enrollment-state') {
        const enrollment = await send(message);
        return enrollment && { ...enrollment, approved: state.syncSynced };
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
      if (message?.type === 'passmesh:set-entry-icon') {
        const key = 'passmesh.entry-icons.v1';
        const icons = (await chrome.storage.local.get(key))[key] ?? {};
        if (message.image === null) delete icons[message.entryId];
        else icons[message.entryId] = message.image;
        await chrome.storage.local.set({ [key]: icons });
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
          access: 'read',
          changes: [],
          entries: [{ ...state.entry, path: state.catalogPath }],
        };
      }
      return send(message);
    };
    chrome.runtime.sendMessage = (message) => window.mockSend(message);
  }, MOCK_ENTRY);
}

async function verifyPendingSync(options) {
  await options.getByRole('button', { name: 'Check for approval' }).click();
  await expect(
    options.getByText('No catalog is published for this browser yet. Try again after the master approves it.'),
  ).toBeVisible();
  expect(await options.evaluate(() => window.mockState.syncMessages)).toEqual([{ type: 'passmesh:sync' }]);
  expect(await options.locator('#app').textContent()).not.toContain('secret entry name');
}

async function verifyApprovedSettings(options) {
  await options.evaluate(() => {
    window.mockState.syncSynced = true;
  });
  await options.getByRole('button', { name: 'Check for approval' }).click();
  await expect(options.getByText('Settings', { exact: true })).toBeVisible();
  await expect(options.getByText('Catalog verified · 1 entry')).toBeVisible();
  const version = (await readFile(new URL('../../../VERSION', import.meta.url), 'utf8')).trim();
  await expect(options.getByText(`Version ${version}`, { exact: true })).toBeVisible();
  await expect(options.getByText(FINGERPRINT.replace(/(.{4})(?=.)/g, '$1 '))).toBeVisible();
  await expect(options.getByText('No site is linked yet.')).toBeVisible();
  await expect(options.getByRole('combobox', { name: 'Entry for this origin' })).toContainText(
    '<img src=x onerror=alert(1)>',
  );
  expect(await options.locator('#app img').count()).toBe(0);
  expect(await options.evaluate(() => window.mockState.catalogMessages.length)).toBeGreaterThan(0);
}

async function verifyOriginMappings(options) {
  const origin = options.getByLabel('Exact HTTPS origin');
  await origin.fill('http://example.com');
  await expect(
    options.getByText('Enter an HTTPS origin without a path, query, fragment or credentials.'),
  ).toBeVisible();
  await options.getByRole('button', { name: 'Link entry to this origin' }).click();
  await expect(options.getByText('Choose a valid HTTPS origin and entry.')).toBeVisible();
  await origin.fill('https://Example.com:443/');
  await expect(options.getByText('Links to https://example.com')).toBeVisible();
  await options.getByRole('button', { name: 'Link entry to this origin' }).click();
  await expect(options.getByText('Linked <img src=x onerror=alert(1)> to https://example.com.')).toBeVisible();
  const link = {
    type: 'passmesh:set-origin-mapping',
    origin: 'https://example.com',
    entryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  };
  expect(await options.evaluate(() => window.mockState.mappingMessages)).toEqual([link]);
  await options
    .getByRole('button', { name: 'Remove link from https://example.com to <img src=x onerror=alert(1)>' })
    .click();
  await expect(options.getByText('Link removed.')).toBeVisible();
  expect(await options.evaluate(() => window.mockState.mappingMessages.at(-1))).toEqual({
    ...link,
    type: 'passmesh:remove-origin-mapping',
  });

  // A link whose entry was renamed in a newer catalog is no longer listed.
  await options.getByRole('button', { name: 'Link entry to this origin' }).click();
  await expect(options.getByRole('button', { name: /^Remove link from https:\/\/example\.com/ })).toBeVisible();
  await options.evaluate(() => {
    window.mockState.advanceCatalogOnSync = true;
  });
  await options.getByRole('button', { name: 'Sync now' }).click();
  await expect(options.getByText('Catalog verified.')).toBeVisible();
  await expect(options.getByText('No site is linked yet.')).toBeVisible();
}

async function verifyReload(options) {
  await options.reload();
  // Without the mocked approval, setup resumes at the pinned step.
  await expect(options.getByLabel('Master fingerprint from a trusted channel')).toHaveValue(FINGERPRINT);
  await expect(options.getByRole('button', { name: 'Check for approval' })).toBeVisible();
  const state = await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:enrollment-state' }));
  expect(JSON.stringify(state)).not.toContain(TOKEN);
  expect(JSON.stringify(state)).not.toContain('PRIVATE KEY');
  expect(state.masterFingerprint).toBe(FINGERPRINT);
  expect(state.approved).toBe(false);
}

async function verifyPopupStates(context, extensionId) {
  const popup = await openPopup(context, extensionId);
  await expect(popup.getByText('Waiting for approval')).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Continue setup' })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Locked' })).toBeHidden();

  // Simulate the first verified sync so the popup shows the everyday view.
  await popup.evaluate(async () => {
    const key = 'passmesh.enrollment.v1';
    const record = (await chrome.storage.local.get(key))[key];
    await chrome.storage.local.set({ [key]: { ...record, syncInitialized: true } });
  });
  await popup.reload();
  await expect(popup.getByRole('tab', { name: 'This site', selected: true })).toBeVisible();
  await expect(popup.getByText('Catalog not loaded.')).toBeVisible();
  await installRuntimeMock(popup);

  await popup.getByRole('button', { name: 'Locked', exact: true }).click();
  const passphrase = popup.getByLabel('Secret key passphrase');
  await passphrase.fill('synthetic-unlock-passphrase');
  await popup.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(popup.getByRole('button', { name: /^Unlocked · \d+:\d\d$/ })).toBeVisible();
  await expect(passphrase).toBeHidden();
  expect(await popup.evaluate(() => window.mockState.unlockMessages)).toEqual([
    { type: 'passmesh:unlock', passphrase: 'synthetic-unlock-passphrase' },
  ]);
  await popup.getByRole('button', { name: /^Unlocked · / }).click();
  await expect(popup.getByRole('button', { name: 'Locked', exact: true })).toBeVisible();
  expect(await popup.evaluate(() => window.mockState.lockMessages)).toEqual([{ type: 'passmesh:lock' }]);
  expect(await popup.locator('body').textContent()).not.toContain('synthetic-unlock-passphrase');

  await popup.evaluate(() => {
    window.mockState.syncSynced = true;
  });
  await popup.getByRole('button', { name: 'Sync verified catalog' }).click();
  await expect(popup.getByText('Catalog verified · 1 entry')).toBeVisible();
  await popup.getByRole('tab', { name: 'All entries' }).click();
  const entry = popup.getByRole('button', { name: '<img src=x onerror=alert(1)>' });
  await expect(entry).toBeVisible();
  expect(await popup.locator('#app img').count()).toBe(0);
  await entry.click();
  await expect(popup.getByRole('button', { name: /Unlock to view or copy/ })).toBeVisible();
  await expect(popup.locator('.detail-title .entry-icon')).toBeVisible();
  await expect(popup.getByRole('button', { name: /Unlock to view or copy/ }).locator('svg')).toBeVisible();
  await popup.getByText('Change entry icon').click();
  const png = await popup.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    canvas.getContext('2d').fillRect(0, 0, 8, 8);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await popup.getByLabel('Choose icon image').setInputFiles({
    name: 'synthetic.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  await expect(popup.locator('.detail-title .entry-icon img')).toBeVisible();
  await popup.getByRole('button', { name: 'Back to all entries' }).click();
  await expect(entry.locator('img')).toBeVisible();
  await entry.click();
  await popup.getByText('Change entry icon').click();
  await popup.getByRole('button', { name: 'Use generated icon' }).click();
  await expect(popup.locator('.detail-title .entry-icon img')).toHaveCount(0);
  await popup.getByLabel('Choose icon image').setInputFiles({
    name: 'synthetic.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  });
  await expect(
    popup.getByText('Could not save this icon. Choose a supported image or try another site.'),
  ).toBeVisible();
  await expect(popup.locator('.detail-title .entry-icon img')).toHaveCount(0);
}

test('trusted enrollment creates a stable public request and pins only a manual fingerprint', async ({
  context,
  extensionId,
}) => {
  const options = await openSetup(context, extensionId);
  await fillConnectionDraft(options);
  await options.close();
  const reopened = await reopenWithDraft(context, extensionId);
  await submitEnrollmentForm(reopened);
  await verifyRequest(reopened);
  await pinMaster(reopened);
  await installRuntimeMock(reopened);
  await verifyPendingSync(reopened);
  await verifyApprovedSettings(reopened);
  await verifyOriginMappings(reopened);
  await verifyReload(reopened);
  await verifyPopupStates(context, extensionId);
});
