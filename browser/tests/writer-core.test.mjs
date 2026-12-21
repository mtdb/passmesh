import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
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

test('writer catalog outcomes reject invalid and excessive records', async () => {
  const { parseCatalog } = await load('../src/core/format.ts');
  const catalogUrl = new URL('../../testdata/format/valid/catalog.json', import.meta.url);
  const deviceId = 'ee7be2cf-675b-4430-a0b6-5ca5f85e6ac7';
  const writer = JSON.parse(await readFile(catalogUrl, 'utf8'));
  writer.access = 'write';
  writer.proposals_through = 7;
  writer.proposal_outcomes = [
    { seq: 6, status: 'conflict' },
    { seq: 7, status: 'applied' },
  ];
  const parsed = parseCatalog(new TextEncoder().encode(JSON.stringify(writer)), deviceId);
  assert.deepEqual(parsed.proposal_outcomes, writer.proposal_outcomes);
  const invalidOutcomes = [
    [{ seq: 8, status: 'applied' }],
    [
      { seq: 7, status: 'conflict' },
      { seq: 7, status: 'rejected' },
    ],
    [{ seq: 7, status: 'unknown' }],
    Array.from({ length: 101 }, (_, index) => ({ seq: index + 1, status: 'applied' })),
  ];
  for (const proposal_outcomes of invalidOutcomes) {
    assert.throws(() =>
      parseCatalog(new TextEncoder().encode(JSON.stringify({ ...writer, proposal_outcomes })), deviceId),
    );
  }
});

test('proposal fixtures accept supported operations and reject invalid forms', async () => {
  const { parseProposal } = await load('../src/core/format.ts');
  const valid = new URL('../../testdata/format/valid/', import.meta.url);
  const invalid = new URL('../../testdata/format/invalid/', import.meta.url);
  for (const name of ['proposal-create.json', 'proposal-update.json', 'proposal-delete.json']) {
    assert.equal(parseProposal(new Uint8Array(await readFile(new URL(name, valid)))).kind, 'proposal');
  }
  for (const name of (await readdir(invalid)).filter((item) => item.startsWith('proposal-'))) {
    await assert.rejects(async () => parseProposal(new Uint8Array(await readFile(new URL(name, invalid)))));
  }
});

test('proposal message keys allow only an optional passphrase', async () => {
  const { hasRouteKeys } = await load('../src/background/route-keys.ts');
  const required = ['path', 'fields'];
  const optional = ['passphrase'];
  assert.equal(hasRouteKeys({ type: 'create', path: 'test/item', fields: [] }, required, optional), true);
  assert.equal(
    hasRouteKeys({ type: 'create', path: 'test/item', fields: [], passphrase: null }, required, optional),
    true,
  );
  assert.equal(
    hasRouteKeys({ type: 'create', path: 'test/item', fields: [], token: 'bad' }, required, optional),
    false,
  );
});

