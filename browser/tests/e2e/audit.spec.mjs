// Runtime audit (plan B12 and task 9): clean startup, no unexpected network
// traffic, the expected manifest, and no page-visible extension resources.
import {
  ALPHA,
  BETA,
  choose,
  clickIndicator,
  decorated,
  expect,
  openPopup,
  test,
  waitForRequest,
} from '../support/fixtures.mjs';

test('a full flow makes no requests beyond the local fixtures', async ({ context, worker, extensionId }) => {
  const hosts = new Set();
  context.on('request', (request) => hosts.add(new URL(request.url()).host));
  worker.on('request', (request) => hosts.add(`worker:${new URL(request.url()).host}`));

  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  await clickIndicator(page.locator('#username'));
  await waitForRequest(worker);
  const popup = await openPopup(context, extensionId);
  await choose(popup, 'spike/alpha-primary');
  await page.goto(`${BETA}/otp-login.html`);
  await decorated(page.locator('#otp'));
  await page.waitForTimeout(500);

  const unexpected = [...hosts].filter((host) => !/^(alpha|beta)\.localhost:8443$/.test(host) && host !== extensionId);
  expect(unexpected).toEqual([]);
  expect(context.errors).toEqual([]);
});

test('manifest and page isolation', async ({ context, worker, extensionId }) => {
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.permissions ?? []).toEqual(['activeTab', 'scripting', 'storage']);
  expect(manifest.optional_host_permissions).toEqual(['https://*/*']);
  expect(manifest.host_permissions).toEqual(['https://api.github.com/*', 'https://*.localhost/*']);
  expect(manifest.content_scripts?.map((script) => script.matches)).toEqual([['https://*.localhost/*']]);
  expect(manifest.web_accessible_resources).toBeUndefined();
  expect(manifest.externally_connectable).toBeUndefined();

  // Pages cannot load extension resources (no web_accessible_resources).
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  const status = await page.evaluate(async (id) => {
    try {
      await fetch(`chrome-extension://${id}/content.js`);
      return 'loaded';
    } catch {
      return 'blocked';
    }
  }, extensionId);
  expect(status).toBe('blocked');
});

test('site access UI rejects non-HTTPS and non-origin inputs', async ({ context, extensionId }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const site = popup.getByRole('textbox', { name: 'HTTPS site origin' });
  const enable = popup.getByRole('button', { name: 'Enable site access' });
  for (const invalid of ['http://example.com', 'https://example.com/login']) {
    await site.fill(invalid);
    await enable.click();
    await expect(popup.getByText('Enter a valid HTTPS origin without a path.')).toBeVisible();
  }
  await popup.close();
});
