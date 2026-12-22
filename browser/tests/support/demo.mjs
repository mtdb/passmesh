// Manual demo with synthetic data: starts the fixture server and opens a
// headed Chromium with dist/extension in a throwaway profile. Close the
// browser window to stop. Run "pnpm run build" first.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { PORTS, startServer } from './server.mjs';

const extension = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'extension');
const [port] = PORTS;
const server = await startServer();
const profile = await mkdtemp(join(tmpdir(), 'passmesh-spike-demo-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.PASSMESH_CHROMIUM ?? '/usr/bin/chromium',
  headless: false,
  viewport: null,
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    `--ignore-certificate-errors-spki-list=${server.spki}`,
  ],
});
const page = context.pages()[0] ?? (await context.newPage());
await page.goto(`https://alpha.localhost:${port}/`);
console.log(
  `Demo running. Fixtures: https://alpha.localhost:${port}/ and https://beta.localhost:${port}/otp-login.html`,
);
console.log('Click the passmesh icon inside a login field, then pick an entry in the passmesh popup.');
await new Promise((resolve) => context.on('close', resolve));
await server.close();
await rm(profile, { recursive: true, force: true });
