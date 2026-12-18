// Declared form actions are part of the credential destination, even when the
// page itself has an authorized HTTPS origin.
import {
  ALPHA,
  BETA,
  choose,
  clickIndicator,
  decorated,
  expect,
  openPopup,
  stats,
  test,
  waitForRequest,
} from '../support/fixtures.mjs';

for (const [label, action] of [
  ['HTTP', 'http://alpha.test/login'],
  ['a different HTTPS origin', `${BETA}/login`],
]) {
  test(`does not request or fill credentials when the declared action is ${label}`, async ({ context, worker }) => {
    const page = await context.newPage();
    await page.goto(`${ALPHA}/login.html`);
    await page.locator('form').evaluate((form, value) => {
      form.action = value;
    }, action);
    await decorated(page.locator('#username'));
    await clickIndicator(page.locator('#username'));
    await page.waitForTimeout(300);
    expect((await stats(worker)).messages['passmesh:request-fill']).toBeUndefined();
    await expect(page.locator('#username')).toHaveValue('');
    await expect(page.locator('#password')).toHaveValue('');
  });
}

test('revalidates form action after trusted selection is pending', async ({ context, worker, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await decorated(page.locator('#username'));
  await clickIndicator(page.locator('#username'));
  await waitForRequest(worker);
  await page.locator('form').evaluate((form, value) => {
    form.action = value;
  }, `${BETA}/login`);
  const popup = await openPopup(context, extensionId);
  expect(await choose(popup, 'spike/alpha-primary')).toBe('Not filled (unsafe-form-action).');
  await expect(page.locator('#username')).toHaveValue('');
  await expect(page.locator('#password')).toHaveValue('');
});
