// Playwright fixtures: a fresh, disposable Chromium profile per test with the
// unpacked extension loaded, and the HTTPS fixture server.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, chromium, expect } from '@playwright/test';
import { PORTS, startServer } from './server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [PORT, ALT_PORT] = PORTS;
export const ALPHA = `https://alpha.localhost:${PORT}`;
export const BETA = `https://beta.localhost:${PORT}`;
export const EVIL = `https://evil.localhost:${PORT}`;
export const ALPHA_OTHER_PORT = `https://alpha.localhost:${ALT_PORT}`;
export const ALPHA_SUBDOMAIN = `https://sub.alpha.localhost:${PORT}`;
export const ALPHA_SUFFIX = `https://evil-alpha.localhost:${PORT}`;
export const ALPHA_PREFIX_HOST = `https://alpha.localhost.evil.localhost:${PORT}`;

export const test = base.extend({
  variant: ['test', { option: true }],
  server: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright reads fixture dependencies from this destructuring.
    async ({}, use) => {
      const server = await startServer();
      await use(server);
      await server.close();
    },
    { scope: 'worker' },
  ],
  context: async ({ server, variant }, use) => {
    const extension = join(root, 'dist', variant);
    const profile = await mkdtemp(join(tmpdir(), 'passmesh-spike-profile-'));
    const context = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.PASSMESH_CHROMIUM ?? '/usr/bin/chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        `--ignore-certificate-errors-spki-list=${server.spki}`,
      ],
    });
    context.errors = [];
    context.on('weberror', (error) => context.errors.push(String(error.error())));
    context.on('console', (message) => {
      if (message.type() === 'error') context.errors.push(message.text());
    });
    await use(context);
    await context.close();
    await rm(profile, { recursive: true, force: true });
  },
  worker: async ({ context }, use) => {
    let [worker] = context.serviceWorkers();
    worker ??= await context.waitForEvent('serviceworker');
    worker.on('console', (message) => {
      if (message.type() === 'error') context.errors.push(`worker: ${message.text()}`);
    });
    await worker.evaluate(
      async ({ port, apiBase }) => {
        const fixture = globalThis.__passmeshFixture;
        if (fixture) await fixture.configure({ port, apiBase });
      },
      { port: PORT, apiBase: `https://api.localhost:${PORT}` },
    );
    await use(worker);
  },
  extensionId: async ({ worker }, use) => {
    await use(new URL(worker.url()).host);
  },
});
export { expect };

/** Waits until upstream has decorated the field, i.e. classified it and found data available. */
export async function decorated(locator) {
  await expect(locator).toHaveAttribute('data-ddg-autofill', 'true');
}

/** A trusted click on the right-hand icon area of a field, where upstream draws its icon. */
export async function clickIndicator(locator) {
  const box = await locator.boundingBox();
  const paddingRight = await locator.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingRight) || 0);
  await locator.click({ position: { x: box.width - paddingRight - 12, y: box.height / 2 } });
}

/** Opens the trusted popup as an extension page. */
export async function openPopup(context, extensionId) {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  return popup;
}

/** Opens the options page (setup and settings) in a tab. */
export async function openOptions(context, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  return page;
}

/** Asserts that the popup rendered something other than a fill request. */
export async function expectNoFill(popup) {
  await expect(popup.locator('#app > *')).toHaveCount(1);
  await expect(popup.getByText('FILL LOGIN', { exact: true })).toHaveCount(0);
}

export async function pendingView(popup) {
  return popup.evaluate(() => chrome.runtime.sendMessage({ type: 'passmesh:get-pending' }));
}

/** Selects an entry in the trusted popup and returns the fill result text. */
export async function choose(popup, label) {
  await popup.getByRole('button', { name: label }).click();
  const result = popup.locator('.fill .result');
  await expect(result).not.toBeEmpty();
  return result.textContent();
}

/** Broker counters, exposed only by test builds. They hold message types and counts, never values. */
export async function stats(worker) {
  return worker.evaluate(() => globalThis.__passmeshStats);
}

/**
 * Stops the extension's service worker, as Chrome does when it is idle. A CDP
 * session on an extension page sees the worker; the host page has no script,
 * so it does not wake the worker again.
 */
export async function stopWorker(context, extensionId) {
  const host = await context.newPage();
  await host.goto(`chrome-extension://${extensionId}/THIRD_PARTY_NOTICES.md`);
  const cdp = await context.newCDPSession(host);
  const versions = new Map();
  const statuses = [];
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions: updates }) => {
    for (const version of updates) {
      if (!version.scriptURL.endsWith('/background.js')) continue;
      versions.set(version.versionId, version);
      statuses.push(version.runningStatus);
    }
  });
  await cdp.send('ServiceWorker.enable');
  await expect.poll(() => [...versions.values()].some((version) => version.runningStatus === 'running')).toBe(true);
  statuses.length = 0;
  for (const versionId of versions.keys()) await cdp.send('ServiceWorker.stopWorker', { versionId });
  await expect.poll(() => statuses.includes('stopped')).toBe(true);
  await host.close();
}

export async function waitForRequest(worker, count = 1) {
  await expect.poll(async () => (await stats(worker)).messages['passmesh:request-fill'] ?? 0).toBe(count);
}
