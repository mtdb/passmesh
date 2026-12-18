// Conventional login: detection, trusted selection, exact fill, no auto-submit,
// and no secret released before the user selects an entry (plan B01, B08, B10).
import {
  ALPHA,
  choose,
  clickIndicator,
  decorated,
  expect,
  openPopup,
  pendingView,
  stats,
  test,
  waitForRequest,
} from '../support/fixtures.mjs';

test('fills only the selected entry, after selection, without submitting', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  await decorated(page.locator('#password'));

  // Focus and typing-free interaction do not request anything.
  await page.locator('#password').focus();
  await page.locator('#username').click({ position: { x: 20, y: 10 } });
  expect((await stats(worker)).messages['passmesh:request-fill']).toBeUndefined();

  await clickIndicator(page.locator('#username'));
  await waitForRequest(worker);
  expect((await stats(worker)).resolved).toBe(0);
  await expect(page.locator('#username')).toHaveValue('');

  const popup = await openPopup(context, extensionId);
  const view = await pendingView(popup);
  expect(view.origin).toBe(ALPHA);
  expect(view.inFrame).toBe(false);
  expect(view.fields.sort()).toEqual(['password', 'username']);
  expect(view.candidates.map((c) => c.label)).toEqual(['spike/alpha-primary', 'spike/alpha-second']);
  // The popup never receives secret values; only labels.
  expect(JSON.stringify(view)).not.toContain('synthetic-');
  expect(JSON.stringify(view)).not.toContain('@alpha.test');

  expect(await choose(popup, 'spike/alpha-second')).toBe('Filled: username, password.');
  await expect(page.locator('#username')).toHaveValue('bob@alpha.test');
  await expect(page.locator('#password')).toHaveValue('synthetic-alpha-2');
  expect((await stats(worker)).resolved).toBe(1);

  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.fixture.submits)).toBe(0);
  expect(context.errors).toEqual([]);
});

test('a request is one-use: replaying the authorization releases nothing', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  await clickIndicator(page.locator('#username'));
  await waitForRequest(worker);
  const popup = await openPopup(context, extensionId);
  const { requestId } = await pendingView(popup);
  await choose(popup, 'spike/alpha-primary');

  const replay = await popup.evaluate(
    (id) => chrome.runtime.sendMessage({ type: 'passmesh:authorize', requestId: id, entryId: 'alpha-primary' }),
    requestId,
  );
  expect(replay).toEqual({ ok: false, reason: 'request-expired' });
  const forged = await popup.evaluate(() =>
    chrome.runtime.sendMessage({ type: 'passmesh:authorize', requestId: crypto.randomUUID(), entryId: 'beta-main' }),
  );
  expect(forged).toEqual({ ok: false, reason: 'request-expired' });
  expect((await stats(worker)).resolved).toBe(1);
});

test('an entry of another origin cannot be authorized for this request', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  await clickIndicator(page.locator('#username'));
  await waitForRequest(worker);
  const popup = await openPopup(context, extensionId);
  const { requestId } = await pendingView(popup);
  const result = await popup.evaluate(
    (id) => chrome.runtime.sendMessage({ type: 'passmesh:authorize', requestId: id, entryId: 'beta-main' }),
    requestId,
  );
  expect(result).toEqual({ ok: false, reason: 'entry-not-allowed' });
  await expect(page.locator('#password')).toHaveValue('');
});

test('web pages cannot reach the extension', async ({ context, worker }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  // No externally_connectable: the page's world has no runtime messaging.
  expect(await page.evaluate(() => typeof globalThis.chrome?.runtime?.sendMessage)).toBe('undefined');
  // A synthetic (untrusted) click on the icon area does not request a fill.
  await page.locator('#username').evaluate((input) => {
    const box = input.getBoundingClientRect();
    const init = { bubbles: true, clientX: box.right - 12, clientY: box.top + box.height / 2, button: 0 };
    input.dispatchEvent(new PointerEvent('pointerdown', init));
    input.dispatchEvent(new MouseEvent('click', init));
  });
  await page.waitForTimeout(300);
  expect((await stats(worker)).messages['passmesh:request-fill']).toBeUndefined();
});

test('the popup shows nothing without a request', async ({ context, extensionId }) => {
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#app')).toContainText('No fill request');
});

test('a trusted extension page cannot forge a document-bound fill request', async ({
  context,
  worker,
  extensionId,
}) => {
  const popup = await openPopup(context, extensionId);
  const response = await popup.evaluate(() =>
    chrome.runtime.sendMessage({
      type: 'passmesh:request-fill',
      targetId: crypto.randomUUID(),
      fields: ['username', 'password'],
    }),
  );
  expect(response).toBeNull();
  expect(await pendingView(popup)).toBeNull();
  expect((await stats(worker)).resolved).toBe(0);
});
