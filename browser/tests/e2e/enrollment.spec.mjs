import { expect, openPopup, test } from '../support/fixtures.mjs';

test('trusted enrollment creates a stable public request and pins only a manual fingerprint', async ({ context, extensionId }) => {
  let popup = await openPopup(context, extensionId);
  await popup.waitForTimeout(500);
  await expect(popup.getByText('Connect your vault')).toBeVisible();
  await popup.getByRole('button', { name: 'Continue' }).click();
  await expect(popup.getByText('Enter a repository and token to continue.')).toBeVisible();
  const fields = popup.getByRole('textbox');
  await fields.nth(0).fill('https://github.com/example/vault');
  await expect(popup.getByRole('link', { name: 'Create a fine-grained token ↗' })).toHaveAttribute('href', 'https://github.com/settings/personal-access-tokens/new');
  await popup.getByLabel('Fine-grained GitHub token (Contents: read only)').fill('synthetic-token');
  await expect.poll(() => popup.evaluate(() => chrome.storage.session.get('passmesh.enrollment.repositoryDraft'))).toEqual({ 'passmesh.enrollment.repositoryDraft': 'https://github.com/example/vault' });
  await popup.close();
  popup = await openPopup(context, extensionId);
  await expect(popup.getByLabel('GitHub repository (owner/repo or URL)')).toHaveValue('https://github.com/example/vault');
  await expect(popup.getByLabel('Fine-grained GitHub token (Contents: read only)')).toHaveValue('');
  await popup.getByLabel('Fine-grained GitHub token (Contents: read only)').fill('synthetic-token');
  await popup.getByRole('button', { name: 'Continue' }).click();
  await expect(popup.getByText('Name this browser')).toBeVisible();
  await popup.getByRole('button', { name: 'Back' }).click();
  await expect(popup.getByLabel('GitHub repository (owner/repo or URL)')).toHaveValue('https://github.com/example/vault');
  await popup.getByRole('button', { name: 'Continue' }).click();
  await popup.getByLabel('Device name').fill('test-browser');
  await popup.getByLabel('Requested group (optional)').fill('test-group');
  await popup.getByRole('button', { name: 'Continue' }).click();
  await expect(popup.getByText('Protect your secret key')).toBeVisible();
  await popup.getByRole('textbox', { name: 'Secret key passphrase', exact: true }).fill('synthetic-passphrase');
  await popup.getByRole('textbox', { name: 'Confirm secret key passphrase', exact: true }).fill('synthetic-passphrase');
  await popup.getByRole('button', { name: 'Create enrollment request' }).click();
  const request = popup.getByRole('textbox', { name: 'Public enrollment request' });
  await expect(request).toHaveValue(/^passmesh-request:/);
  await expect.poll(() => popup.evaluate(() => chrome.storage.session.get('passmesh.enrollment.repositoryDraft'))).toEqual({});
  const firstText = await request.inputValue();
  await popup.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (text) => { window.copiedCommand = text; },
      configurable: true,
    });
  });
  await popup.getByRole('button', { name: 'Copy command' }).click();
  await expect(popup.getByRole('button', { name: 'Command copied' })).toBeVisible();
  expect(await popup.evaluate(() => window.copiedCommand)).toBe(`passmesh device add ${firstText}`);
  const status = await popup.locator('#app').innerText();
  expect(status).toContain('compare code');
  expect(status).not.toContain('synthetic-token');
  expect(status).not.toContain('synthetic-passphrase');

  const decoded = await popup.evaluate((text) => {
    const encoded = text.slice('passmesh-request:'.length).replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(encoded));
  }, firstText);
  expect(decoded).toMatchObject({ schema: 1, kind: 'request', name: 'test-browser', group: 'test-group' });
  expect(decoded.ssh_key).toBeUndefined();
  expect(JSON.stringify(decoded)).not.toContain('synthetic-token');
  expect(JSON.stringify(decoded)).not.toContain('synthetic-passphrase');

  const denied = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:pin-master', fingerprint: 'bad' }));
  expect(denied.ok).toBe(false);
  const fingerprint = 'a'.repeat(40);
  await popup.getByLabel('Master fingerprint from a trusted channel').fill(fingerprint);
  await popup.getByRole('button', { name: 'Pin master fingerprint' }).click();
  await expect(popup.getByRole('button', { name: 'Sync verified catalog' })).toBeVisible();
  await expect(popup.getByText('Master fingerprint pinned. Sync the catalog when the master has published this device.')).toBeVisible();

  await popup.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.syncMessages = [];
    window.catalogMessages = [];
    window.mappingMessages = [];
    window.sessionMessages = [];
    window.unlockMessages = [];
    window.lockMessages = [];
    window.mappings = [];
    window.sessionUnlocked = false;
    window.catalogPath = '<img src=x onerror=alert(1)>';
    window.advanceCatalogOnSync = false;
    chrome.runtime.sendMessage = async (message) => {
      if (message?.type === 'passmesh:session-state') {
        window.sessionMessages.push(message);
        return { ok: true, unlocked: window.sessionUnlocked };
      }
      if (message?.type === 'passmesh:unlock') {
        window.unlockMessages.push(message);
        window.sessionUnlocked = true;
        return { ok: true };
      }
      if (message?.type === 'passmesh:lock') {
        window.lockMessages.push(message);
        window.sessionUnlocked = false;
        return { ok: true };
      }
      if (message?.type === 'passmesh:origin-mappings') return { ok: true, mappings: window.mappings };
      if (message?.type === 'passmesh:set-origin-mapping') {
        window.mappingMessages.push(message);
        window.mappings.push({ ...message, entryPath: window.catalogPath });
        return { ok: true };
      }
      if (message?.type === 'passmesh:remove-origin-mapping') {
        window.mappingMessages.push(message);
        window.mappings = window.mappings.filter((row) => row.entryId !== message.entryId || row.origin !== message.origin);
        return { ok: true };
      }
      if (message?.type === 'passmesh:sync') {
        window.syncMessages.push(message);
        return { ok: false, status: 'pending', detail: 'secret entry name must not be shown' };
      }
      if (message?.type === 'passmesh:catalog') {
        window.catalogMessages.push(message);
        return { ok: true, entries: [
          { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', path: window.catalogPath, fields: ['username', 'password'] },
        ] };
      }
      return send(message);
    };
  });
  await popup.getByRole('button', { name: 'Sync verified catalog' }).click();
  await expect(popup.getByText('No published catalog is ready yet. Try again after the master publishes.')).toBeVisible();
  expect(await popup.evaluate(() => window.syncMessages)).toEqual([{ type: 'passmesh:sync' }]);
  expect(await popup.locator('#app').innerText()).not.toContain('secret entry name');

  await popup.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (message) => message?.type === 'passmesh:sync'
      ? (() => {
        if (window.advanceCatalogOnSync) window.catalogPath = 'renamed/new-entry';
        window.sessionUnlocked = false;
        return { ok: true, status: 'synced' };
      })()
      : send(message);
  });
  await popup.getByRole('button', { name: 'Sync verified catalog' }).click();
  await expect(popup.getByText('Catalog verified. You can browse available entries.')).toBeVisible();
  await popup.getByRole('button', { name: 'Show available entries' }).click();
  await expect(popup.getByRole('listitem').getByText('<img src=x onerror=alert(1)>')).toBeVisible();
  await expect(popup.getByText('Fields: username, password')).toBeVisible();
  expect(await popup.locator('#app img').count()).toBe(0);
  expect(await popup.evaluate(() => window.catalogMessages)).toEqual([{ type: 'passmesh:catalog' }]);

  await popup.getByLabel('Exact HTTPS origin').fill('http://example.com');
  await expect(popup.getByText('Enter an HTTPS origin without a path, query, fragment or credentials.')).toBeVisible();
  await popup.getByLabel('Exact HTTPS origin').fill('https://Example.com:443/');
  await expect(popup.getByText('Confirm destination: https://example.com')).toBeVisible();
  await popup.getByRole('button', { name: 'Map entry to this origin' }).click();
  await expect(popup.getByText('Mapped <img src=x onerror=alert(1)> to https://example.com.')).toBeVisible();
  expect(await popup.evaluate(() => window.mappingMessages)).toEqual([{
    type: 'passmesh:set-origin-mapping', origin: 'https://example.com', entryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  }]);
  await popup.getByRole('button', { name: 'Remove mapping' }).click();
  expect(await popup.evaluate(() => window.mappingMessages.at(-1))).toEqual({
    type: 'passmesh:remove-origin-mapping', origin: 'https://example.com', entryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  });

  await popup.getByLabel('Secret key passphrase to unlock').fill('synthetic-unlock-passphrase');
  await popup.getByRole('button', { name: 'Unlock' }).click();
  await expect(popup.getByRole('button', { name: 'Lock' })).toBeVisible();
  expect(await popup.evaluate(() => window.unlockMessages)).toEqual([{ type: 'passmesh:unlock', passphrase: 'synthetic-unlock-passphrase' }]);
  await expect(popup.getByLabel('Secret key passphrase to unlock')).toHaveValue('');
  await popup.getByRole('button', { name: 'Lock' }).click();
  expect(await popup.evaluate(() => window.lockMessages)).toEqual([{ type: 'passmesh:lock' }]);
  expect(await popup.locator('#app').innerText()).not.toContain('synthetic-unlock-passphrase');

  await popup.getByLabel('Exact HTTPS origin').fill('https://example.com');
  await popup.getByRole('button', { name: 'Map entry to this origin' }).click();
  await expect(popup.getByRole('button', { name: 'Remove mapping' })).toBeVisible();
  await popup.getByLabel('Secret key passphrase to unlock').fill('synthetic-unlock-passphrase');
  await popup.getByRole('button', { name: 'Unlock' }).click();
  await expect(popup.getByRole('button', { name: 'Lock' })).toBeVisible();
  await popup.evaluate(() => { window.advanceCatalogOnSync = true; });
  await popup.getByRole('button', { name: 'Sync verified catalog' }).click();
  await expect(popup.getByText('Secret key is locked.')).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Unlock' })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Lock', exact: true })).toBeHidden();
  await expect(popup.getByRole('button', { name: 'Show available entries' })).toBeEnabled();
  await expect(popup.getByText('LOCAL ORIGIN MAPPINGS')).toHaveCount(0);
  await popup.getByRole('button', { name: 'Show available entries' }).click();
  await expect(popup.getByRole('listitem').getByText('renamed/new-entry')).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Remove mapping' })).toHaveCount(0);

  await popup.reload();
  await expect(popup.getByRole('textbox', { name: 'Public enrollment request' })).toHaveValue(firstText);
  await expect(popup.getByRole('button', { name: 'Sync verified catalog' })).toBeVisible();
  const state = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:enrollment-state' }));
  expect(JSON.stringify(state)).not.toContain('synthetic-token');
  expect(JSON.stringify(state)).not.toContain('PRIVATE KEY');
  expect(state.masterFingerprint).toBe(fingerprint);
});
