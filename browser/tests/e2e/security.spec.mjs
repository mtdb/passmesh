// Origin, decoy, stale-target, navigation and worker-lifetime checks
// (plan B05, B06, B07, B11, S14-like worker restart).
import {
  ALPHA,
  ALPHA_OTHER_PORT,
  BETA,
  choose,
  clickIndicator,
  decorated,
  EVIL,
  expect,
  expectNoFill,
  openPopup,
  pendingView,
  stats,
  test,
  waitForRequest,
} from '../support/fixtures.mjs';

for (const [name, origin] of [
  ['unmapped host', EVIL],
  ['same host, different port', ALPHA_OTHER_PORT],
]) {
  test(`indicator opens trusted selection without exposing availability on an ${name}`, async ({
    context,
    worker,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.goto(`${origin}/login.html`);
    await decorated(page.locator('#username'));
    await clickIndicator(page.locator('#username'));
    await page.waitForTimeout(300);
    expect((await stats(worker)).messages['passmesh:availability']).toBeUndefined();
    expect((await stats(worker)).messages['passmesh:request-fill']).toBeGreaterThan(0);
    const popup = await openPopup(context, extensionId);
    await expect(popup.getByText('FILL LOGIN', { exact: true })).toBeVisible();
    expect((await pendingView(popup)).candidates).toEqual([]);
  });
}

test('a cross-origin frame gets nothing, even for an origin that has entries', async ({ context, worker }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/iframe-cross.html`);
  const frame = page.frameLocator('#frame');
  await decorated(frame.locator('#username'));
  await clickIndicator(frame.locator('#username'));
  await expect.poll(async () => (await stats(worker)).rejected['cross-origin-frame'] ?? 0).toBeGreaterThan(0);
});

const DECOYS = [
  'display',
  'visibility',
  'offscreen',
  'tiny',
  'transparent',
  'transparent-parent',
  'clipped',
  'behind',
  'disabled',
  'readonly',
];
for (const kind of DECOYS) {
  test(`hidden decoy (${kind}) receives nothing`, async ({ context, worker, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${ALPHA}/decoy.html?kind=${kind}`);
    await decorated(page.locator('#password'));
    await clickIndicator(page.locator('#password'));
    await waitForRequest(worker);
    const popup = await openPopup(context, extensionId);
    await choose(popup, 'spike/alpha-primary');
    await expect(page.locator('#password')).toHaveValue('synthetic-alpha-1');
    expect(await page.locator('#decoy').inputValue()).toBe('');
  });
}

test('page and content worlds cannot read extension storage', async ({ context, extensionId }) => {
  const popup = await openPopup(context, extensionId);
  await popup.evaluate(async () => {
    await chrome.storage.local.set({ 'passmesh.test.local-sentinel': 'synthetic-local-marker' });
    await chrome.storage.session.set({ 'passmesh.test.session-sentinel': 'synthetic-session-marker' });
  });

  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const isolatedContexts = new Set();
  cdp.on('Runtime.executionContextCreated', ({ context: executionContext }) => {
    if (executionContext.auxData?.type === 'isolated') isolatedContexts.add(executionContext.id);
  });
  cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) => isolatedContexts.delete(executionContextId));
  cdp.on('Runtime.executionContextsCleared', () => isolatedContexts.clear());
  await cdp.send('Runtime.enable');
  await page.goto(`${ALPHA}/login.html`);

  // The main world must not expose the extension API.
  expect(await page.evaluate(() => (typeof chrome === 'undefined' ? 'undefined' : typeof chrome.storage))).toBe(
    'undefined',
  );
  await expect.poll(() => isolatedContexts.size).toBeGreaterThan(0);

  // Content scripts share the extension isolated world, but storage is
  // explicitly restricted to trusted extension contexts.
  for (const contextId of isolatedContexts) {
    const result = await cdp.send('Runtime.evaluate', {
      contextId,
      expression: `typeof chrome.storage === 'undefined' ? [{access: 'denied'}, {access: 'denied'}] : Promise.all([
        chrome.storage.local.get('passmesh.test.local-sentinel').then((value) => ({access: 'allowed', value: value['passmesh.test.local-sentinel']}), () => ({access: 'denied'})),
        chrome.storage.session.get('passmesh.test.session-sentinel').then((value) => ({access: 'allowed', value: value['passmesh.test.session-sentinel']}), () => ({access: 'denied'})),
      ])`,
      returnByValue: true,
      awaitPromise: true,
    });
    expect(result.result.value).toEqual([{ access: 'denied' }, { access: 'denied' }]);
  }
  await popup.evaluate(async () => {
    await chrome.storage.local.remove('passmesh.test.local-sentinel');
    await chrome.storage.session.remove('passmesh.test.session-sentinel');
  });
  await popup.close();
});

