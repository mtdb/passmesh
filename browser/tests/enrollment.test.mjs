import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import * as openpgp from 'openpgp';
import { createSampleVault, removeSampleVault, SAMPLE_PASSPHRASE } from './support/vault.mjs';

test('browser key generation and enrollment request interoperate with Go format', async () => {
  const work = await mkdtemp(join(tmpdir(), 'passmesh-browser-enroll-'));
  const moduleDir = await mkdtemp(join(new URL('.', import.meta.url).pathname, '.enroll-test-'));
  try {
    const bundle = join(moduleDir, 'enrollment.mjs');
    await build({
      entryPoints: [new URL('../src/core/enrollment.ts', import.meta.url).pathname],
      bundle: true,
      format: 'esm',
      platform: 'node',
      external: ['openpgp'],
      outfile: bundle,
    });
    const { generateDeviceKeys } = await import(`${pathToFileURL(bundle).href}?v=${Date.now()}`);
    const device = await generateDeviceKeys('synthetic-passphrase');
    const [ck, sk] = await Promise.all([
      openpgp.readPrivateKey({ armoredKey: device.ckPrivateKey }),
      openpgp.readPrivateKey({ armoredKey: device.skPrivateKey }),
    ]);
    assert.equal(ck.isDecrypted(), true, 'CK remains available without the SK passphrase');
    assert.equal(sk.isDecrypted(), false, 'SK is passphrase protected');
    await assert.rejects(openpgp.decryptKey({ privateKey: sk, passphrase: 'wrong-passphrase' }));

    const { createEnrollmentRequest } = await import(`${pathToFileURL(bundle).href}?v=${Date.now()}&enrollment`);
    const request = await createEnrollmentRequest({
      deviceId: device.deviceId,
      name: 'browser-reader',
      group: 'work',
      ck: device.ckPublicKey,
      sk: device.skPublicKey,
    });
    const writerRequest = await createEnrollmentRequest({
      deviceId: device.deviceId,
      name: 'browser-writer',
      group: 'work',
      access: 'write',
      ck: device.ckPublicKey,
      sk: device.skPublicKey,
    });
    assert.equal(JSON.parse(writerRequest.json).access, 'write');
    const requestPath = join(work, 'request.json');
    await writeFile(requestPath, request.bytes);
    const cache = join(work, 'gocache');
    await mkdir(cache);
    const root = resolve(new URL('../..', import.meta.url).pathname);
    const result = spawnSync('go', ['test', './internal/format', '-run', 'TestBrowserGeneratedRequest'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GOCACHE: cache,
        PASSMESH_BROWSER_REQUEST_FILE: requestPath,
        PASSMESH_BROWSER_REQUEST_CODE: request.code,
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    await rm(work, { recursive: true, force: true });
    await rm(moduleDir, { recursive: true, force: true });
  }
});

test('browser-generated proposal decrypts and verifies in Go', async () => {
  const vault = await createSampleVault();
  const moduleDir = await mkdtemp(join(new URL('.', import.meta.url).pathname, '.proposal-test-'));
  const work = await mkdtemp(join(tmpdir(), 'passmesh-browser-proposal-'));
  try {
    const cryptoBundle = join(moduleDir, 'crypto.mjs');
    await build({
      entryPoints: [new URL('../src/core/crypto.ts', import.meta.url).pathname],
      bundle: true,
      format: 'esm',
      platform: 'node',
      external: ['openpgp'],
      outfile: cryptoBundle,
    });
    const core = await import(`${pathToFileURL(cryptoBundle).href}?proposal=${Date.now()}`);
    const writer = await core.generateDeviceKeys(SAMPLE_PASSPHRASE);
    const writerSk = await core.unlockPrivateKey(writer.skPrivateKey, SAMPLE_PASSPHRASE);
    const masterPublicKey = JSON.parse(new TextDecoder().decode(vault.vaultBytes)).master_public_key;
    const master = await core.parsePublicKey(masterPublicKey);
    const proposal = {
      schema: 1,
      kind: 'proposal',
      id: randomUUID(),
      device_id: writer.deviceId,
      seq: 1,
      op: 'create',
      entry: { id: randomUUID(), path: 'interop/browser', fields: [{ name: 'password', value: 'synthetic-value' }] },
    };
    const ciphertext = await core.encryptProposal(proposal, writerSk, master);
    const proposalPath = join(work, 'proposal.pgp');
    const writerPath = join(work, 'writer-public.asc');
    await writeFile(proposalPath, ciphertext);
    await writeFile(writerPath, writer.skPublicKey);
    const cache = join(work, 'gocache');
    await mkdir(cache);
    const root = resolve(new URL('../..', import.meta.url).pathname);
    const result = spawnSync('go', ['test', './internal/format', '-run', 'TestBrowserProposalInterop'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GOCACHE: cache,
        PASSMESH_BROWSER_PROPOSAL_FILE: proposalPath,
        PASSMESH_BROWSER_WRITER_PUBLIC_FILE: writerPath,
        PASSMESH_BROWSER_MASTER_KEY_FILE: join(vault.work, 'sample/keys/master-sk.asc'),
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    await rm(work, { recursive: true, force: true });
    await rm(moduleDir, { recursive: true, force: true });
    await removeSampleVault(vault);
  }
});
