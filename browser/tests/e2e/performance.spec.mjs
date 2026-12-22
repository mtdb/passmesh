// Deterministic local microbenchmark; reports measurements without a timing gate.
import { ALPHA, expect, test } from '../support/fixtures.mjs';

test('reports upstream detection time on a synthetic complex DOM', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  // Prove the engine initialized and classified the baseline fixture before
  // attributing any later lack of decoration to the complex-DOM scenario.
  await expect(page.locator('#username')).toHaveAttribute('data-ddg-autofill', 'true');
  const started = Date.now();
  await page.evaluate(() => {
    const root = document.createElement('main');
    root.id = 'benchmark-forms';
    for (let i = 0; i < 100; i++) {
      const form = document.createElement('form');
      const user = document.createElement('input');
      user.type = 'text';
      user.autocomplete = 'username';
      const userLabel = document.createElement('label');
      userLabel.append('Email ', user);
      const password = document.createElement('input');
      password.type = 'password';
      password.autocomplete = 'current-password';
      const passwordLabel = document.createElement('label');
      passwordLabel.append('Password ', password);
      form.append(
        userLabel,
        passwordLabel,
        Object.assign(document.createElement('button'), { type: 'submit', textContent: 'Sign in' }),
      );
      root.append(form);
    }
    document.body.append(root);
  });
  await expect
    .poll(async () => page.locator('#benchmark-forms [data-ddg-autofill="true"]').count(), { timeout: 10000 })
    .toBeGreaterThan(0)
    .catch(() => undefined);
  const elapsedMs = Date.now() - started;
  const decorated = await page.locator('#benchmark-forms [data-ddg-autofill="true"]').count();
  console.log(
    `synthetic DOM detection: ${elapsedMs} ms observation; ${decorated} fields decorated from 100 added forms`,
  );
});

test('benchmarks trusted popup rendering and search for 10,000 synthetic entries', async ({ context, extensionId }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.evaluate(async () =>
    chrome.storage.local.set({
      'passmesh.enrollment.v1': {
        state: 'pending',
        repository: 'synthetic/vault',
        token: 'synthetic-token',
        deviceId: '00000000-0000-4000-8000-000000000001',
        deviceName: 'synthetic',
        group: 'synthetic',
        catalogPublicKey: '',
        catalogPrivateKey: '',
        secretPublicKey: '',
        secretPrivateKey: '',
        requestJson: '{}',
        requestCode: 'synthetic',
        masterFingerprint: 'a'.repeat(40),
        syncInitialized: true,
      },
    }),
  );
  await popup.reload();
  await expect(popup.getByRole('tab', { name: 'All entries' })).toBeVisible();
  await popup.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (message) => {
      if (message?.type === 'passmesh:sync') return { ok: true, status: 'synced' };
      if (message?.type === 'passmesh:catalog')
        return {
          ok: true,
          access: 'read',
          changes: [],
          entries: Array.from({ length: 10_000 }, (_, i) => ({
            id: `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
            path: `synthetic/entry-${String(i).padStart(5, '0')}`,
            sha256: 'a'.repeat(64),
            fields: [],
          })),
        };
      if (message?.type === 'passmesh:origin-mappings') return { ok: true, mappings: [] };
      if (message?.type === 'passmesh:session-state') return { ok: true, unlocked: false, timeoutMs: 300_000 };
      return send(message);
    };
  });
  await popup.getByRole('button', { name: 'Sync verified catalog' }).click();
  await expect(popup.getByText('Catalog verified · 10000 entries')).toBeVisible();
  const renderStarted = await popup.evaluate(() => performance.now());
  await popup.getByRole('tab', { name: 'All entries' }).click();
  await expect(popup.getByRole('listitem')).toHaveCount(10_000, { timeout: 30_000 });
  const renderMs = await popup.evaluate((started) => performance.now() - started, renderStarted);

  const searchMs = await popup.getByRole('searchbox', { name: 'Search entries by name' }).evaluate((search) => {
    const list = search.nextElementSibling;
    if (!(list instanceof HTMLUListElement)) throw new Error('entry list is missing');
    const started = performance.now();
    search.value = 'entry-09999';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const elapsed = performance.now() - started;
    const visible = [...list.querySelectorAll('li')].filter((item) => !item.hidden).length;
    if (visible !== 1 || !list.querySelector('li:last-child')?.textContent?.includes('entry-09999'))
      throw new Error('search result mismatch');
    return elapsed;
  });
  console.log(
    `10,000-entry popup benchmark: render ${renderMs.toFixed(1)} ms; exact-name filter ${searchMs.toFixed(1)} ms; 1 result`,
  );
  await popup.close();
});
