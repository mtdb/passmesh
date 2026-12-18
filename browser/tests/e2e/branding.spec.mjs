// The in-field icon is the passmesh mark, in the variant that stays visible
// on the field: graphite strokes on light fields, warm white on dark ones.
import { ALPHA, decorated, expect, test } from '../support/fixtures.mjs';

const LIGHT_MARK = '#18181B';
const DARK_MARK = '#F5F5F4';

/** The main stroke color of the mark upstream drew into the field. */
async function markStroke(locator) {
  const image = await locator.evaluate((input) => input.style.getPropertyValue('background-image'));
  const base64 = /^url\("data:image\/svg\+xml;base64,([^"]+)"\)$/.exec(image)?.[1];
  expect(base64).toBeDefined();
  return /stroke="(#[0-9A-F]{6})"/.exec(Buffer.from(base64, 'base64').toString('utf8'))?.[1];
}

test('light fields show the light mark', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login.html`);
  for (const id of ['#username', '#password']) {
    await decorated(page.locator(id));
    expect(await markStroke(page.locator(id))).toBe(LIGHT_MARK);
  }
  expect(context.errors).toEqual([]);
});

test('dark fields show the dark mark, also over a dark page with transparent fields', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(`${ALPHA}/login-dark.html`);
  for (const id of ['#username', '#password', '#username-2', '#password-2']) {
    await decorated(page.locator(id));
    expect(await markStroke(page.locator(id))).toBe(DARK_MARK);
  }
  expect(context.errors).toEqual([]);
});
