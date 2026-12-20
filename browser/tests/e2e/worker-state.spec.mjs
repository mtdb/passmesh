// Worker lifetime and concurrency: state restored after Chrome stops the
// worker, the unlocked secret key session in storage.session, and races
// between catalog restore, enrollment and reset.
import {
  ALPHA,
  clickIndicator,
  decorated,
  expect,
  openOptions,
  openPopup,
  pendingView,
  stopWorker,
  test,
} from '../support/fixtures.mjs';
import {
  createSampleVault,
  removeSampleVault,
  SAMPLE_PASSPHRASE,
  seedEnrollment,
  vaultApi,
} from '../support/vault.mjs';

test.use({ variant: 'reader-test' });

const UNLOCKED_KEY = 'passmesh.unlocked-secret.v1';
let vault;

test.beforeAll(async () => {
  vault = await createSampleVault();
});

test.afterAll(async () => {
  await removeSampleVault(vault);
});

test.afterEach(({ server }) => {
  server.setApiResponder(null);
});

/** Seeds the enrollment, syncs, links ALPHA to the entry and, if asked, unlocks for `timeoutMs`. */
async function approvedReader(context, extensionId, { unlock = true, timeoutMs = 300_000 } = {}) {
  const options = await openOptions(context, extensionId);
  await seedEnrollment(options, vault);
  const result = await options.evaluate(
    async ({ origin, entryId, passphrase, unlock, timeoutMs }) => {
      const timeout = await chrome.runtime.sendMessage({ type: 'passmesh:set-timeout', timeoutMs });
      const sync = await chrome.runtime.sendMessage({ type: 'passmesh:sync' });
      const mapping = await chrome.runtime.sendMessage({ type: 'passmesh:set-origin-mapping', origin, entryId });
      const unlocked = unlock ? await chrome.runtime.sendMessage({ type: 'passmesh:unlock', passphrase }) : null;
      return { timeout, sync, mapping, unlocked };
    },
    { origin: ALPHA, entryId: vault.entryId, passphrase: SAMPLE_PASSPHRASE, unlock, timeoutMs },
  );
  expect(result.timeout).toEqual({ ok: true });
  expect(result.sync).toEqual({ ok: true, status: 'synced' });
  expect(result.mapping).toEqual({ ok: true });
  if (unlock) expect(result.unlocked).toEqual({ ok: true });
  return options;
}

async function sessionState(page) {
  return page.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:session-state' }));
}

async function storedUnlock(page) {
  return page.evaluate(async (key) => (await chrome.storage.session.get(key))[key] ?? null, UNLOCKED_KEY);
}

test('after the worker stops, fills still work and a timed unlock is kept', async ({
  context,
  extensionId,
  server,
}) => {
  test.setTimeout(90_000);
  server.setApiResponder(vaultApi(vault));
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  const options = await approvedReader(context, extensionId);
  await options.close();
  await page.reload();
  await decorated(page.locator('#password'));

  await stopWorker(context, extensionId);

  await page.bringToFront();
  await clickIndicator(page.locator('#password'));
  const popup = await openPopup(context, extensionId);
  await expect.poll(async () => (await pendingView(popup))?.candidates.length ?? 0).toBe(1);
  await popup.reload();
  await popup.getByRole('button', { name: vault.entryPath, exact: true }).click();
  await expect(page.locator('#password')).toHaveValue('value of dev/github');
  await expect(popup.getByLabel('Secret key passphrase')).toHaveCount(0);
});

test('locking removes the unlock kept for worker restarts', async ({ context, extensionId, server }) => {
  test.setTimeout(60_000);
  server.setApiResponder(vaultApi(vault));
  const options = await approvedReader(context, extensionId);
  const stored = await storedUnlock(options);
  expect(stored).toMatchObject({ deviceId: vault.info.reader_id });
  expect(stored.armoredKey).toContain('PRIVATE KEY');
  expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:lock' }))).toEqual({ ok: true });
  expect(await storedUnlock(options)).toBeNull();

  await stopWorker(context, extensionId);
  expect(await sessionState(options)).toMatchObject({ ok: true, unlocked: false });
});

