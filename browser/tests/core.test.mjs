import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import * as openpgp from 'openpgp';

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

test('strict JSON rejects duplicate keys, malformed UTF-8 and trailing data', async () => {
  const { parseStrictJson } = await load('../src/core/strict-json.ts');
  assert.throws(() => parseStrictJson(new TextEncoder().encode('{"a":1,"a":2}'), 100));
  assert.throws(() => parseStrictJson(new Uint8Array([0xff]), 100));
  assert.throws(() => parseStrictJson(new TextEncoder().encode('{} true'), 100));
  assert.throws(() => parseStrictJson(new TextEncoder().encode('{"x":"\\ud800"}'), 100));
  const parsed = parseStrictJson(new TextEncoder().encode('{"__proto__":{"polluted":true}}'), 100);
  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.equal(Object.getOwnPropertyDescriptor(parsed, '__proto__')?.value.polluted, true);
});

test('catalog and entry validate Core bindings and rollback tuple', async () => {
  const core = await load('../src/core/format.ts');
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const hash = 'a'.repeat(64);
  const json = (v) => new TextEncoder().encode(JSON.stringify(v));
  const catalog = core.parseCatalog(
    json({
      schema: 1,
      kind: 'catalog',
      device_id: id,
      generation: 1,
      issued_at: '2026-12-17T00:00:00Z',
      entries: [{ id, path: 'example/login', sha256: hash, fields: ['username', 'password'] }],
    }),
    id,
  );
  assert.equal(catalog.entries[0].path, 'example/login');
  assert.throws(() =>
    core.parseCatalog(
      json({
        schema: 1,
        kind: 'catalog',
        device_id: id,
        generation: 0,
        issued_at: '2026-12-17T00:00:00Z',
        entries: [],
      }),
      id,
    ),
  );
  for (const issuedAt of [
    '2026',
    '2026-12-17',
    '2026-12-17T00:00:00',
    '2026-12-17T25:00:00Z',
    '2026-13-17T00:00:00Z',
    '2026-02-30T00:00:00Z',
    '2025-02-29T00:00:00Z',
  ]) {
    assert.throws(
      () =>
        core.parseCatalog(
          json({ schema: 1, kind: 'catalog', device_id: id, generation: 1, issued_at: issuedAt, entries: [] }),
          id,
        ),
      `reject non-RFC3339 timestamp ${issuedAt}`,
    );
  }
  assert.equal(
    core.parseCatalog(
      json({
        schema: 1,
        kind: 'catalog',
        device_id: id,
        generation: 1,
        issued_at: '2024-02-29T00:00:00Z',
        entries: [],
      }),
      id,
    ).issued_at,
    '2024-02-29T00:00:00Z',
  );
  assert.throws(() =>
    core.parseEntry(
      json({
        schema: 1,
        kind: 'entry',
        id,
        path: 'example/login',
        fields: [
          { name: 'password', value: 'secret' },
          { name: 'username', value: 'user' },
        ],
      }),
      catalog.entries[0],
    ),
  );
  assert.throws(() => core.checkRollback({ generation: 3, catalogHash: hash }, { generation: 2, catalogHash: hash }));
  assert.throws(() =>
    core.checkRollback({ generation: 3, catalogHash: hash }, { generation: 3, catalogHash: 'b'.repeat(64) }),
  );
  core.checkRollback({ generation: 3, catalogHash: hash }, { generation: 3, catalogHash: hash });
  core.checkRollback(null, { generation: 1, catalogHash: hash });
});

test('shared Core format fixtures parse catalog, entry and proposal files and reject invalid ones', async () => {
  const { parseCatalog, parseEntry, parseProposal } = await load('../src/core/format.ts');
  const valid = new URL('../../testdata/format/valid/', import.meta.url);
  const invalid = new URL('../../testdata/format/invalid/', import.meta.url);
  const deviceId = 'ee7be2cf-675b-4430-a0b6-5ca5f85e6ac7';
  for (const name of ['catalog.json', 'catalog-unknown-key.json']) {
    const catalog = parseCatalog(new Uint8Array(await readFile(new URL(name, valid))), deviceId);
    assert.equal(catalog.entries.length, 2, name);
    assert.deepEqual(catalog.entries[0].fields, ['password', 'username'], name);
  }
  const catalog = parseCatalog(new Uint8Array(await readFile(new URL('catalog.json', valid))), deviceId);
  assert.equal(catalog.access, 'read');
  assert.equal(catalog.proposals_through, 0);
  assert.deepEqual(catalog.proposal_outcomes, []);
  const writerCatalogJson = JSON.parse(await readFile(new URL('catalog.json', valid), 'utf8'));
  writerCatalogJson.access = 'write';
  writerCatalogJson.proposals_through = 7;
  writerCatalogJson.proposal_outcomes = [
    { seq: 6, status: 'conflict' },
    { seq: 7, status: 'applied' },
  ];
  const writerCatalog = parseCatalog(new TextEncoder().encode(JSON.stringify(writerCatalogJson)), deviceId);
  assert.equal(writerCatalog.access, 'write');
  assert.equal(writerCatalog.proposals_through, 7);
  assert.deepEqual(writerCatalog.proposal_outcomes, [
    { seq: 6, status: 'conflict' },
    { seq: 7, status: 'applied' },
  ]);
  for (const [through, outcomes] of [
    [7, [{ seq: 8, status: 'applied' }]],
    [
      7,
      [
        { seq: 7, status: 'conflict' },
        { seq: 7, status: 'rejected' },
      ],
    ],
    [7, [{ seq: 7, status: 'unknown' }]],
    [101, Array.from({ length: 101 }, (_, index) => ({ seq: index + 1, status: 'applied' }))],
  ]) {
    await assert.rejects(async () =>
      parseCatalog(
        new TextEncoder().encode(
          JSON.stringify({ ...writerCatalogJson, proposals_through: through, proposal_outcomes: outcomes }),
        ),
        deviceId,
      ),
    );
  }
  const entry = parseEntry(new Uint8Array(await readFile(new URL('entry.json', valid))), catalog.entries[0]);
  assert.deepEqual(entry.fields, [
    { name: 'password', value: 'example' },
    { name: 'username', value: 'someone' },
  ]);
  const invalidNames = await readdir(invalid);
  assert.ok(invalidNames.some((name) => name.startsWith('catalog-')));
  for (const name of invalidNames.filter((item) => item.startsWith('catalog-'))) {
    await assert.rejects(
      async () => parseCatalog(new Uint8Array(await readFile(new URL(name, invalid))), deviceId),
      `catalog fixture should reject: ${name}`,
    );
  }
  for (const name of invalidNames.filter((item) => item.startsWith('entry-'))) {
    await assert.rejects(
      async () => parseEntry(new Uint8Array(await readFile(new URL(name, invalid))), catalog.entries[0]),
      `entry fixture should reject: ${name}`,
    );
  }
  for (const name of ['proposal-create.json', 'proposal-update.json', 'proposal-delete.json']) {
    const proposal = parseProposal(new Uint8Array(await readFile(new URL(name, valid))));
    assert.equal(proposal.kind, 'proposal', name);
  }
  for (const name of invalidNames.filter((item) => item.startsWith('proposal-'))) {
    await assert.rejects(
      async () => parseProposal(new Uint8Array(await readFile(new URL(name, invalid)))),
      `proposal fixture should reject: ${name}`,
    );
  }
});

