import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

async function load(path) {
  const result = await build({
    entryPoints: [new URL(path, import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}

test('local reset requires confirmation and quiesces before removing enrollment and reader state', async () => {
  const savedChrome = globalThis.chrome;
  const calls = [];
  globalThis.chrome = {
    storage: {
      local: {
        setAccessLevel: async (value) => calls.push(['local-access', value]),
        remove: async (keys) => calls.push(['remove', keys]),
      },
      session: {
        setAccessLevel: async (value) => calls.push(['session-access', value]),
        clear: async () => calls.push(['session-clear']),
      },
    },
  };
  try {
    const { resetLocalEnrollment } = await load('../src/background/reset.ts');
    let quiesced = false;
    const guard = {
      quiesce: async () => {
        calls.push(['quiesce']);
        quiesced = true;
      },
    };
    assert.deepEqual(await resetLocalEnrollment(false, guard), { ok: false, reason: 'confirmation-required' });
    assert.equal(quiesced, false);
    assert.deepEqual(calls, []);

    const result = await resetLocalEnrollment(true, guard);
    assert.equal(result.ok, true);
    assert.equal(quiesced, true);
    assert.match(result.guidance, /Revoke its device in the master vault/);
    assert.ok(calls.findIndex(([name]) => name === 'quiesce') < calls.findIndex(([name]) => name === 'remove'));
    assert.deepEqual(calls.find(([name]) => name === 'remove')[1], [
      'passmesh.enrollment.v1',
      'passmesh.rollback.v1',
      'passmesh.catalog-cache.v1',
      'passmesh.secret.timeout.v1',
      'passmesh.origin-mappings.v1',
      'passmesh.entry-icons.v1',
    ]);
    assert.ok(calls.some(([name]) => name === 'session-clear'));
  } finally {
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

test('reset failure reports no success and leaves operations quiesced', async () => {
  const savedChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      local: {
        setAccessLevel: async () => {},
        remove: async () => {
          throw new Error('synthetic storage failure');
        },
      },
      session: { setAccessLevel: async () => {}, clear: async () => {} },
    },
  };
  try {
    const { resetLocalEnrollment } = await load('../src/background/reset.ts');
    let quiesced = false;
    const result = await resetLocalEnrollment(true, {
      quiesce: async () => {
        quiesced = true;
      },
    });
    assert.deepEqual(result, { ok: false, reason: 'reset-failed' });
    assert.equal(quiesced, true);
  } finally {
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});
