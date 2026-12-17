import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  // One worker: the fixture server binds fixed ports 8443 and 8444.
  workers: 1,
  fullyParallel: false,
  timeout: 30_000,
  reporter: [['list']],
  // Traces and screenshots could capture synthetic secrets; keep them off.
  use: { trace: 'off', screenshot: 'off', video: 'off' },
});
