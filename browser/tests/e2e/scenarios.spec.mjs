// Compatibility scenarios: dynamic, framed, shadow DOM, multi-step and TOTP logins.
import { createHmac } from 'node:crypto';
import {
  ALPHA,
  BETA,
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

async function fillVia(context, worker, extensionId, field, label, count = 1) {
  await decorated(field);
  await clickIndicator(field);
  await waitForRequest(worker, count);
  const popup = await openPopup(context, extensionId);
  const view = await pendingView(popup);
  const result = await choose(popup, label);
  await popup.close();
  return { view, result };
}

test('dynamically inserted modal login', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/dynamic.html`);
  await page.getByRole('button', { name: 'Open sign-in' }).click();
  const { result } = await fillVia(context, worker, extensionId, page.locator('#password'), 'spike/alpha-primary');
  expect(result).toBe('Filled: username, password.');
  await expect(page.locator('#username')).toHaveValue('alice@alpha.test');
  await expect(page.locator('#password')).toHaveValue('synthetic-alpha-1');
});

test('controlled inputs see the filled values', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/controlled.html`);
  await fillVia(context, worker, extensionId, page.locator('#username'), 'spike/alpha-primary');
  // The page's own state, updated only through its input handler.
  await expect(page.locator('#state-username')).toHaveText('alice@alpha.test');
  await expect(page.locator('#state-password')).toHaveText('synthetic-alpha-1');
});

test('same-origin iframe', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/iframe-same.html`);
  const frame = page.frameLocator('#frame');
  const { view, result } = await fillVia(
    context,
    worker,
    extensionId,
    frame.locator('#username'),
    'spike/alpha-primary',
  );
  expect(view.inFrame).toBe(true);
  expect(view.origin).toBe(ALPHA);
  expect(result).toBe('Filled: username, password.');
  await expect(frame.locator('#password')).toHaveValue('synthetic-alpha-1');
});

test('open Shadow DOM', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/shadow.html`);
  const username = page.locator('login-box #username');
  // Upstream scans shadow roots lazily: the first trusted click on a shadowed
  // field makes the scanner discover and decorate it.
  await username.click();
  const { result } = await fillVia(context, worker, extensionId, username, 'spike/alpha-primary');
  expect(result).toBe('Filled: username, password.');
  await expect(page.locator('login-box #password')).toHaveValue('synthetic-alpha-1');
});

test('two-step login needs a new selection on each step', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/two-step/username.html`);
  const first = await fillVia(context, worker, extensionId, page.locator('#username'), 'spike/alpha-primary');
  expect(first.view.fields).toEqual(['username']);
  expect(first.result).toBe('Filled: username.');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.waitForURL('**/two-step/password.html');
  // Nothing carried over: the new document is empty until the user selects again.
  await expect(page.locator('#password')).toHaveValue('');
  expect((await stats(worker)).resolved).toBe(1);
  const second = await fillVia(context, worker, extensionId, page.locator('#password'), 'spike/alpha-primary', 2);
  expect(second.view.fields).toEqual(['password']);
  expect(second.result).toBe('Filled: password.');
  await expect(page.locator('#password')).toHaveValue('synthetic-alpha-1');
});

function totp(secret, timeMs) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(timeMs / 30000)));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

test('standalone code form without login context is not offered (upstream classifies it as signup)', async ({
  context,
  worker,
}) => {
  const page = await context.newPage();
  await page.goto(`${BETA}/otp.html`);
  await expect(page.locator('#otp')).toHaveAttribute('data-ddg-inputtype', 'credentials.totp');
  await page.waitForTimeout(1000);
  await expect(page.locator('#otp')).not.toHaveAttribute('data-ddg-autofill', 'true');
  await clickIndicator(page.locator('#otp'));
  await page.waitForTimeout(300);
  expect((await stats(worker)).messages['passmesh:request-fill']).toBeUndefined();
});

test('TOTP field in a sign-in step gets the current code, never the seed', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${BETA}/otp-login.html`);
  const { view, result } = await fillVia(context, worker, extensionId, page.locator('#otp'), 'spike/beta-main');
  expect(view.fields).toEqual(['totp']);
  expect(result).toBe('Filled: totp.');
  const now = Date.now();
  const secret = Buffer.from('12345678901234567890');
  const value = await page.locator('#otp').inputValue();
  expect([totp(secret, now), totp(secret, now - 30000)]).toContain(value);
  expect(await page.evaluate(() => window.fixture.submits)).toBe(0);
});