test('proposal messages accept an omitted passphrase but reject extra keys', async () => {
  const { hasRouteKeys } = await load('../src/background/route-keys.ts');
  const required = ['path', 'fields'];
  assert.equal(
    hasRouteKeys({ type: 'passmesh:propose-create', path: 'test/item', fields: [] }, required, ['passphrase']),
    true,
  );
  assert.equal(
    hasRouteKeys({ type: 'passmesh:propose-create', path: 'test/item', fields: [], passphrase: null }, required, [
      'passphrase',
    ]),
    true,
  );
  assert.equal(
    hasRouteKeys({ type: 'passmesh:propose-create', path: 'test/item', fields: [], token: 'bad' }, required, [
      'passphrase',
    ]),
    false,
  );
});

test('proposal messages are ignored from web senders and fail closed without verified write access', async () => {
  const savedChrome = globalThis.chrome;
  globalThis.chrome = {
    runtime: { id: 'synthetic-extension', getURL: (path) => `chrome-extension://synthetic-extension${path}` },
    storage: {
      local: { get: async () => ({}), setAccessLevel: async () => {} },
      session: { setAccessLevel: async () => {} },
    },
  };
  const dir = await mkdtemp(join(new URL('.', import.meta.url).pathname, '.trusted-route-test-'));
  try {
    const bundle = join(dir, 'trusted-pages.mjs');
    await build({
      entryPoints: [new URL('../src/background/trusted-pages.ts', import.meta.url).pathname],
      bundle: true,
      format: 'esm',
      platform: 'node',
      external: ['openpgp'],
      outfile: bundle,
    });
    const { trustedPageHandler } = await import(`${pathToFileURL(bundle).href}?test=${Date.now()}`);
    const handler = trustedPageHandler({});
    const proposal = {
      type: 'passmesh:propose-create',
      path: 'synthetic/item',
      fields: [{ name: 'password', value: 'synthetic' }],
    };
    assert.equal(await handler(proposal, { id: 'other-extension', url: 'https://example.test/' }), undefined);
    assert.deepEqual(
      await handler(proposal, {
        id: 'synthetic-extension',
        url: 'chrome-extension://synthetic-extension/popup.html',
      }),
      { ok: false },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

test('pending proposal metadata is encrypted in local storage and sequence persists', async () => {
  const savedChrome = globalThis.chrome;
  const values = new Map();
  globalThis.chrome = {
    storage: {
      local: {
        get: async (key) => ({ [key]: values.get(key) }),
        set: async (items) => {
          for (const [key, value] of Object.entries(items)) values.set(key, value);
        },
        remove: async (key) => values.delete(key),
        setAccessLevel: async () => {},
      },
      session: { setAccessLevel: async () => {} },
    },
  };
  const dir = await mkdtemp(join(new URL('.', import.meta.url).pathname, '.proposal-state-test-'));
  try {
    const ck = await openpgp.generateKey({
      type: 'ecc',
      curve: 'ed25519Legacy',
      userIDs: [{ name: 'passmesh' }],
      subkeys: [{ curve: 'curve25519Legacy' }],
      format: 'armored',
    });
    const deviceId = randomUUID();
    values.set('passmesh.enrollment.v1', {
      state: 'pending',
      repository: 'acme/vault',
      token: 'synthetic-token',
      deviceId,
      deviceName: 'synthetic-device',
      group: 'test',
      access: 'write',
      catalogPublicKey: ck.publicKey,
      catalogPrivateKey: ck.privateKey,
      secretPublicKey: ck.publicKey,
      secretPrivateKey: ck.privateKey,
      requestJson: '{}',
      requestCode: 'test',
      masterFingerprint: 'a'.repeat(40),
    });
    const bundle = join(dir, 'proposal-state.mjs');
    await build({
      entryPoints: [new URL('../src/background/proposal-state.ts', import.meta.url).pathname],
      bundle: true,
      format: 'esm',
      platform: 'node',
      external: ['openpgp'],
      outfile: bundle,
    });
    const state = await import(`${pathToFileURL(bundle).href}?test=${Date.now()}`);
    assert.equal(await state.reserveProposalSequence(), 1);
    assert.equal(await state.reserveProposalSequence(), 2);
    const pending = { proposalId: randomUUID(), op: 'create', entryId: randomUUID(), path: 'synthetic/entry', seq: 1 };
    await state.addPendingProposal(pending);
    const stored = values.get('passmesh.pending-proposals.v1');
    assert.equal(typeof stored, 'string');
    assert.equal(stored.includes('synthetic/entry'), false);
    assert.equal(await state.linkPendingCreate(pending.entryId, 'https://alpha.example'), true);
    const linkedStored = values.get('passmesh.pending-proposals.v1');
    assert.equal(linkedStored.includes('https://alpha.example'), false);
    const linked = { ...pending, linkedOrigin: 'https://alpha.example' };
    assert.deepEqual(await state.pendingProposals(), [linked]);
    assert.deepEqual(await state.resolvePendingProposals(1), [linked]);
    assert.equal(state.proposalResolution(1, 1, [{ seq: 1, status: 'applied' }]), 'applied');
    assert.equal(state.proposalResolution(2, 2, [{ seq: 2, status: 'conflict' }]), 'not-applied');
    assert.equal(state.proposalResolution(3, 3, [{ seq: 3, status: 'rejected' }]), 'not-applied');
    assert.equal(state.proposalResolution(4, 4, []), 'unknown');
    assert.equal(state.proposalResolution(5, 4, []), 'pending');
    await state.setProposalNotice('unknown');
    assert.equal(await state.takeProposalNotice(), 'unknown');
    await state.setProposalNotice('not-applied');
    assert.equal(await state.takeProposalNotice(), 'not-applied');
  } finally {
    await rm(dir, { recursive: true, force: true });
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

test('TOTP follows every shared vector and rejects invalid inputs', async () => {
  const { otpCode } = await load('../src/core/otp.ts');
  const vectors = JSON.parse(await readFile(new URL('../../testdata/otp/vectors.json', import.meta.url), 'utf8'));
  for (const { value, time, code } of vectors.codes) {
    assert.equal(await otpCode(value, new Date(time * 1000)), code, value);
  }
  for (const value of vectors.rejected) {
    await assert.rejects(otpCode(value, new Date(59_000)), value);
  }
  const sixtySeconds = 'otpauth://totp/demo?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&period=60';
  assert.equal(await otpCode(sixtySeconds, new Date(59_999)), await otpCode(sixtySeconds, new Date(0)));
  assert.notEqual(await otpCode(sixtySeconds, new Date(60_000)), await otpCode(sixtySeconds, new Date(0)));
});

test('repository identifiers are normalized and reject untrusted hosts/paths', async () => {
  const { parseRepository } = await load('../src/core/github.ts');
  assert.deepEqual(parseRepository('https://github.com/acme/vault.git'), { owner: 'acme', name: 'vault' });
  assert.deepEqual(parseRepository('acme/vault'), { owner: 'acme', name: 'vault' });
  assert.deepEqual(parseRepository('https://github.com/acme/vault_name.git'), { owner: 'acme', name: 'vault_name' });
  for (const value of [
    'https://evil.example/acme/vault',
    'https://user@github.com/acme/vault',
    'acme/../vault',
    'acme/vault/extra',
  ])
    assert.throws(() => parseRepository(value));
});

test('secret session enforces absolute expiry, one-use timeout and operation invalidation', async () => {
  const { SecretSession, SessionError } = await load('../src/background/session.ts');
  let time = 10;
  let unlocks = 0;
  const session = new SecretSession(
    async (passphrase) => {
      unlocks++;
      if (passphrase !== 'synthetic-passphrase') throw new SessionError('invalid-passphrase');
      return { key: 'synthetic-key' };
    },
    60_000,
    () => time,
  );
  await assert.rejects(session.unlock(''), (error) => error.code === 'invalid-passphrase');
  await session.unlock('synthetic-passphrase');
  assert.equal(session.unlocked, true);
  assert.equal(session.remainingMs, 60_000);
  assert.equal(session.deadline, time + 60_000);
  assert.equal(await session.withKey(null, async (key) => key.key), 'synthetic-key');
  time += 30_000;
  assert.equal(session.remainingMs, 30_000);
  time += 30_001;
  assert.equal(session.unlocked, false);
  assert.equal(session.remainingMs, 0);
  assert.equal(session.deadline, time - 1);
  await assert.rejects(
    session.withKey(null, async () => 'secret'),
    (error) => error.code === 'locked',
  );

  const oneUse = new SecretSession(
    async () => ({ key: 'ephemeral' }),
    0,
    () => time,
  );
  assert.equal(oneUse.remainingMs, 0);
  await assert.rejects(
    oneUse.withKey(null, async () => 'secret'),
    (error) => error.code === 'locked',
  );
  assert.equal(await oneUse.withKey('pass', async (key) => key.key), 'ephemeral');
  assert.equal(unlocks, 1);

  for (const timeout of [0, 60_000]) {
    let resolveKey;
    let wiped = 0;
    let operations = 0;
    const derived = new Promise((resolve) => {
      resolveKey = resolve;
    });
    const racing = new SecretSession(
      async () => derived,
      timeout,
      () => time,
      () => {
        wiped++;
      },
    );
    const pending =
      timeout === 0
        ? racing.withKey('pass', async () => {
            operations++;
            return 'secret';
          })
        : racing.unlock('pass');
    await Promise.resolve();
    racing.lock();
    resolveKey({ key: 'late-key' });
    await assert.rejects(pending, (error) => error.code === 'invalidated');
    assert.equal(wiped, 1, 'a key derived after invalidation is wiped');
    assert.equal(operations, 0, 'one-use operations do not start with a stale key');
  }

  let release;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const pending = session.withKey(
    'synthetic-passphrase',
    () =>
      new Promise((resolve) => {
        release = resolve;
        markStarted();
      }),
  );
  await started;
  session.lock();
  release('late result');
  await assert.rejects(pending, (error) => error.code === 'invalidated');
  assert.equal(session.unlocked, false);
});

test('secret session persistence keeps only a live timed unlock and clears it on lock', async () => {
  const { SecretSession } = await load('../src/background/session.ts');
  let time = 1_000;
  let saved = null;
  const persistence = {
    save: async (key, expiresAt) => {
      saved = { key, expiresAt };
    },
    load: async () => saved,
    clear: async () => {
      saved = null;
    },
  };
  const unlockKey = async (passphrase) => {
    if (passphrase !== 'synthetic-passphrase') throw new Error('wrong passphrase');
    return { key: 'synthetic-key' };
  };
  const create = (timeout = 60_000) =>
    new SecretSession(
      unlockKey,
      timeout,
      () => time,
      () => {},
      persistence,
    );

  const first = create();
  await first.unlock('synthetic-passphrase');
  assert.deepEqual(saved, { key: { key: 'synthetic-key' }, expiresAt: 61_000 });

  // A new worker adopts the saved key with its original, absolute deadline.
  time = 31_000;
  const restarted = create();
  await restarted.restore();
  assert.equal(restarted.unlocked, true);
  assert.equal(restarted.deadline, 61_000);

  // An expired copy is dropped and removed.
  time = 61_000;
  const late = create();
  await late.restore();
  assert.equal(late.unlocked, false);
  assert.equal(saved, null);

  // A copy longer than the configured timeout is not trusted; one-time mode never restores.
  saved = { key: { key: 'synthetic-key' }, expiresAt: time + 900_000 };
  await create(60_000).restore();
  assert.equal(saved, null);
  saved = { key: { key: 'synthetic-key' }, expiresAt: time + 1_000 };
  const oneTime = create(0);
  await oneTime.restore();
  assert.equal(oneTime.unlocked, false);

  // Lock and a failed unlock both remove the stored copy.
  const locking = create();
  await locking.unlock('synthetic-passphrase');
  locking.lock();
  await Promise.resolve();
  assert.equal(saved, null);
  await locking.unlock('synthetic-passphrase');
  await assert.rejects(locking.unlock('wrong'));
  assert.equal(saved, null);
  assert.equal(locking.unlocked, false);
});

test('GitHub transport pins every read to one commit and keeps credentials out of URLs', async () => {
  const { GitHubReader, parseRepository } = await load('../src/core/github.ts');
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const sha = 'a'.repeat(40);
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    requests.push({ url, init });
    if (url.pathname.endsWith('/git/ref/heads/main'))
      return new Response(JSON.stringify({ object: { type: 'commit', sha } }), { status: 200 });
    if (url.pathname.endsWith('/contents/vault.json')) return new Response('{"schema":1}', { status: 200 });
    if (url.pathname.endsWith(`/contents/catalogs/${id}.pgp`))
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    if (url.pathname.endsWith(`/contents/entries/${id}.pgp`))
      return new Response(new Uint8Array([4, 5]), { status: 200 });
    return new Response('', { status: 404 });
  };
  try {
    const reader = new GitHubReader(parseRepository('acme/vault'), 'synthetic-token');
    const snapshot = await reader.sync(id);
    assert.equal(snapshot.commit, sha);
    assert.deepEqual([...snapshot.catalog], [1, 2, 3]);
    const entry = await reader.fetchEntry(sha, id);
    assert.deepEqual([...entry], [4, 5]);
    assert.equal(requests.length, 4);
    for (const { url, init } of requests) {
      assert.equal(url.origin, 'https://api.github.com');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, 'Bearer synthetic-token');
      assert.equal(url.href.includes('synthetic-token'), false);
    }
    assert.equal(requests[0].url.searchParams.get('ref'), null, 'ref is resolved before Contents requests');
    for (const { url } of requests.slice(1)) assert.equal(url.searchParams.get('ref'), sha);
    assert.equal(requests[1].init.headers.Accept, 'application/vnd.github.raw+json');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GitHub transport rejects unsafe paths, redirects, authorization failures and oversized streams', async () => {
  const { GitHubError, GitHubReader, parseRepository } = await load('../src/core/github.ts');
  const reader = new GitHubReader(parseRepository('acme/vault'), 'synthetic-token');
  const originalFetch = globalThis.fetch;
  try {
    await assert.rejects(reader.fetchEntry('a'.repeat(40), '../vault.json.pgp'), GitHubError);
    globalThis.fetch = async () => {
      throw new TypeError('redirect blocked');
    };
    await assert.rejects(
      reader.fetchEntry('a'.repeat(40), '123e4567-e89b-42d3-a456-426614174000'),
      (error) => error.code === 'network',
    );
    globalThis.fetch = async () => new Response('', { status: 401 });
    await assert.rejects(
      reader.fetchEntry('a'.repeat(40), '123e4567-e89b-42d3-a456-426614174000'),
      (error) => error.code === 'invalid-token',
    );
    for (const [status, code] of [
      [403, 'forbidden'],
      [404, 'not-found'],
      [429, 'rate-limited'],
      [500, 'http'],
    ]) {
      globalThis.fetch = async () => new Response('', { status });
      await assert.rejects(
        reader.fetchEntry('a'.repeat(40), '123e4567-e89b-42d3-a456-426614174000'),
        (error) => error.code === code,
        `status ${status}`,
      );
    }
    globalThis.fetch = async () => {
      throw new DOMException('synthetic timeout', 'TimeoutError');
    };
    await assert.rejects(
      reader.fetchEntry('a'.repeat(40), '123e4567-e89b-42d3-a456-426614174000'),
      (error) => error.code === 'network',
      'timeout is a network error',
    );
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(1024 * 1024));
            controller.enqueue(new Uint8Array(256 * 1024 + 1));
            controller.close();
          },
        }),
        { status: 200 },
      );
    await assert.rejects(
      reader.fetchEntry('a'.repeat(40), '123e4567-e89b-42d3-a456-426614174000'),
      (error) => error.code === 'too-large',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GitHub inbox writer creates and fast-forwards only the device inbox ref', async () => {
  const { GitHubReader, parseRepository } = await load('../src/core/github.ts');
  const deviceId = '123e4567-e89b-42d3-a456-426614174000';
  const proposalId = '123e4567-e89b-42d3-a456-426614174001';
  const reader = new GitHubReader(parseRepository('acme/vault'), 'synthetic-token');
  const originalFetch = globalThis.fetch;
  const requests = [];
  let branchExists = false;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ url, init, body });
    if (url.pathname.endsWith(`/git/refs/heads/inbox/${deviceId}`)) {
      if (!branchExists) return new Response('', { status: 404 });
      return Response.json({ object: { type: 'commit', sha: 'a'.repeat(40) } });
    }
    if (url.pathname.endsWith('/git/commits/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'))
      return Response.json({ tree: { sha: 'b'.repeat(40) } });
    if (url.pathname.endsWith('/git/blobs')) return Response.json({ sha: 'c'.repeat(40) });
    if (url.pathname.endsWith('/git/trees')) return Response.json({ sha: 'd'.repeat(40) });
    if (url.pathname.endsWith('/git/commits')) return Response.json({ sha: 'e'.repeat(40) });
    if (url.pathname.endsWith('/git/refs')) {
      if (init.method === 'POST') branchExists = true;
      return Response.json({ ok: true });
    }
    return new Response('', { status: 404 });
  };
  try {
    await reader.pushProposal(deviceId, proposalId, new Uint8Array([1, 2, 3]));
    await reader.pushProposal(deviceId, proposalId, new Uint8Array([4, 5, 6]));
    const create = requests.find(({ url }) => url.pathname.endsWith('/git/refs'));
    assert.equal(create.body.ref, `refs/heads/inbox/${deviceId}`);
    const update = requests.filter(
      ({ url, init }) => url.pathname.endsWith(`/git/refs/heads/inbox/${deviceId}`) && init.method === 'PATCH',
    );
    assert.equal(update.length, 1);
    assert.equal(update[0].body.force, false);
    assert.equal(update[0].url.pathname.endsWith(`/git/refs/heads/inbox/${deviceId}`), true);
    assert.equal(
      requests.some(({ url }) => url.origin !== 'https://api.github.com'),
      false,
    );
    assert.equal(
      requests.some(({ body }) => body?.tree?.some((entry) => entry.path === `proposals/${proposalId}.pgp`)),
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GitHub inbox writer reports a rejected ref update without claiming success', async () => {
  const { GitHubError, GitHubReader, parseRepository } = await load('../src/core/github.ts');
  const reader = new GitHubReader(parseRepository('acme/vault'), 'synthetic-token');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/git/refs/heads/inbox/123e4567-e89b-42d3-a456-426614174000'))
      return new Response('', { status: 404 });
    if (url.pathname.endsWith('/git/blobs')) return Response.json({ sha: 'c'.repeat(40) });
    if (url.pathname.endsWith('/git/trees')) return Response.json({ sha: 'd'.repeat(40) });
    if (url.pathname.endsWith('/git/commits')) return Response.json({ sha: 'e'.repeat(40) });
    if (url.pathname.endsWith('/git/refs') && init.method === 'POST') return new Response('', { status: 422 });
    return new Response('', { status: 404 });
  };
  try {
    await assert.rejects(
      reader.pushProposal(
        '123e4567-e89b-42d3-a456-426614174000',
        '123e4567-e89b-42d3-a456-426614174001',
        new Uint8Array([1]),
      ),
      (error) => error instanceof GitHubError && error.code === 'http',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

async function createVaultFixture(work) {
  const temp = join(work, 'sample');
  const root = resolve(new URL('../..', import.meta.url).pathname);
  const gocache = join(work, 'gocache');
  await mkdir(gocache);
  const generated = spawnSync('go', ['test', './internal/vault', '-run', 'TestSampleVault', '-args', '-sample', temp], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GOCACHE: gocache },
  });
  assert.equal(generated.status, 0, generated.stderr || generated.stdout);
  const cryptoDir = await mkdtemp(join(new URL('.', import.meta.url).pathname, '.core-test-'));
  const cryptoFile = join(cryptoDir, 'crypto.mjs');
  await build({
    entryPoints: [new URL('../src/core/crypto.ts', import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['openpgp'],
    outfile: cryptoFile,
  });
  const crypto = await import(`${pathToFileURL(cryptoFile).href}?v=${Date.now()}`);
  const format = await load('../src/core/format.ts');
  const sample = JSON.parse(await readFile(join(temp, 'sample.json'), 'utf8'));
  const readKey = async (name) =>
    openpgp.readPrivateKey({ armoredKey: await readFile(join(temp, 'keys', name), 'utf8') });
  const masterPublic = await crypto.parsePublicKey(
    await readFile(join(temp, 'repository', 'vault.json'), 'utf8').then((text) => JSON.parse(text).master_public_key),
  );
  const readerCK = await openpgp.decryptKey({
    privateKey: await readKey('reader-ck.asc'),
    passphrase: 'passmesh-test',
  });
  const readerSK = await openpgp.decryptKey({
    privateKey: await readKey('reader-sk.asc'),
    passphrase: 'passmesh-test',
  });
  const masterPrivate = await openpgp.decryptKey({
    privateKey: await readKey('master-sk.asc'),
    passphrase: 'passmesh-test',
  });
  const catalogCipher = new Uint8Array(await readFile(join(temp, 'repository', 'catalogs', `${sample.reader_id}.pgp`)));
  const plainCatalog = await crypto.decryptVerified(catalogCipher, readerCK, masterPublic);
  const catalog = format.parseCatalog(plainCatalog, sample.reader_id);
  const entryDescriptor = catalog.entries.find((item) => item.path === sample.entries[0].path);
  assert.ok(entryDescriptor);
  return {
    temp,
    cryptoDir,
    crypto,
    format,
    sample,
    masterPublic,
    readerCK,
    readerSK,
    masterPrivate,
    catalogCipher,
    plainCatalog,
    catalog,
    entryDescriptor,
  };
}

async function assertMultiSignatureRejected(fixture) {
  const { crypto, readerCK, masterPublic, masterPrivate } = fixture;
  const unrelated = await openpgp.generateKey({
    type: 'ecc',
    curve: 'ed25519Legacy',
    userIDs: [{ name: 'synthetic' }],
    subkeys: [{ curve: 'curve25519Legacy' }],
  });
  const unrelatedPrivate = await openpgp.readPrivateKey({ armoredKey: unrelated.privateKey });
  const multiplySigned = await openpgp.encrypt({
    message: await openpgp.createMessage({ binary: new TextEncoder().encode('synthetic multi-signature payload') }),
    encryptionKeys: readerCK.toPublic(),
    signingKeys: [masterPrivate, unrelatedPrivate],
    format: 'binary',
  });
  await assert.rejects(
    crypto.decryptVerified(new Uint8Array(multiplySigned), readerCK, masterPublic),
    (error) => error.name === 'DecryptVerificationError' && error.reason === 'signature',
    'a valid master signature plus any extra signature must be rejected',
  );
  const unsigned = await openpgp.encrypt({
    message: await openpgp.createMessage({ binary: new TextEncoder().encode('synthetic unsigned payload') }),
    encryptionKeys: readerCK.toPublic(),
    format: 'binary',
  });
  await assert.rejects(
    crypto.decryptVerified(new Uint8Array(unsigned), readerCK, masterPublic),
    (error) => error.name === 'DecryptVerificationError',
    'an unsigned message must be rejected',
  );
  await assert.rejects(
    crypto.parsePublicKey(masterPrivate.armor()),
    /invalid master key/,
    'a private key cannot be a pinned master public key',
  );
}

async function assertWrongKeysRejected(fixture) {
  const { crypto, readerCK, readerSK, masterPrivate, masterPublic, catalogCipher, temp, entryDescriptor } = fixture;
  const entryCipher = new Uint8Array(await readFile(join(temp, 'repository', 'entries', `${entryDescriptor.id}.pgp`)));
  await assert.rejects(
    crypto.decryptVerified(catalogCipher, readerSK, masterPublic),
    (error) => error.name === 'DecryptVerificationError' && error.reason === 'decryption',
    'the catalog must not decrypt with SK',
  );
  await assert.rejects(
    crypto.decryptVerified(entryCipher, readerCK, masterPublic, 1024 * 1024),
    (error) => error.name === 'DecryptVerificationError' && error.reason === 'decryption',
    'an entry must not decrypt with CK',
  );
  await assert.rejects(
    crypto.decryptVerified(catalogCipher, masterPrivate, masterPublic),
    (error) => error.name === 'DecryptVerificationError',
    'an unrelated key must not decrypt the catalog',
  );
}

async function buildSyncModule(moduleName) {
  const modulePath = join(new URL('.', import.meta.url).pathname, moduleName);
  await build({
    entryPoints: [new URL('../src/background/sync.ts', import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['openpgp'],
    outfile: modulePath,
  });
  const loaded = await import(`${pathToFileURL(modulePath).href}?v=${Date.now()}`);
  return { loaded, modulePath };
}

/** chrome.storage.session and chrome.alarms backed by plain maps. */
function memoryAreas() {
  const session = new Map();
  const alarms = new Map();
  return {
    session: {
      setAccessLevel: async () => {},
      get: async (key) => ({ [key]: session.get(key) }),
      set: async (items) => {
        for (const [key, value] of Object.entries(items)) session.set(key, value);
      },
      remove: async (key) => {
        session.delete(key);
      },
      values: session,
    },
    alarms: {
      create: async (name, info) => {
        alarms.set(name, info);
      },
      clear: async (name) => alarms.delete(name),
      values: alarms,
    },
  };
}

function installChromeStorageMock(storage, readState) {
  const { session, alarms } = memoryAreas();
  globalThis.chrome = {
    alarms,
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async (key) => {
          if (key === 'passmesh.enrollment.v1' && readState.deferred) {
            readState.deferred = false;
            readState.started?.();
            await readState.gate;
          }
          return { [key]: storage.get(key) };
        },
        set: async (items) => {
          // Like Chrome, a write over the quota fails as a whole.
          if (readState.quotaExceeded) throw new Error('QUOTA_BYTES quota exceeded');
          for (const [key, value] of Object.entries(items)) storage.set(key, value);
        },
      },
      session,
    },
  };
  return { session, alarms };
}

function installFetchMock(fixture, vaultBytes, state) {
  const { sample, catalog } = fixture;
  globalThis.fetch = async (input) => {
    state.activeFetches++;
    state.maxFetches = Math.max(state.maxFetches, state.activeFetches);
    if (state.fetchGate) {
      state.fetchStarted?.();
      await state.fetchGate;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    const url = new URL(input);
    let response;
    if (url.pathname.endsWith('/git/ref/heads/main'))
      response = Response.json({ object: { type: 'commit', sha: state.commit } });
    else if (url.pathname.endsWith('/contents/vault.json')) response = new Response(state.currentVault ?? vaultBytes);
    else if (url.pathname.endsWith(`/contents/catalogs/${sample.reader_id}.pgp`))
      response = new Response(state.currentCatalog);
    else if (url.pathname.endsWith(`/contents/entries/${catalog.entries[0].id}.pgp`))
      response = new Response(state.currentEntry);
    else response = new Response('', { status: 404 });
    state.activeFetches--;
    return response;
  };
}

async function createBackgroundHarness(fixture) {
  const { loaded: background, modulePath } = await buildSyncModule('.sync-integration.mjs');
  const { sample, temp, catalogCipher, entryDescriptor } = fixture;
  const storage = new Map();
  const enrollment = {
    state: 'pending',
    repository: 'synthetic/vault',
    token: 'synthetic-token',
    deviceId: sample.reader_id,
    deviceName: 'synthetic reader',
    group: 'synthetic',
    catalogPublicKey: '',
    catalogPrivateKey: fixture.readerCK.armor(),
    secretPublicKey: '',
    secretPrivateKey: await readFile(join(temp, 'keys', 'reader-sk.asc'), 'utf8'),
    requestJson: '{}',
    requestCode: 'synthetic',
    masterFingerprint: sample.master_fingerprint,
  };
  storage.set('passmesh.enrollment.v1', enrollment);
  const readState = { deferred: false, gate: null, started: null };
  const areas = installChromeStorageMock(storage, readState);
  const vaultBytes = new Uint8Array(await readFile(join(temp, 'repository', 'vault.json')));
  const initialEntry = new Uint8Array(await readFile(join(temp, 'repository', 'entries', `${entryDescriptor.id}.pgp`)));
  const fetchState = {
    activeFetches: 0,
    maxFetches: 0,
    commit: 'a'.repeat(40),
    currentVault: null,
    currentCatalog: catalogCipher,
    currentEntry: initialEntry,
    fetchGate: null,
    fetchStarted: null,
  };
  installFetchMock(fixture, vaultBytes, fetchState);
  return { background, modulePath, storage, readState, fetchState, ...areas };
}

async function assertBackgroundSyncAndReads(harness, fixture) {
  const { background, storage, fetchState } = harness;
  const { format, sample, catalog, catalogCipher, entryDescriptor, temp } = fixture;
  assert.deepEqual(await Promise.all([background.syncVault(), background.syncVault()]), [
    { ok: true, status: 'synced' },
    { ok: true, status: 'synced' },
  ]);
  assert.equal(fetchState.maxFetches, 2, 'only the vault and catalog reads from one sync may overlap');
  assert.equal(background.syncedCatalog().entries.length, catalog.entries.length);
  const accepted = storage.get('passmesh.rollback.v1');
  fetchState.commit = 'b'.repeat(40);
  assert.deepEqual(await background.syncVault(), { ok: true, status: 'synced' });
  const moved = storage.get('passmesh.rollback.v1');
  assert.equal(moved.commit, 'b'.repeat(40), 'same generation and hash pins the new commit');
  assert.equal(moved.generation, accepted.generation);
  assert.equal(moved.catalogHash, accepted.catalogHash);
  assert.equal(
    JSON.stringify(storage.get('passmesh.rollback.v1')).includes(catalog.entries[0].path),
    false,
    'catalog plaintext must not be persisted',
  );
  const opened = await background.readEntry(entryDescriptor.id, 'passmesh-test');
  assert.deepEqual(opened.fields, sample.entries[0].fields);
  await assertUnlockSurvivesRestart(harness, fixture);
  for (const signer of ['entry-signed-by-ck', 'entry-signed-by-sk']) {
    fetchState.currentEntry = new Uint8Array(
      await readFile(join(temp, 'rejected', signer, 'entries', `${entryDescriptor.id}.pgp`)),
    );
    const rejectedEntry = await background.readEntry(entryDescriptor.id);
    assert.equal(
      rejectedEntry,
      null,
      `${signer} ciphertext must fail the accepted catalog hash without releasing fields`,
    );
  }
  fetchState.currentEntry = new Uint8Array(
    await readFile(join(temp, 'repository', 'entries', `${entryDescriptor.id}.pgp`)),
  );
  fetchState.currentCatalog = catalogCipher;
  const entryCipher = await readFile(join(temp, 'repository', 'entries', `${entryDescriptor.id}.pgp`));
  assert.equal(await format.sha256(entryCipher), entryDescriptor.sha256);
  const plainEntry = await fixture.crypto.decryptVerified(
    entryCipher,
    fixture.readerSK,
    fixture.masterPublic,
    1024 * 1024,
  );
  assert.deepEqual(format.parseEntry(plainEntry, entryDescriptor), sample.entries[0]);
}

/** A fresh module instance stands in for the worker Chrome starts after stopping an idle one. */
async function assertUnlockSurvivesRestart(harness, fixture) {
  const { session, alarms } = harness;
  const { sample, entryDescriptor } = fixture;
  const stored = session.values.get('passmesh.unlocked-secret.v1');
  assert.equal(stored.deviceId, sample.reader_id);
  assert.ok(stored.expiresAt > Date.now());
  assert.equal(alarms.values.get('passmesh.secret-expiry').when, stored.expiresAt);
  const { loaded: restarted, modulePath } = await buildSyncModule('.sync-restart.mjs');
  try {
    assert.equal((await restarted.secretSessionState()).unlocked, true, 'a restarted worker keeps the timed unlock');
    const reopened = await restarted.readEntry(entryDescriptor.id);
    assert.deepEqual(reopened.fields, sample.entries[0].fields, 'no passphrase is needed after the restart');
    await restarted.lockVault();
    assert.equal(session.values.has('passmesh.unlocked-secret.v1'), false, 'lock removes the stored key');
    assert.equal(alarms.values.has('passmesh.secret-expiry'), false, 'lock removes the expiry alarm');
  } finally {
    await rm(modulePath, { force: true });
  }
}

async function assertBackgroundConcurrency(harness, fixture) {
  const { background, fetchState, readState } = harness;
  const { entryDescriptor } = fixture;
  let releaseFetch;
  fetchState.fetchGate = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  const started = new Promise((resolve) => {
    fetchState.fetchStarted = resolve;
  });
  const syncing = background.syncVault();
  await started;
  assert.deepEqual(await background.unlockVault('passmesh-test'), { ok: false }, 'unlock is rejected during sync');
  releaseFetch();
  fetchState.fetchGate = null;
  fetchState.fetchStarted = null;
  assert.deepEqual(await syncing, { ok: true, status: 'synced' });
  assert.equal(await background.readEntry(entryDescriptor.id), null, 'sync completion leaves SK locked');
  const { loaded: raceBackground, modulePath: raceModule } = await buildSyncModule('.sync-race.mjs');
  try {
    let releaseEnrollmentRead;
    readState.gate = new Promise((resolve) => {
      releaseEnrollmentRead = resolve;
    });
    readState.deferred = true;
    const enrollmentRead = new Promise((resolve) => {
      readState.started = resolve;
    });
    const lateUnlock = raceBackground.unlockVault('passmesh-test');
    await enrollmentRead;
    // The sync waits for the unlock's serialized step, but invalidates it at once.
    const racingSync = raceBackground.syncVault();
    releaseEnrollmentRead();
    readState.gate = null;
    readState.started = null;
    assert.deepEqual(await racingSync, { ok: true, status: 'synced' });
    assert.deepEqual(await lateUnlock, { ok: false }, 'unlock started before sync cannot install a key after sync');
    assert.deepEqual(await raceBackground.secretSessionState(), {
      ok: true,
      unlocked: false,
      timeoutMs: 300_000,
      remainingMs: 0,
      expiresAt: 0,
    });
  } finally {
    await rm(raceModule, { force: true });
  }
}

async function assertBackgroundRejections(harness, fixture) {
  const { background, storage, fetchState } = harness;
  const { sample, temp, catalogCipher } = fixture;
  const accepted = structuredClone(Object.fromEntries(storage));
  for (const signer of ['signed-by-ck', 'signed-by-sk']) {
    fetchState.currentCatalog = new Uint8Array(
      await readFile(join(temp, 'rejected', signer, 'catalogs', `${sample.reader_id}.pgp`)),
    );
    // With expectSigned, OpenPGP.js reports a wrong signer while decrypting.
    assert.deepEqual(
      await background.syncVault(),
      { ok: false, status: 'error', reason: 'catalog-decryption' },
      `${signer} must be rejected`,
    );
    assert.equal(background.syncedCatalog(), null, 'failed sync must release no catalog');
    assert.deepEqual(
      Object.fromEntries(storage),
      accepted,
      'failed verification must keep the previous rollback state and cache',
    );
  }
  fetchState.currentCatalog = catalogCipher;
  await assertFullStorageFailsClosed(harness);
  storage.delete('passmesh.rollback.v1');
  assert.deepEqual(
    await background.syncVault(),
    { ok: false, status: 'error', reason: 'rollback' },
    'missing rollback state after prior sync must fail closed',
  );
  assert.equal(storage.has('passmesh.rollback.v1'), false, 'failed sync must not write a replacement rollback record');
}

/** Without unlimitedStorage, a catalog over the 10 MB quota reports a storage error and changes nothing. */
async function assertFullStorageFailsClosed(harness) {
  const { background, storage, readState } = harness;
  const before = structuredClone(Object.fromEntries(storage));
  readState.quotaExceeded = true;
  try {
    assert.deepEqual(await background.syncVault(), { ok: false, status: 'error', reason: 'storage' });
  } finally {
    readState.quotaExceeded = false;
  }
  assert.equal(background.syncedCatalog(), null, 'an unsaved sync must release no catalog');
  assert.deepEqual(Object.fromEntries(storage), before, 'rollback state and cache stay unchanged');
}

async function assertMasterRejections(fixture) {
  const harness = await createBackgroundHarness(fixture);
  try {
    const { background, storage, fetchState } = harness;
    const enrollment = storage.get('passmesh.enrollment.v1');
    storage.set('passmesh.enrollment.v1', { ...enrollment, masterFingerprint: 'f'.repeat(40) });
    assert.deepEqual(await background.syncVault(), { ok: false, status: 'error', reason: 'master' });
    assert.equal(background.syncedCatalog(), null);
    assert.equal(storage.has('passmesh.rollback.v1'), false);
    assert.equal(storage.has('passmesh.catalog-cache.v1'), false);

    storage.set('passmesh.enrollment.v1', enrollment);
    fetchState.currentVault = new TextEncoder().encode(
      JSON.stringify({ schema: 1, master_public_key: fixture.masterPrivate.armor() }),
    );
    assert.deepEqual(await background.syncVault(), { ok: false, status: 'error', reason: 'master' });
    assert.equal(background.syncedCatalog(), null);

    fetchState.currentVault = new TextEncoder().encode(
      JSON.stringify({ schema: 1, master_public_key: fixture.readerCK.toPublic().armor() }),
    );
    assert.deepEqual(await background.syncVault(), { ok: false, status: 'error', reason: 'master' });
    assert.equal(background.syncedCatalog(), null);
    assert.equal(storage.has('passmesh.rollback.v1'), false);
  } finally {
    await rm(harness.modulePath, { force: true });
  }
}

async function exerciseBackgroundIntegration(fixture) {
  const harness = await createBackgroundHarness(fixture);
  try {
    await assertBackgroundSyncAndReads(harness, fixture);
    await assertBackgroundConcurrency(harness, fixture);
    await assertBackgroundRejections(harness, fixture);
  } finally {
    await rm(harness.modulePath, { force: true });
  }
}

async function assertBrowserBundle(fixture, work) {
  const { temp, catalogCipher, plainCatalog } = fixture;
  const browserBundle = join(work, 'browser-crypto.js');
  await build({
    entryPoints: [new URL('../src/core/crypto.ts', import.meta.url).pathname],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    globalName: 'PassmeshCrypto',
    outfile: browserBundle,
  });
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><meta charset="utf-8"><title>crypto fixture</title>');
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  let browser;
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PASSMESH_CHROMIUM ?? '/usr/bin/chromium',
      args: ['--no-sandbox'],
    });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await page.addScriptTag({ path: browserBundle });
    const browserPlain = await page.evaluate(
      async ({ key, pub, cipher }) => {
        const privateKey = await globalThis.PassmeshCrypto.unlockPrivateKey(key, 'passmesh-test');
        const master = await globalThis.PassmeshCrypto.parsePublicKey(pub);
        const data = await globalThis.PassmeshCrypto.decryptVerified(new Uint8Array(cipher), privateKey, master);
        return btoa(String.fromCharCode(...data));
      },
      {
        key: await readFile(join(temp, 'keys', 'reader-ck.asc'), 'utf8'),
        pub: JSON.parse(await readFile(join(temp, 'repository', 'vault.json'), 'utf8')).master_public_key,
        cipher: [...catalogCipher],
      },
    );
    assert.equal(browserPlain, Buffer.from(plainCatalog).toString('base64'));
  } finally {
    if (browser) await browser.close();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

async function assertJoinRejectedCatalogs(fixture, rejected) {
  const { temp, sample, crypto, readerCK, masterPublic, format } = fixture;
  for (const name of rejected) {
    if (name.startsWith('entry-')) continue;
    if (sample.rejected[name]?.stage !== 'join') continue;
    const path = join(temp, 'rejected', name, 'catalogs', `${sample.reader_id}.pgp`);
    await assert.rejects(async () => {
      const ciphertext = new Uint8Array(await readFile(path));
      const plaintext = await crypto.decryptVerified(ciphertext, readerCK, masterPublic);
      format.parseCatalog(plaintext, sample.reader_id);
    }, `catalog fixture should reject: ${name}`);
  }
}

async function assertSyncRejectedCatalogs(fixture, rejected) {
  const { temp, sample, crypto, readerCK, masterPublic, format, catalog } = fixture;
  const catalogHash = await format.sha256(fixture.catalogCipher);
  for (const name of rejected) {
    if (sample.rejected[name]?.stage !== 'sync') continue;
    const path = join(temp, 'rejected', name, 'catalogs', `${sample.reader_id}.pgp`);
    const ciphertext = new Uint8Array(await readFile(path));
    const plaintext = await crypto.decryptVerified(ciphertext, readerCK, masterPublic);
    const changedCatalog = format.parseCatalog(plaintext, sample.reader_id);
    const changedHash = await format.sha256(ciphertext);
    assert.throws(
      () =>
        format.checkRollback(
          { generation: catalog.generation, catalogHash },
          { generation: changedCatalog.generation, catalogHash: changedHash },
        ),
      `rollback fixture should reject: ${name}`,
    );
  }
}

async function assertRejectedEntries(fixture, rejected) {
  const { temp, entryDescriptor, format, crypto, readerSK, masterPublic } = fixture;
  for (const name of rejected.filter((item) => item.startsWith('entry-'))) {
    const path = join(temp, 'rejected', name, 'entries', `${entryDescriptor.id}.pgp`);
    if (name === 'entry-wrong-hash') {
      const ciphertext = new Uint8Array(await readFile(path));
      assert.notEqual(
        await format.sha256(ciphertext),
        entryDescriptor.sha256,
        'wrong-hash fixture must fail the catalog hash binding',
      );
      continue;
    }
    await assert.rejects(async () => {
      const ciphertext = new Uint8Array(await readFile(path));
      const plaintext = await crypto.decryptVerified(ciphertext, readerSK, masterPublic, 1024 * 1024);
      format.parseEntry(plaintext, entryDescriptor);
    }, `entry fixture should reject: ${name}`);
  }
}

test('OpenPGP.js reads Go sample vault and rejects every adversarial crypto fixture', async () => {
  const work = await mkdtemp(join(tmpdir(), 'passmesh-browser-core-'));
  let cryptoDir;
  try {
    const fixture = await createVaultFixture(work);
    cryptoDir = fixture.cryptoDir;
    await assertMultiSignatureRejected(fixture);
    await assertWrongKeysRejected(fixture);
    await assertMasterRejections(fixture);
    await exerciseBackgroundIntegration(fixture);
    await assertBrowserBundle(fixture, work);
    const rejected = await readdir(join(fixture.temp, 'rejected'));
    await assertJoinRejectedCatalogs(fixture, rejected);
    await assertSyncRejectedCatalogs(fixture, rejected);
    await assertRejectedEntries(fixture, rejected);
  } finally {
    if (cryptoDir) await rm(cryptoDir, { recursive: true, force: true });
    await rm(work, { recursive: true, force: true });
  }
});

test('Go accepts browser-generated OpenPGP v4 enrollment keys', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'passmesh-browser-key-'));
  try {
    const [ck, sk] = await Promise.all(
      ['ck', 'sk'].map(() =>
        openpgp.generateKey({
          type: 'ecc',
          curve: 'ed25519Legacy',
          userIDs: [{ name: 'passmesh' }],
          subkeys: [{ curve: 'curve25519Legacy' }],
          format: 'armored',
        }),
      ),
    );
    const request = {
      schema: 1,
      kind: 'request',
      device_id: randomUUID(),
      name: 'browser-test',
      ck: ck.publicKey,
      sk: sk.publicKey,
    };
    const requestPath = join(temp, 'request.json');
    await writeFile(requestPath, JSON.stringify(request));
    const root = resolve(new URL('../..', import.meta.url).pathname);
    await mkdir(join(temp, 'gocache'));
    const result = spawnSync('go', ['test', './internal/format', '-run', 'TestBrowserGeneratedRequest'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GOCACHE: join(temp, 'gocache'), PASSMESH_BROWSER_REQUEST_FILE: requestPath },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('broker drops in-flight authorization after a newer request or sync invalidation', async () => {
  const savedChrome = globalThis.chrome;
  const tabsMessages = [];
  let listener;
  globalThis.chrome = {
    runtime: {
      id: 'test-extension',
      getURL: () => 'chrome-extension://test-extension/',
      onMessage: {
        addListener: (value) => {
          listener = value;
        },
      },
    },
    permissions: { contains: async () => true },
    action: { openPopup: async () => undefined },
    tabs: {
      sendMessage: async (...args) => {
        tabsMessages.push(args);
        return { ok: true, filled: ['username'], skipped: 0 };
      },
    },
  };
  try {
    const broker = await load('../src/background/broker.ts');
    let resolveCount = 0;
    const starts = Array.from({ length: 2 }, () => {
      let resolve;
      const promise = new Promise((done) => {
        resolve = done;
      });
      return { promise, resolve };
    });
    const releases = [];
    const provider = {
      availability: () => ({ username: true, password: false, totp: false }),
      candidates: () => [{ entryId: 'entry-one', label: 'example/login' }],
      allEntries: () => [{ entryId: 'entry-one', label: 'example/login' }],
      resolve: () => {
        const index = resolveCount++;
        starts[index].resolve();
        return new Promise((resolve) => {
          releases[index] = resolve;
        });
      },
    };
    broker.startBroker({ provider, fields: ['username', 'password', 'totp'] });
    const pageSender = {
      id: 'test-extension',
      tab: { id: 1, windowId: 1, url: 'https://example.test/login' },
      frameId: 0,
      documentId: 'doc-1',
      origin: 'https://example.test',
      documentLifecycle: 'active',
    };
    const popupSender = {
      id: 'test-extension',
      origin: 'null',
      url: 'chrome-extension://test-extension/popup.html',
    };
    const send = (message, sender) => new Promise((resolve) => listener(message, sender, resolve));
    assert.deepEqual(
      await send({ type: 'passmesh:request-fill', targetId: randomUUID(), fields: ['username'] }, pageSender),
      { accepted: true },
    );
    const pending = await send({ type: 'passmesh:get-pending' }, popupSender);
    const auth = send({ type: 'passmesh:authorize', requestId: pending.requestId, entryId: 'entry-one' }, popupSender);
    await starts[0].promise;
    assert.deepEqual(
      await send({ type: 'passmesh:request-fill', targetId: randomUUID(), fields: ['username'] }, pageSender),
      { accepted: true },
    );
    releases[0]({ username: 'synthetic-user' });
    assert.deepEqual(await auth, { ok: false, reason: 'request-expired' });
    assert.equal(tabsMessages.length, 0);

    const pending2 = await send({ type: 'passmesh:get-pending' }, popupSender);
    const auth2 = send(
      { type: 'passmesh:authorize', requestId: pending2.requestId, entryId: 'entry-one' },
      popupSender,
    );
    await starts[1].promise;
    broker.invalidatePendingAuthorization();
    releases[1]({ username: 'synthetic-user' });
    assert.deepEqual(await auth2, { ok: false, reason: 'request-expired' });
    assert.equal(tabsMessages.length, 0);
  } finally {
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

test('broker rejects provider values outside the fields requested by the user', async () => {
  const savedChrome = globalThis.chrome;
  let listener;
  globalThis.chrome = {
    runtime: {
      id: 'test-extension',
      getURL: () => 'chrome-extension://test-extension/',
      onMessage: {
        addListener: (value) => {
          listener = value;
        },
      },
    },
    permissions: { contains: async () => true },
    action: { openPopup: async () => undefined },
    tabs: { sendMessage: async () => assert.fail('unexpected fill message') },
  };
  try {
    const broker = await load('../src/background/broker.ts');
    const provider = {
      availability: () => ({ username: true, password: true, totp: false }),
      candidates: () => [{ entryId: 'entry-one', label: 'example/login' }],
      allEntries: () => [{ entryId: 'entry-one', label: 'example/login' }],
      resolve: async () => ({ username: 'synthetic-user', password: 'synthetic-password' }),
    };
    broker.startBroker({ provider, fields: ['username', 'password', 'totp'] });
    const pageSender = {
      id: 'test-extension',
      tab: { id: 1, windowId: 1, url: 'https://example.test/login' },
      frameId: 0,
      documentId: 'doc-1',
      origin: 'https://example.test',
      documentLifecycle: 'active',
    };
    const popupSender = {
      id: 'test-extension',
      origin: 'null',
      url: 'chrome-extension://test-extension/popup.html',
    };
    const send = (message, sender) => new Promise((resolve) => listener(message, sender, resolve));
    assert.deepEqual(
      await send({ type: 'passmesh:request-fill', targetId: randomUUID(), fields: ['username'] }, pageSender),
      { accepted: true },
    );
    const pending = await send({ type: 'passmesh:get-pending' }, popupSender);
    const result = await send(
      { type: 'passmesh:authorize', requestId: pending.requestId, entryId: 'entry-one' },
      popupSender,
    );
    assert.deepEqual(result, { ok: false, reason: 'entry-not-allowed' });
  } finally {
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

async function createProviderFixture() {
  const { OriginMappingStore } = await load('../src/background/origin-mappings.ts');
  const { PassmeshCredentialProvider } = await load('../src/background/passmesh-provider.ts');
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const otherId = '123e4567-e89b-42d3-a456-426614174001';
  const catalog = {
    schema: 1,
    kind: 'catalog',
    device_id: id,
    generation: 1,
    issued_at: '2026-12-17T00:00:00Z',
    entries: [
      { id, path: 'example/login', sha256: 'a'.repeat(64), fields: ['username', 'password'] },
      { id: otherId, path: 'example/backup', sha256: 'b'.repeat(64), fields: ['password'] },
    ],
  };
  const store = new OriginMappingStore();
  await store.set('https://example.test', id, 'example/login');
  await store.set('https://example.test', otherId, 'example/backup');
  await assert.rejects(store.set('https://sub.example.test/path', id, 'example/login'));
  let reads = 0;
  const reader = {
    syncedCatalog: () => catalog,
    readEntry: async (entryId) => {
      reads++;
      return entryId === id
        ? {
            schema: 1,
            kind: 'entry',
            id,
            path: 'example/login',
            fields: [
              { name: 'username', value: 'synthetic-user' },
              { name: 'password', value: 'synthetic-password' },
            ],
          }
        : null;
    },
  };
  const provider = new PassmeshCredentialProvider(reader, store);
  await provider.refresh();
  return { store, provider, reader, catalog, id, otherId, readCount: () => reads };
}

test('Passmesh provider requires an exact local origin binding and verified catalog entry', async () => {
  const savedChrome = globalThis.chrome;
  const data = new Map();
  globalThis.chrome = {
    storage: {
      local: {
        get: async (key) => ({ [key]: data.get(key) }),
        set: async (record) => {
          for (const [key, value] of Object.entries(record)) data.set(key, value);
        },
      },
      session: { setAccessLevel: async () => {} },
    },
  };
  try {
    const { store, provider, reader, catalog, id, otherId, readCount } = await createProviderFixture();
    assert.deepEqual(provider.candidates('https://example.test'), [
      { entryId: id, label: 'example/login' },
      { entryId: otherId, label: 'example/backup' },
    ]);
    assert.deepEqual(provider.candidates('https://sub.example.test'), []);
    assert.deepEqual(provider.availability('https://example.test'), { username: true, password: true, totp: false });
    assert.deepEqual(await provider.resolve(id, 'https://example.test', ['username']), { username: 'synthetic-user' });
    assert.equal(await provider.resolve(id, 'https://other.test', ['username']), null);
    assert.equal(readCount(), 1);

    catalog.entries[0].path = 'example/renamed';
    await provider.refresh();
    assert.deepEqual(provider.candidates('https://example.test'), [{ entryId: otherId, label: 'example/backup' }]);
    assert.deepEqual(
      (await store.list()).map(({ entryId }) => entryId),
      [otherId],
    );

    await store.set('https://example.test', id, 'example/renamed');
    await provider.refresh();
    let markReadStarted;
    const readStarted = new Promise((resolve) => {
      markReadStarted = resolve;
    });
    let releaseRead;
    reader.readEntry = async () => {
      markReadStarted();
      return new Promise((resolve) => {
        releaseRead = resolve;
      });
    };
    const pending = provider.resolve(id, 'https://example.test', ['username']);
    await readStarted;
    await store.remove('https://example.test', id);
    releaseRead({
      schema: 1,
      kind: 'entry',
      id,
      path: 'example/renamed',
      fields: [{ name: 'username', value: 'synthetic-user' }],
    });
    assert.equal(await pending, null);
  } finally {
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});
