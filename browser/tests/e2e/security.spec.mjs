// Origin, decoy, stale-target, navigation and worker-lifetime checks
// (plan B05, B06, B07, B11, S14-like worker restart).
import {
  ALPHA,
  ALPHA_OTHER_PORT,
  ALPHA_PREFIX_HOST,
  ALPHA_SUBDOMAIN,
  ALPHA_SUFFIX,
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
  stopWorker,
  test,
  waitForRequest,
} from '../support/fixtures.mjs';

const DECEPTIVE_ORIGINS = [
  ['unmapped host', EVIL],
  ['same host, different port', ALPHA_OTHER_PORT],
  ['deceptive subdomain', ALPHA_SUBDOMAIN],
  ['deceptive suffix', ALPHA_SUFFIX],
  ['deceptive host prefix', ALPHA_PREFIX_HOST],
];

for (const [name, origin] of DECEPTIVE_ORIGINS) {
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

for (const [name, origin] of DECEPTIVE_ORIGINS.slice(2)) {
  test(`a fill attempt on a ${name} releases nothing`, async ({ context, worker, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`${origin}/login.html`);
    await decorated(page.locator('#username'));
    await clickIndicator(page.locator('#username'));
    await waitForRequest(worker);
    const popup = await openPopup(context, extensionId);
    const view = await pendingView(popup);
    expect(view.origin).toBe(origin);
    expect(view.candidates).toEqual([]);
    // Even a direct authorization naming an entry for the authorized origin is refused.
    const result = await popup.evaluate(
      (requestId) => chrome.runtime.sendMessage({ type: 'passmesh:authorize', requestId, entryId: 'alpha-primary' }),
      view.requestId,
    );
    expect(result).toEqual({ ok: false, reason: 'entry-not-allowed' });
    expect((await stats(worker)).resolved).toBe(0);
    await expect(page.locator('#username')).toHaveValue('');
    await expect(page.locator('#password')).toHaveValue('');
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
  expect(await choose(popup, 'spike/alpha-primary')).toBe(
    'Not filled: The field is no longer on the page. Click the passmesh icon in the field again.',
  );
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
  expect(await choose(popup, 'spike/alpha-primary')).toBe(
    'Not filled: The page changed before the fill. Click the passmesh icon in the field again.',
  );
  await expect(page.locator('#username')).toHaveValue('');
  await expect(page.locator('#password')).toHaveValue('');
});

test('frame replacement after the request: the replacement frame receives nothing', async ({
  context,
  worker,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/iframe-same.html`);
  const frame = page.frameLocator('#frame');
  await decorated(frame.locator('#username'));
  await clickIndicator(frame.locator('#username'));
  await waitForRequest(worker);
  await page.locator('#frame').evaluate((old) => {
    const next = document.createElement('iframe');
    next.id = old.id;
    next.title = old.getAttribute('title') ?? '';
    next.src = old.getAttribute('src') ?? '/login.html';
    next.width = old.getAttribute('width') ?? '520';
    next.height = old.getAttribute('height') ?? '360';
    old.replaceWith(next);
  });
  const replacement = page.frameLocator('#frame');
  await decorated(replacement.locator('#username'));
  const popup = await openPopup(context, extensionId);
  expect(await choose(popup, 'spike/alpha-primary')).toBe(
    'Not filled: The page changed before the fill. Click the passmesh icon in the field again.',
  );
  await expect(replacement.locator('#username')).toHaveValue('');
  await expect(replacement.locator('#password')).toHaveValue('');
});

test('frame removal after the request: the page receives nothing', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/iframe-same.html`);
  const frame = page.frameLocator('#frame');
  await decorated(frame.locator('#username'));
  await clickIndicator(frame.locator('#username'));
  await waitForRequest(worker);
  await page.locator('#frame').evaluate((element) => element.remove());
  const popup = await openPopup(context, extensionId);
  expect(await choose(popup, 'spike/alpha-primary')).toBe(
    'Not filled: The page changed before the fill. Click the passmesh icon in the field again.',
  );
  await expect(page.locator('#frame')).toHaveCount(0);
  await expect(page.locator('input')).toHaveCount(0);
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

  await stopWorker(context, extensionId);

  // The popup wakes a new worker; the old request is gone (fail closed).
  const popup = await openPopup(context, extensionId);
  await expectNoFill(popup);
  expect(await pendingView(popup)).toBeNull();

  // A new document works normally with the new worker.
  const fresh = await context.newPage();
  await fresh.goto(`${BETA}/login.html`);
  await decorated(fresh.locator('#username'));
});
