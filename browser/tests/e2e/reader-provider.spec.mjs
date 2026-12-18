// End-to-end synthetic Go-vault integration through the real production provider.
import {
  clickIndicator,
  decorated,
  expect,
  openOptions,
  openPopup,
  pendingView,
  stats,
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

const ALPHA = 'https://alpha.localhost:8443';
const ALPHA_OTHER_PORT = 'https://alpha.localhost:8444';

/** Clicks the page's indicator and opens the popup on the resulting fill request. */
async function requestFill(context, extensionId, worker, page, count) {
  await page.bringToFront();
  await clickIndicator(page.locator('#password'));
  await expect.poll(async () => (await stats(worker)).messages['passmesh:request-fill'] ?? 0).toBeGreaterThan(count);
  const popup = await openPopup(context, extensionId);
  await expect(popup.getByText('FILL LOGIN', { exact: true })).toBeVisible();
  return popup;
}

test('real provider syncs, links an exact origin, unlocks inline, fills, and fails closed while locked', async ({
  context,
  extensionId,
  server,
  worker,
}) => {
  // This integration generates a Go vault with a fresh build cache and keys.
  test.setTimeout(90_000);
  const vault = await createSampleVault();
  try {
    const { entryId } = vault;
    const apiRequests = [];
    server.setApiResponder(vaultApi(vault, { onRequest: (path) => apiRequests.push(path) }));

    const page = await context.newPage();
    await page.goto(`${ALPHA}/login.html`);
    const popup = await openPopup(context, extensionId);
    await seedEnrollment(popup, vault, { token: 'synthetic-read-only-token' });
    await popup.close();
    await page.reload();
    await decorated(page.locator('#password'));

    // The seeded record already pins the master, so setup resumes at step 5.
    const options = await openOptions(context, extensionId);
    await options.getByRole('button', { name: 'Check for approval' }).click();
    await expect(options.getByText(/^Catalog verified · \d+ entr/)).toBeVisible();
    expect(apiRequests).toContain(`/repos/synthetic/vault/contents/catalogs/${vault.info.reader_id}.pgp`);
    await options.getByRole('textbox', { name: 'Exact HTTPS origin' }).fill(ALPHA);
    await options.getByRole('combobox', { name: 'Entry for this origin' }).selectOption(entryId);
    await options.getByRole('button', { name: 'Link entry to this origin' }).click();
    await expect(options.getByText(`Linked ${vault.entryPath} to ${ALPHA}.`)).toBeVisible();

    // The popup's This site tab manages links for the active HTTPS tab.
    const sitePopup = await openPopup(context, extensionId);
    await sitePopup.evaluate(async (id) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      canvas.getContext('2d').fillRect(0, 0, 8, 8);
      await chrome.storage.local.set({ 'passmesh.entry-icons.v1': { [id]: canvas.toDataURL('image/png') } });
    }, entryId);
    await page.bringToFront();
    await sitePopup.reload();
    await expect(sitePopup.getByText(ALPHA, { exact: true })).toBeVisible();
    await expect(sitePopup.locator('.site-card .site-icon img')).toBeVisible();
    await expect(sitePopup.locator('.rows .entry-icon img')).toBeVisible();
    await sitePopup.getByRole('button', { name: `Unlink ${vault.entryPath}` }).click();
    await expect(sitePopup.getByText('No entry is linked to this site yet.')).toBeVisible();
    await expect(sitePopup.locator('.site-card .site-icon')).toHaveText('A');
    await sitePopup.getByRole('button', { name: 'Link an entry' }).click();
    await sitePopup.getByRole('combobox', { name: 'Entry to link' }).selectOption(entryId);
    await sitePopup.getByRole('button', { name: 'Link to this site' }).click();
    await expect(sitePopup.getByRole('button', { name: `Unlink ${vault.entryPath}` })).toBeVisible();
    await expect(sitePopup.locator('.rows .entry-icon img')).toBeVisible();
    // Without a custom icon, a single linked entry keeps the site's icon.
    await sitePopup.evaluate(() => chrome.storage.local.remove('passmesh.entry-icons.v1'));
    await page.bringToFront();
    await sitePopup.reload();
    await expect(sitePopup.getByRole('button', { name: `Unlink ${vault.entryPath}` })).toBeVisible();
    await expect(sitePopup.locator('.site-card .site-icon')).toHaveText('A');

    // Linking from a page with a cached favicon saves it as the entry's icon.
    await sitePopup.getByRole('button', { name: `Unlink ${vault.entryPath}` }).click();
    await expect(sitePopup.getByText('No entry is linked to this site yet.')).toBeVisible();
    const branded = await context.newPage();
    await branded.goto(`${ALPHA}/branded.html`);
    await expect
      .poll(() =>
        sitePopup.evaluate(
          async (url) => (await chrome.tabs.query({ url }))[0]?.favIconUrl ?? '',
          `${ALPHA}/branded.html`,
        ),
      )
      .toBe(`${ALPHA}/branded-icon.png`);
    await branded.bringToFront();
    await sitePopup.reload();
    await expect(sitePopup.locator('.site-card .site-icon img')).toBeVisible();
    await sitePopup.getByRole('button', { name: 'Link an entry' }).click();
    await sitePopup.getByRole('combobox', { name: 'Entry to link' }).selectOption(entryId);
    await sitePopup.getByRole('button', { name: 'Link to this site' }).click();
    await expect(sitePopup.getByRole('button', { name: `Unlink ${vault.entryPath}` })).toBeVisible();
    const savedIcon = await sitePopup.evaluate(
      async (id) => (await chrome.storage.local.get('passmesh.entry-icons.v1'))['passmesh.entry-icons.v1']?.[id] ?? '',
      entryId,
    );
    expect(savedIcon).toMatch(/^data:image\/png;base64,/);
    await expect(sitePopup.locator('.rows .entry-icon img')).toHaveAttribute('src', savedIcon);
    await expect(sitePopup.locator('.site-card .site-icon img')).toHaveAttribute('src', savedIcon);
    await branded.close();
    await sitePopup.close();

    // A same host with a different port shares browser host permission but has
    // no exact local link, so its request is rejected.
    const otherOriginPage = await context.newPage();
    await otherOriginPage.goto(`${ALPHA_OTHER_PORT}/login.html`);
    await decorated(otherOriginPage.locator('#password'));
    const otherPopup = await requestFill(context, extensionId, worker, otherOriginPage, 0);
    await expect(otherPopup.getByRole('button', { name: `Link ${vault.entryPath}` })).toBeVisible();
    await otherPopup.getByRole('button', { name: `Link ${vault.entryPath}` }).click();
    await expect(otherPopup.getByRole('button', { name: vault.entryPath, exact: true })).toBeVisible();
    await otherPopup.getByRole('button', { name: vault.entryPath, exact: true }).click();
    await otherPopup.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
    await otherPopup.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(otherOriginPage.locator('#password')).toHaveValue('value of dev/github');
    await options.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:lock' }));

    // Selecting an entry while locked asks for the passphrase before any request.
    const locked = await requestFill(context, extensionId, worker, page, 1);
    await locked.getByRole('button', { name: vault.entryPath, exact: true }).click();
    const passphrase = locked.getByLabel('Secret key passphrase');
    await expect(passphrase).toBeVisible();
    await expect(page.locator('#password')).toHaveValue('');
    await passphrase.fill(SAMPLE_PASSPHRASE);
    await locked.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.locator('#password')).toHaveValue('value of dev/github');
    expect(apiRequests.some((path) => path.endsWith(`/entries/${entryId}.pgp`))).toBe(true);
    await expect(locked.getByRole('button', { name: /^Unlocked · / })).toBeVisible();
    await locked.getByRole('button', { name: /^Unlocked · / }).click();
    await expect(locked.getByRole('button', { name: 'Locked', exact: true })).toBeVisible();

    // The worker itself refuses a locked fill, whatever the page shows.
    await page.locator('#password').fill('');
    const refused = await requestFill(context, extensionId, worker, page, 2);
    const view = await pendingView(refused);
    const result = await refused.evaluate(
      ({ requestId, entryId: id }) =>
        chrome.runtime.sendMessage({ type: 'passmesh:authorize', requestId, entryId: id }),
      { requestId: view.requestId, entryId },
    );
    expect(result).toEqual({ ok: false, reason: 'entry-not-allowed' });
    await expect(page.locator('#password')).toHaveValue('');

    // One-time mode asks for the passphrase on every fill.
    await options.bringToFront();
    await options.getByLabel('Ask for the passphrase').selectOption('0');
    await expect(options.getByText('The passphrase is now requested for every fill and reveal.')).toBeVisible();
    const oneTime = await requestFill(context, extensionId, worker, page, 3);
    await oneTime.getByRole('button', { name: vault.entryPath, exact: true }).click();
    await oneTime.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
    await oneTime.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('#password')).toHaveValue('value of dev/github');

    // Browse, search and reveal from the popup tabs after a manual sync.
    const home = await openPopup(context, extensionId);
    const sync = home.getByRole('button', { name: 'Sync verified catalog' });
    await sync.click();
    await expect(sync).toBeEnabled();
    await expect(home.getByText(/^Catalog verified · \d+ entr/)).toBeVisible();
    expect(
      await home.evaluate(
        ({ id }) =>
          chrome.runtime.sendMessage({
            type: 'passmesh:fetch-site-icon',
            entryId: id,
            origin: 'https://unlinked.example',
          }),
        { id: entryId },
      ),
    ).toEqual({ ok: false });
    await home.getByRole('tab', { name: 'All entries' }).click();
    const search = home.getByRole('searchbox', { name: 'Search entries by name' });
    await search.fill('no-such-entry');
    await expect(home.getByRole('button', { name: vault.entryPath, exact: true })).toBeHidden();
    await search.fill(vault.entryPath);
    await home.getByRole('button', { name: vault.entryPath, exact: true }).click();
    const field = home.getByLabel('password value');
    const reveal = home.locator('.field-row').filter({ has: field }).getByRole('button', { name: 'Reveal' });
    await reveal.click();
    await home.getByLabel('Secret key passphrase').fill(SAMPLE_PASSPHRASE);
    await home.getByRole('button', { name: 'Continue' }).click();
    await expect(field).toHaveValue('value of dev/github');
    await expect(field).toHaveAttribute('type', 'text');
    const entryReads = apiRequests.filter((path) => path.endsWith(`/entries/${entryId}.pgp`)).length;
    await home.locator('.field-row').filter({ has: field }).getByRole('button', { name: 'Hide' }).click();
    await expect(field).toHaveAttribute('type', 'password');
    expect(apiRequests.filter((path) => path.endsWith(`/entries/${entryId}.pgp`)).length).toBe(entryReads);
  } finally {
    server.setApiResponder(null);
    await removeSampleVault(vault);
  }
});