test('a catalog restore racing a reset after a worker restart leaves no reader state', async ({
  context,
  extensionId,
  server,
}) => {
  test.setTimeout(60_000);
  server.setApiResponder(vaultApi(vault));
  const options = await approvedReader(context, extensionId);
  await stopWorker(context, extensionId);

  const race = await options.evaluate(async () => {
    const catalog = chrome.runtime.sendMessage({ type: 'passmesh:catalog' });
    const reset = chrome.runtime.sendMessage({ type: 'passmesh:reset' });
    return { catalog: await catalog, reset: await reset };
  });
  expect(race.reset).toMatchObject({ ok: true, status: 'reset' });
  const after = await options.evaluate(
    async (passphrase) => ({
      catalog: await chrome.runtime.sendMessage({ type: 'passmesh:catalog' }),
      session: await chrome.runtime.sendMessage({ type: 'passmesh:session-state' }),
      unlock: await chrome.runtime.sendMessage({ type: 'passmesh:unlock', passphrase }),
      local: await chrome.storage.local.get(null),
      stored: await chrome.storage.session.get(null),
    }),
    SAMPLE_PASSPHRASE,
  );
  expect(after.catalog).toEqual({ ok: false });
  expect(after.session).toMatchObject({ ok: true, unlocked: false });
  expect(after.unlock).toEqual({ ok: false });
  expect(after.local).toEqual({});
  expect(after.stored).toEqual({});
});

test('two concurrent enrollments create one device', async ({ context, extensionId }) => {
  test.setTimeout(60_000);
  const options = await openOptions(context, extensionId);
  const results = await options.evaluate(async () => {
    const message = {
      type: 'passmesh:enroll',
      repository: 'synthetic/vault',
      token: 'synthetic-token',
      deviceName: 'synthetic device',
      group: '',
      access: 'read',
      passphrase: 'synthetic-passphrase',
      confirmPassphrase: 'synthetic-passphrase',
    };
    return Promise.all([chrome.runtime.sendMessage(message), chrome.runtime.sendMessage(message)]);
  });
  expect(results.map((result) => result.ok)).toEqual([true, true]);
  expect(results.map((result) => result.alreadyPending).sort()).toEqual([false, true]);
  const stored = await options.evaluate(
    async () => (await chrome.storage.local.get('passmesh.enrollment.v1'))['passmesh.enrollment.v1'],
  );
  expect(results.map((result) => result.request.deviceId)).toEqual([stored.deviceId, stored.deviceId]);
});

test('a passphrase prompt replaced by another one does not leave its action stuck', async ({
  context,
  extensionId,
  server,
}) => {
  test.setTimeout(60_000);
  server.setApiResponder(vaultApi(vault));
  // One-time mode shows Reveal and Copy, and each asks for the passphrase.
  await approvedReader(context, extensionId, { unlock: false, timeoutMs: 0 });
  const popup = await openPopup(context, extensionId);
  await popup.getByRole('tab', { name: 'All entries' }).click();
  await popup.getByRole('button', { name: vault.entryPath, exact: true }).click();
  const row = popup.locator('.field-row').filter({ has: popup.getByLabel('password value') });
  const reveal = row.getByRole('button', { name: 'Reveal password' });
  await reveal.click();
  await expect(popup.getByLabel('Secret key passphrase')).toBeVisible();
  await expect(reveal).toBeDisabled();
  await row.getByRole('button', { name: 'Copy password' }).click();
  await popup.getByRole('button', { name: 'Cancel' }).click();
  await expect(popup.getByLabel('Secret key passphrase')).toHaveCount(0);
  await expect(reveal).toBeEnabled();
});
