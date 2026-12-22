// Failure and recovery with the real production reader (plan S09): failed
// syncs, withdrawn catalogs, token replacement, cleared cache after a worker
// restart, and missing rollback state.
import {
  ALPHA,
  clickIndicator,
  decorated,
  expect,
  expectNoFill,
  openOptions,
  openPopup,
  pendingView,
  stopWorker,
  test,
  waitForRequest,
} from '../support/fixtures.mjs';
import {
  createSampleVault,
  removeSampleVault,
  SAMPLE_PASSPHRASE,
  seedEnrollment,
  vaultApi,
} from '../support/vault.mjs';

test.use({ variant: 'reader-test' });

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

function catalogPath() {
  return `/repos/synthetic/vault/contents/catalogs/${vault.info.reader_id}.pgp`;
}

function tokenApi(expectedToken) {
  return (request, response) => {
    if (request.headers.authorization !== `Bearer ${expectedToken}`) {
      response.writeHead(401, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    vaultApi(vault)(request, response);
  };
}

/** Seeds the pinned enrollment and maps ALPHA, leaving the options page on Settings. */
async function seedAndLink(context, extensionId) {
  const options = await openOptions(context, extensionId);
  await seedEnrollment(options, vault, { token: 'synthetic-old-token' });
  await options.reload();
  await options.getByRole('button', { name: 'Check for approval' }).click();
  await expect(options.getByText(/^Catalog verified · \d+ entr/)).toBeVisible();
  await options.getByRole('textbox', { name: 'Exact HTTPS origin' }).fill(ALPHA);
  await options.getByRole('combobox', { name: 'Entry for this origin' }).selectOption(vault.entryId);
  await options.getByRole('button', { name: 'Link entry to this origin' }).click();
  await expect(options.getByText(`Linked ${vault.entryPath} to ${ALPHA}.`)).toBeVisible();
  return options;
}

async function localIdentity(options) {
  return options.evaluate(async () => {
    const local = await chrome.storage.local.get(null);
    const enrollment = local['passmesh.enrollment.v1'];
    const rollback = local['passmesh.rollback.v1'];
    return {
      token: enrollment.token,
      deviceId: enrollment.deviceId,
      catalogPrivateKey: enrollment.catalogPrivateKey,
      secretPrivateKey: enrollment.secretPrivateKey,
      masterFingerprint: enrollment.masterFingerprint,
      rollback: {
        generation: rollback.generation,
        catalogHash: rollback.catalogHash,
        commit: rollback.commit,
        masterPublicKey: rollback.masterPublicKey,
      },
    };
  });
}

test('failed sync and withdrawn catalog keep keys and rollback state; a new token recovers', async ({
  context,
  extensionId,
  server,
  worker,
}) => {
  test.setTimeout(90_000);
  server.setApiResponder(tokenApi('synthetic-old-token'));
  const options = await seedAndLink(context, extensionId);
  const before = await localIdentity(options);

  // An expired or revoked token is reported, not treated as a successful sync.
  server.setApiResponder(tokenApi('synthetic-new-token'));
  expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }))).toEqual({
    ok: false,
    status: 'error',
    reason: 'github-auth',
  });
  await options.getByRole('button', { name: 'Sync now' }).click();
  await expect(options.getByText(/^Using previously verified catalog\. GitHub rejected the token\./)).toBeVisible();
  expect(await localIdentity(options)).toEqual(before);

  // Replacing the token in trusted UI preserves device keys, pin and rollback state.
  await options.getByLabel('Replacement fine-grained token').fill('synthetic-new-token');
  await options.getByRole('button', { name: 'Save token' }).click();
  await expect(options.getByText('Token updated. Sync to verify repository access.')).toBeVisible();
  await options.getByRole('button', { name: 'Sync now' }).click();
  await expect(options.getByText('Catalog verified.')).toBeVisible();
  const recovered = await localIdentity(options);
  expect(recovered.token).toBe('synthetic-new-token');
  expect(recovered.rollback).toEqual(before.rollback);
  expect(recovered).toMatchObject({
    deviceId: before.deviceId,
    catalogPrivateKey: before.catalogPrivateKey,
    secretPrivateKey: before.secretPrivateKey,
    masterFingerprint: before.masterFingerprint,
  });

  // A withdrawn or missing device catalog fails closed without resetting rollback state.
  server.setApiResponder((request, response) => {
    if (new URL(request.url ?? '/', 'https://api.localhost').pathname === catalogPath()) {
      response.writeHead(404, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    tokenApi('synthetic-new-token')(request, response);
  });
  expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }))).toEqual({
    ok: false,
    status: 'error',
    reason: 'github-not-found',
  });
  expect((await localIdentity(options)).rollback).toEqual(before.rollback);

  // Once the catalog is readable again, sync recovers and a fresh fill works.
  server.setApiResponder(tokenApi('synthetic-new-token'));
  await options.getByRole('button', { name: 'Sync now' }).click();
  await expect(options.getByText('Catalog verified.')).toBeVisible();
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#password'));
  await clickIndicator(page.locator('#password'));
  await waitForRequest(worker);
  const popup = await openPopup(context, extensionId);
  await popup.getByRole('button', { name: vault.entryPath, exact: true }).click();
  await popup.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
  await popup.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.locator('#password')).toHaveValue('value of dev/github');
});

