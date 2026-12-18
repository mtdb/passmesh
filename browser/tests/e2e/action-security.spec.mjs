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

// Injected markup can change where a form submits without changing what a
// naive form.action read returns. Each case sends the login to BETA.
const redirections = {
  'a named control clobbers form.action': (form, target) => {
    form.setAttribute('action', target);
    const clobber = document.createElement('input');
    clobber.type = 'hidden';
    clobber.name = 'action';
    form.append(clobber);
  },
  'a submit button overrides it with formaction': (form, target) => {
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.setAttribute('formaction', target);
    form.append(submit);
  },
  'a base element changes where a relative action resolves': (_form, target) => {
    const base = document.createElement('base');
    base.href = new URL('/', target).href;
    document.head.prepend(base);
    // A named image would otherwise clobber document.baseURI.
    const clobber = document.createElement('img');
    clobber.name = 'baseURI';
    document.body.append(clobber);
  },
};

for (const [label, redirect] of Object.entries(redirections)) {
  test(`does not request or fill credentials when ${label}`, async ({ context, worker }) => {
    const page = await context.newPage();
    await page.goto(`${ALPHA}/login.html`);
    await page.locator('form').evaluate(redirect, `${BETA}/collect`);
    await decorated(page.locator('#username'));
    await clickIndicator(page.locator('#username'));
    await page.waitForTimeout(300);
    expect((await stats(worker)).messages['passmesh:request-fill']).toBeUndefined();
    await expect(page.locator('#username')).toHaveValue('');
  });
}

test('a same-origin formaction still allows the request', async ({ context, worker }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  await page.locator('form').evaluate(redirections['a submit button overrides it with formaction'], '/signed-in');
  await decorated(page.locator('#username'));
  await clickIndicator(page.locator('#username'));
  await waitForRequest(worker);
});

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
  expect(await choose(popup, 'spike/alpha-primary')).toBe(
    'Not filled: This form would send the login over HTTP or to another site.',
  );
  await expect(page.locator('#username')).toHaveValue('');
  await expect(page.locator('#password')).toHaveValue('');
});
