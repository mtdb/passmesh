import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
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

test('proposal message keys allow each declared optional key and no other', async () => {
  const { hasRouteKeys } = await load('../src/background/route-keys.ts');
  const required = ['path', 'fields'];
  const optional = ['passphrase', 'origin'];
  assert.equal(hasRouteKeys({ type: 'create', path: 'test/item', fields: [] }, required, optional), true);
  assert.equal(
    hasRouteKeys({ type: 'create', path: 'test/item', fields: [], passphrase: null }, required, optional),
    true,
  );
  assert.equal(
    hasRouteKeys({ type: 'create', path: 'test/item', fields: [], token: 'bad' }, required, optional),
    false,
  );
  assert.equal(hasRouteKeys({ type: 'create', path: 'test/item', passphrase: null }, required, optional), false);
  assert.equal(hasRouteKeys({ type: 'create', path: 'test/item', fields: [] }, required), true);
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
    const { TrustedPages, trustedPageHandler } = await import(`${pathToFileURL(bundle).href}?test=${Date.now()}`);
    const provider = { invalidate: () => {}, refresh: async () => {} };
    const handler = trustedPageHandler(new TrustedPages(provider, {}));
    const proposal = {
      type: 'passmesh:propose-create',
      path: 'synthetic/item',
      fields: [{ name: 'password', value: 'sample' }],
    };
    assert.equal(await handler(proposal, { id: 'other-extension', url: 'https://example.test/' }), undefined);
    const sender = { id: 'synthetic-extension', url: 'chrome-extension://synthetic-extension/popup.html' };
    assert.deepEqual(await handler(proposal, sender), { ok: false, reason: 'not-allowed' });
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
    assert.equal(await reader.pushProposal(deviceId, proposalId, new Uint8Array([1, 2, 3])), 'delivered');
    assert.equal(await reader.pushProposal(deviceId, secondId, new Uint8Array([4, 5, 6])), 'delivered');
    assertWriterBranchUpdates(state.requests);
    assert.deepEqual([...(await reader.heldProposals(deviceId))], [proposalId]);
    const before = state.requests.length;
    assert.equal(await reader.pushProposal(deviceId, proposalId, new Uint8Array([1, 2, 3])), 'delivered');
    assert.ok(
      state.requests.slice(before).every(({ init }) => init.method === 'GET'),
      'a proposal that the branch holds is not pushed again',
    );
    await assert.rejects(reader.heldProposals('main'));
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
    // Without a clear answer to the final request, the proposal may have been published.
    for (const answer of [new Response('', { status: 502 }), new Response('?'), Response.json({ object: {} })]) {
      state.answer = answer;
      assert.equal(await reader.pushProposal(deviceId, proposalId, new Uint8Array([1])), 'uncertain');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

const deviceId = '123e4567-e89b-42d3-a456-426614174000';
const proposalId = '123e4567-e89b-42d3-a456-426614174001';
const secondId = '123e4567-e89b-42d3-a456-426614174002';

function githubWriterMock(state) {
  return async (input, init) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : null;
    state.requests.push({ url, init, body });
    if (url.pathname.endsWith(`/git/ref/heads/inbox/${deviceId}`)) return inboxRefResponse(state);
    if (url.pathname.endsWith(`/git/refs/heads/inbox/${deviceId}`)) return publishRefResponse(state, init);
    if (url.pathname.endsWith(`/git/trees/${'b'.repeat(40)}`))
      return Response.json({ tree: [{ path: 'proposals' }, { path: `proposals/${proposalId}.pgp` }] });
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
  if (state.answer) return state.answer;
  if (state.rejectPublish) return new Response('', { status: 422 });
  if (init.method === 'POST') state.branchExists = true;
  return Response.json({ object: { type: 'commit', sha: 'e'.repeat(40) } });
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