test('clearing the catalog cache fails closed until sync; missing rollback state is not bypassed', async ({
  context,
  extensionId,
  server,
}) => {
  test.setTimeout(90_000);
  server.setApiResponder(vaultApi(vault));
  const options = await seedAndLink(context, extensionId);
  const before = await localIdentity(options);

  // Without the cached ciphertext, a restarted worker has no catalog to serve.
  await options.evaluate(() => chrome.storage.local.remove('passmesh.catalog-cache.v1'));
  await stopWorker(context, extensionId);
  expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:catalog' }))).toEqual({ ok: false });
  expect((await localIdentity(options)).rollback).toEqual(before.rollback);

  const unavailable = await context.newPage();
  await unavailable.goto(`${ALPHA}/login.html`);
  await decorated(unavailable.locator('#password'));
  // Fields are decorated generically, but with no verified catalog a click
  // creates no fill request and the trusted popup shows no fill view.
  await clickIndicator(unavailable.locator('#password'));
  await unavailable.waitForTimeout(300);
  const emptyPopup = await openPopup(context, extensionId);
  await expectNoFill(emptyPopup);
  expect(await pendingView(emptyPopup)).toBeNull();
  await expect(unavailable.locator('#username')).toHaveValue('');
  await expect(unavailable.locator('#password')).toHaveValue('');
  await emptyPopup.close();
  await unavailable.close();

  // Sync recreates the cache; fills recover with the same device state.
  await options.getByRole('button', { name: 'Sync now' }).click();
  await expect(options.getByText('Catalog verified.')).toBeVisible();
  expect((await localIdentity(options)).rollback).toEqual(before.rollback);
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#password'));
  await clickIndicator(page.locator('#password'));
  const popup = await openPopup(context, extensionId);
  await expect.poll(async () => (await pendingView(popup))?.candidates.length ?? 0).toBe(1);
  await popup.reload();
  await popup.getByRole('button', { name: vault.entryPath, exact: true }).click();
  await popup.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
  await popup.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.locator('#password')).toHaveValue('value of dev/github');

  // Removing saved rollback state after a verified sync cannot be reset by syncing.
  await options.evaluate(() => chrome.storage.local.remove('passmesh.rollback.v1'));
  await options.getByRole('button', { name: 'Sync now' }).click();
  await expect(
    options.getByText('The catalog conflicts with saved rollback protection. Check the master vault state.'),
  ).toBeVisible();
  expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:sync' }))).toEqual({
    ok: false,
    status: 'error',
    reason: 'rollback',
  });
  expect(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:catalog' }))).toEqual({ ok: false });
  expect(await options.evaluate(() => chrome.storage.local.get('passmesh.rollback.v1'))).toEqual({});
});
