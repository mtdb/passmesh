// Runs Playwright E2E shards in parallel, each with its own fixture port pair.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function positiveInteger(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`${name} must be a positive integer`);
  return Number(raw);
}

const shards = positiveInteger('PASSMESH_E2E_SHARDS', 4);
const basePort = positiveInteger('PASSMESH_E2E_PORT', 8443);
if (basePort + shards * 2 - 1 > 65535) throw new Error('E2E shard ports exceed 65535');

const playwright = join(root, 'node_modules', '.bin', 'playwright');
const runs = Array.from({ length: shards }, (_, index) => {
  const port = basePort + index * 2;
  const args = ['test', `--output=test-results/shard-${index + 1}`];
  if (shards > 1) args.push(`--shard=${index + 1}/${shards}`);
  return new Promise((resolve, reject) => {
    const child = spawn(playwright, args, {
      cwd: root,
      stdio: 'inherit',
      env: {
        ...process.env,
        PASSMESH_E2E_PORT: String(port),
        PASSMESH_E2E_ALT_PORT: String(port + 1),
      },
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      resolve({ index: index + 1, code, signal });
    });
  });
});

const results = await Promise.all(runs);
const failed = results.filter((result) => result.code !== 0 || result.signal !== null);
if (failed.length > 0) {
  for (const result of failed) {
    console.error(`shard ${result.index}/${shards} failed: ${result.signal ?? `exit ${result.code}`}`);
  }
  process.exit(1);
}
