// TEST-ONLY harness build (dist/harness): observes upstream behavior that the
// production build disables or replaces. Results are recorded in
// docs/autofill-spike.md. These tests assert what upstream does today, so a
// failure here means upstream behavior changed and the record needs updating.
import {
  ALPHA,
  choose,
  clickIndicator,
  decorated,
  expect,
  openPopup,
  pendingView,
  test,
  waitForRequest,
} from '../support/fixtures.mjs';

test.use({ variant: 'harness' });

async function captures(worker) {
  return worker.evaluate(() => globalThis.__passmeshHarness.captures);
}

test('task 7: upstream capture events on manual submission', async ({ context, worker }) => {
  const page = await context.newPage();
  // Login form typed by hand.
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  await page.locator('#username').fill('typed-user@alpha.test');
  await page.locator('#password').fill('typed-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Signup form.
  await page.goto(`${ALPHA}/signup.html`);
  await expect(page.locator('#email')).toHaveAttribute('data-ddg-inputtype', /./);
  await page.locator('#email').fill('typed-new@alpha.test');
  await page.locator('#new-password').fill('typed-new-password');
  await page.locator('#confirm').fill('typed-new-password');
  await page.getByRole('button', { name: 'Create account' }).click();
  // Username-only first step.
  await page.goto(`${ALPHA}/two-step/username.html`);
  await decorated(page.locator('#username'));
  await page.locator('#username').fill('typed-step@alpha.test');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.waitForURL('**/two-step/password.html');

  await expect.poll(async () => (await captures(worker)).length).toBe(3);
  const observed = (await captures(worker)).map(({ trigger, shape }) => ({ trigger, shape }));
  console.log('capture events:', JSON.stringify(observed));
  expect(observed).toEqual([
    { trigger: 'formSubmission', shape: { credentials: ['password', 'username'] } },
    { trigger: 'formSubmission', shape: { credentials: ['password', 'username'] } },
    { trigger: 'partialSave', shape: { credentials: ['username'] } },
  ]);
});

const DECOYS = ['display', 'visibility', 'offscreen', 'tiny', 'transparent', 'transparent-parent', 'clipped', 'behind'];

test('upstream autofillData as-is: which decoys it fills', async ({ context, worker, extensionId }) => {
  const filled = {};
  let count = 0;
  for (const kind of DECOYS) {
    const page = await context.newPage();
    await page.goto(`${ALPHA}/decoy.html?kind=${kind}`);
    await decorated(page.locator('#password'));
    await clickIndicator(page.locator('#password'));
    await waitForRequest(worker, ++count);
    const popup = await openPopup(context, extensionId);
    await choose(popup, 'spike/alpha-primary');
    await expect(page.locator('#password')).toHaveValue('synthetic-alpha-1');
    filled[kind] = (await page.locator('#decoy').inputValue()) !== '';
    await popup.close();
    await page.close();
  }
  console.log('upstream fills decoy:', JSON.stringify(filled));
  expect(filled).toEqual({
    display: false,
    visibility: false,
    offscreen: true,
    tiny: true,
    transparent: false,
    'transparent-parent': true,
    clipped: true,
    behind: true,
  });
});

test('task 8: synthetic same-origin card fill through upstream', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/checkout.html`);
  await decorated(page.locator('#cc-number'));
  await clickIndicator(page.locator('#cc-number'));
  await waitForRequest(worker);
  const popup = await openPopup(context, extensionId);
  const view = await pendingView(popup);
  console.log('card request fields:', JSON.stringify(view.fields), 'candidates:', JSON.stringify(view.candidates));
  await choose(popup, 'spike/alpha-card');
  const values = {};
  for (const id of ['cc-name', 'cc-number', 'cc-exp-month', 'cc-exp-year', 'cc-csc']) {
    values[id] = await page.locator(`#${id}`).inputValue();
  }
  console.log(
    'card fields filled:',
    JSON.stringify(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v !== '']))),
  );
  expect(values).toEqual({
    'cc-name': 'Synthetic Holder',
    'cc-number': '4111111111111111',
    'cc-exp-month': '07',
    'cc-exp-year': '31',
    'cc-csc': '123',
  });
  expect(await page.evaluate(() => window.fixture.submits)).toBe(0);
});
