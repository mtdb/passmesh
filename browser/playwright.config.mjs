import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  // One worker per process: each shard process gets its own fixture port pair
  // from scripts/test-e2e.mjs.
  workers: 1,
  fullyParallel: false,
  timeout: 30_000,
  reporter: [['list']],
  // Traces and screenshots could capture synthetic secrets; keep them off.
  use: { trace: 'off', screenshot: 'off', video: 'off' },
});