test('a target replaced after the request receives nothing', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  await clickIndicator(page.locator('#username'));
  await waitForRequest(worker);
  await page.getByRole('button', { name: 'Replace form' }).click();
  await expect(page.locator('form[data-replaced]')).toHaveCount(1);
  const popup = await openPopup(context, extensionId);
  expect(await choose(popup, 'spike/alpha-primary')).toBe('Not filled (target-disconnected).');
  await expect(page.locator('#username')).toHaveValue('');
  await expect(page.locator('#password')).toHaveValue('');
});

test('navigation before selection: the new document receives nothing', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  await clickIndicator(page.locator('#username'));
  await waitForRequest(worker);
  // Same URL, new document.
  await page.reload();
  await decorated(page.locator('#username'));
  const popup = await openPopup(context, extensionId);
  expect(await choose(popup, 'spike/alpha-primary')).toBe('Not filled (target-unavailable).');
  await expect(page.locator('#username')).toHaveValue('');
  await expect(page.locator('#password')).toHaveValue('');
});

test('signup form: new-password fields are not offered', async ({ context, worker }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/signup.html`);
  await expect(page.locator('#new-password')).toHaveAttribute('data-ddg-inputtype', 'credentials.password.new');
  await page.waitForTimeout(800);
  for (const id of ['#email', '#new-password', '#confirm']) {
    await expect(page.locator(id)).not.toHaveAttribute('data-ddg-autofill', 'true');
  }
  await clickIndicator(page.locator('#new-password'));
  await page.waitForTimeout(300);
  expect((await stats(worker)).messages['passmesh:request-fill']).toBeUndefined();
});

test('production build sends nothing when the user types and submits', async ({ context, worker }) => {
  for (const path of ['/signup.html', '/login.html']) {
    const page = await context.newPage();
    await page.goto(`${ALPHA}${path}`);
    const inputs = page.locator('form input');
    for (let i = 0; i < (await inputs.count()); i++) await inputs.nth(i).fill(`typed-${i}`);
    await page.locator('form button[type=submit]').click();
    await page.waitForTimeout(500);
  }
  const { messages } = await stats(worker);
  expect(Object.keys(messages)).toEqual([]);
});

test('worker restart drops pending requests and keeps working', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  await clickIndicator(page.locator('#username'));
  await waitForRequest(worker);

  // A CDP session on an extension page sees the extension's service worker.
  // The host page has no script, so it does not wake the worker again.
  const host = await context.newPage();
  await host.goto(`chrome-extension://${extensionId}/THIRD_PARTY_NOTICES.md`);
  const cdp = await context.newCDPSession(host);
  const versions = new Map();
  const statuses = [];
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions: updates }) => {
    for (const v of updates) {
      if (!v.scriptURL.endsWith('/background.js')) continue;
      versions.set(v.versionId, v);
      statuses.push(v.runningStatus);
    }
  });
  await cdp.send('ServiceWorker.enable');
  await expect.poll(() => [...versions.values()].some((v) => v.runningStatus === 'running')).toBe(true);
  statuses.length = 0;
  for (const versionId of versions.keys()) await cdp.send('ServiceWorker.stopWorker', { versionId });
  await expect.poll(() => statuses.includes('stopped')).toBe(true);
  await host.close();

  // The popup wakes a new worker; the old request is gone (fail closed).
  const popup = await openPopup(context, extensionId);
  await expectNoFill(popup);
  expect(await pendingView(popup)).toBeNull();

  // A new document works normally with the new worker.
  const fresh = await context.newPage();
  await fresh.goto(`${BETA}/login.html`);
  await decorated(fresh.locator('#username'));
});