test('proposal routes ignore web senders and fail closed without verified access', async () => {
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
      fields: [{ name: 'password', value: 'sample' }],
    };
    assert.equal(await handler(proposal, { id: 'other-extension', url: 'https://example.test/' }), undefined);
    const sender = { id: 'synthetic-extension', url: 'chrome-extension://synthetic-extension/popup.html' };
    assert.deepEqual(await handler(proposal, sender), { ok: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

test('pending proposal state keeps metadata encrypted and records outcomes', async () => {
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
    const state = await buildProposalState(dir, values);
    await assertProposalState(state, values);
  } finally {
    await rm(dir, { recursive: true, force: true });
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

test('GitHub inbox writer creates and fast-forwards only the device branch', async () => {
  const { GitHubReader, parseRepository } = await load('../src/core/github.ts');
  const state = { requests: [], branchExists: false, rejectPublish: false };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = githubWriterMock(state);
  try {
    const reader = new GitHubReader(parseRepository('acme/vault'), 'synthetic-token');
    await reader.pushProposal(deviceId, proposalId, new Uint8Array([1, 2, 3]));
    await reader.pushProposal(deviceId, proposalId, new Uint8Array([4, 5, 6]));
    assertWriterBranchUpdates(state.requests);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GitHub inbox writer reports a rejected ref update', async () => {
  const { GitHubError, GitHubReader, parseRepository } = await load('../src/core/github.ts');
  const state = { requests: [], branchExists: false, rejectPublish: true };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = githubWriterMock(state);
  try {
    const reader = new GitHubReader(parseRepository('acme/vault'), 'synthetic-token');
    await assert.rejects(
      reader.pushProposal(deviceId, proposalId, new Uint8Array([1])),
      (error) => error instanceof GitHubError && error.code === 'http',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

const deviceId = '123e4567-e89b-42d3-a456-426614174000';
const proposalId = '123e4567-e89b-42d3-a456-426614174001';

function githubWriterMock(state) {
  return async (input, init) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : null;
    state.requests.push({ url, init, body });
    if (url.pathname.endsWith(`/git/refs/heads/inbox/${deviceId}`)) return inboxRefResponse(state);
    if (url.pathname.endsWith('/git/commits/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'))
      return Response.json({ tree: { sha: 'b'.repeat(40) } });
    if (url.pathname.endsWith('/git/blobs')) return Response.json({ sha: 'c'.repeat(40) });
    if (url.pathname.endsWith('/git/trees')) return Response.json({ sha: 'd'.repeat(40) });
    if (url.pathname.endsWith('/git/commits')) return Response.json({ sha: 'e'.repeat(40) });
    if (url.pathname.endsWith('/git/refs')) return publishRefResponse(state, init);
    return new Response('', { status: 404 });
  };
}

function inboxRefResponse(state) {
  if (!state.branchExists) return new Response('', { status: 404 });
  return Response.json({ object: { type: 'commit', sha: 'a'.repeat(40) } });
}

function publishRefResponse(state, init) {
  if (state.rejectPublish) return new Response('', { status: 422 });
  if (init.method === 'POST') state.branchExists = true;
  return Response.json({ ok: true });
}

function assertWriterBranchUpdates(requests) {
  const create = requests.find(({ url }) => url.pathname.endsWith('/git/refs'));
  assert.equal(create.body.ref, `refs/heads/inbox/${deviceId}`);
  const updates = requests.filter(
    ({ url, init }) => url.pathname.endsWith(`/git/refs/heads/inbox/${deviceId}`) && init.method === 'PATCH',
  );
  assert.equal(updates.length, 1);
  assert.equal(updates[0].body.force, false);
  assert.equal(updates[0].url.origin, 'https://api.github.com');
  assert.ok(requests.some(({ body }) => body?.tree?.some((entry) => entry.path === `proposals/${proposalId}.pgp`)));
}

async function buildProposalState(dir, values) {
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
  const outfile = join(dir, 'proposal-state.mjs');
  await build({
    entryPoints: [new URL('../src/background/proposal-state.ts', import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['openpgp'],
    outfile,
  });
  return import(`${pathToFileURL(outfile).href}?test=${Date.now()}`);
}

test('pending proposal state serializes concurrent changes and caps waiting proposals', async () => {
  const savedChrome = globalThis.chrome;
  const values = new Map();
  // Storage that yields between every read and write, so unserialized
  // read-modify-write cycles would interleave.
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
  globalThis.chrome = {
    storage: {
      local: {
        get: async (key) => {
          await tick();
          return { [key]: values.get(key) };
        },
        set: async (items) => {
          await tick();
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
    const state = await buildProposalState(dir, values);
    const seqs = await Promise.all([1, 2, 3, 4, 5].map(() => state.reserveProposalSequence()));
    assert.deepEqual(
      [...seqs].sort((a, b) => a - b),
      [1, 2, 3, 4, 5],
    );
    const pending = (seq) => ({
      proposalId: randomUUID(),
      op: 'create',
      entryId: randomUUID(),
      path: 'synthetic/entry',
      seq,
    });
    const first = pending(1);
    await state.addPendingProposal(first);
    const added = [pending(2), pending(3), pending(4)];
    const [resolved] = await Promise.all([
      state.resolvePendingProposals(1),
      ...added.map((item) => state.addPendingProposal(item)),
    ]);
    assert.deepEqual(resolved, [first]);
    const kept = (await state.pendingProposals()).map((item) => item.seq).sort((a, b) => a - b);
    assert.deepEqual(kept, [2, 3, 4]);
    assert.equal(await state.canAddProposal(0), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

test('pending proposal state refuses a proposal beyond the master limit', async () => {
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
    const state = await buildProposalState(dir, values);
    for (let seq = 1; seq <= state.MAX_WAITING_PROPOSALS; seq++)
      await state.addPendingProposal({ proposalId: randomUUID(), op: 'create', entryId: randomUUID(), path: 'p', seq });
    assert.equal(await state.canAddProposal(0), false);
    assert.equal(await state.canAddProposal(1), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
    if (savedChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = savedChrome;
  }
});

async function assertProposalState(state, values) {
  assert.equal(await state.reserveProposalSequence(), 1);
  assert.equal(await state.reserveProposalSequence(), 2);
  const pending = { proposalId: randomUUID(), op: 'create', entryId: randomUUID(), path: 'synthetic/entry', seq: 1 };
  await state.addPendingProposal(pending);
  const stored = values.get('passmesh.pending-proposals.v1');
  assert.equal(typeof stored, 'string');
  assert.equal(stored.includes('synthetic/entry'), false);
  assert.equal(await state.linkPendingCreate(pending.entryId, 'https://alpha.example'), true);
  assert.equal(values.get('passmesh.pending-proposals.v1').includes('https://alpha.example'), false);
  const linked = { ...pending, linkedOrigin: 'https://alpha.example' };
  assert.deepEqual(await state.pendingProposals(), [linked]);
  assert.deepEqual(await state.resolvePendingProposals(1), [linked]);
  assert.deepEqual(
    [
      state.proposalResolution(1, 1, [{ seq: 1, status: 'applied' }]),
      state.proposalResolution(2, 2, [{ seq: 2, status: 'conflict' }]),
      state.proposalResolution(3, 3, [{ seq: 3, status: 'rejected' }]),
      state.proposalResolution(4, 4, []),
      state.proposalResolution(5, 4, []),
    ],
    ['applied', 'not-applied', 'not-applied', 'unknown', 'pending'],
  );
  await state.setProposalNotice('unknown');
  assert.equal(await state.takeProposalNotice(), 'unknown');
  await state.setProposalNotice('not-applied');
  assert.equal(await state.takeProposalNotice(), 'not-applied');
}
