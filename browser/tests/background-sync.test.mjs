import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

async function load(path) {
  const target = join(new URL('.', import.meta.url).pathname, '.sync-test-module.mjs');
  const result = await build({
    entryPoints: [new URL(path, import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    external: ['openpgp'],
  });
  await writeFile(target, result.outputFiles[0].contents);
  try {
    return await import(`file://${target}?v=${Date.now()}`);
  } finally {
    await rm(target, { force: true });
  }
}

const ENROLLMENT = {
  state: 'pending',
  repository: 'synthetic/vault',
  token: 'old-token',
  deviceId: '123e4567-e89b-42d3-a456-426614174000',
  deviceName: 'browser',
  group: 'work',
  catalogPublicKey: 'ck-public',
  catalogPrivateKey: 'ck-private',
  secretPublicKey: 'sk-public',
  secretPrivateKey: 'sk-private',
  requestJson: '{}',
  requestCode: 'code',
  masterFingerprint: 'a'.repeat(40),
};

test('rollback storage persists metadata only and rejects a missing record after sync', async () => {
  const values = new Map();
  globalThis.chrome = {
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async (key) => ({ [key]: values.get(key) }),
        set: async (record) => {
          for (const [key, value] of Object.entries(record)) values.set(key, value);
        },
      },
      session: { setAccessLevel: async () => {} },
    },
  };
  values.set('passmesh.enrollment.v1', { ...ENROLLMENT, syncInitialized: false });
  const { RollbackStore } = await load('../src/background/rollback-store.ts');
  const store = new RollbackStore(
    { owner: 'synthetic', name: 'vault' },
    '123e4567-e89b-42d3-a456-426614174000',
    'a'.repeat(40),
  );
  const state = {
    repository: { owner: 'synthetic', name: 'vault' },
    deviceId: '123e4567-e89b-42d3-a456-426614174000',
    masterFingerprint: 'a'.repeat(40),
    masterPublicKey: 'public',
    generation: 4,
    catalogHash: 'b'.repeat(64),
    commit: 'c'.repeat(40),
    catalog: {
      schema: 1,
      kind: 'catalog',
      device_id: '123e4567-e89b-42d3-a456-426614174000',
      generation: 4,
      issued_at: 'synthetic',
      entries: [{ id: 'secret-name', path: 'private/name', sha256: 'x', fields: [] }],
    },
  };
  await store.write(state, new Uint8Array([1, 2, 3]));
  const persisted = values.get('passmesh.rollback.v1');
  assert.equal(Object.hasOwn(persisted, 'catalog'), false);
  assert.equal(JSON.stringify(persisted).includes('secret-name'), false);
  const cached = values.get('passmesh.catalog-cache.v1');
  assert.equal(cached.ciphertext, 'AQID');
  assert.equal(JSON.stringify(cached).includes('secret-name'), false);
  const restored = await store.readCatalog();
  assert.deepEqual([...restored.encryptedCatalog], [1, 2, 3]);
  values.set('passmesh.catalog-cache.v1', { ...cached, generation: 3 });
  await assert.rejects(store.readCatalog(), /cached catalog invalid/);
  values.set('passmesh.catalog-cache.v1', cached);
  // Clearing only the cache keeps rollback state intact; a restart has no catalog to restore.
  values.delete('passmesh.catalog-cache.v1');
  assert.equal(await store.readCatalog(), null);
  assert.equal((await store.read()).generation, 4);
  values.set('passmesh.rollback.v1', persisted);
  values.set('passmesh.catalog-cache.v1', cached);
  values.delete('passmesh.rollback.v1');
  const restarted = new RollbackStore(state.repository, state.deviceId, state.masterFingerprint);
  await assert.rejects(restarted.read(), /rollback state missing/);
  await assert.rejects(restarted.readCatalog(), /rollback state missing/);
});

test('replacement GitHub token preserves enrollment keys, pin and rollback metadata', async () => {
  let stored = ENROLLMENT;
  globalThis.chrome = {
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async () => ({ 'passmesh.enrollment.v1': stored }),
        set: async (value) => {
          stored = value['passmesh.enrollment.v1'];
        },
      },
      session: { setAccessLevel: async () => {} },
    },
  };
  const { replaceRepositoryToken } = await load('../src/background/enrollment-store.ts');
  assert.equal(await replaceRepositoryToken('new-token'), true);
  assert.equal(stored.token, 'new-token');
  assert.equal(stored.secretPrivateKey, 'sk-private');
  assert.equal(stored.masterFingerprint, 'a'.repeat(40));
  assert.equal(await replaceRepositoryToken(''), false);
  assert.equal(stored.token, 'new-token');
});
