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

  const allowed = new Set([new URL(ALPHA).host, new URL(BETA).host]);
  const unexpected = [...hosts].filter((host) => !allowed.has(host) && host !== extensionId);
  expect(unexpected).toEqual([]);
  expect(context.errors).toEqual([]);
});

test('manifest and page isolation', async ({ context, worker, extensionId }) => {
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.permissions ?? []).toEqual(['activeTab', 'alarms', 'favicon', 'storage']);
  expect(manifest.optional_host_permissions).toBeUndefined();
  expect(manifest.options_ui).toEqual({ page: 'options.html', open_in_tab: true });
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
