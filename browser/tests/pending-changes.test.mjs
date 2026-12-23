// B-P1 to B-P12 of browser/docs/acceptance-tests.md, against the real worker
// modules with an in-memory GitHub and a synthetic master.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import * as openpgp from 'openpgp';
import {
  Browser,
  buildWorker,
  login,
  ORIGIN,
  PASSPHRASE,
  PENDING_KEY,
  seal,
  stopAt,
} from './support/writer-worker.mjs';

const EXISTING = 'synthetic/existing';
const NEW = 'synthetic/new';
const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch };
let worker;

before(async () => {
  worker = await buildWorker();
});
after(async () => {
  await worker.remove();
  globalThis.fetch = saved.fetch;
  if (saved.chrome === undefined) delete globalThis.chrome;
  else globalThis.chrome = saved.chrome;
});

const open = (entries = { [EXISTING]: 'approved-password' }) => Browser.create(worker, { entries });
const publishes = (browser) => browser.vault.requests.filter((item) => /^(POST|PATCH) \/git\/refs/.test(item)).length;
const unavailable = () => new Response('', { status: 503 });

test('B-P1: a local version is readable with SK, also after a restart, and not with CK', async () => {
  const browser = await open();
  const created = await browser.create(NEW, 'new-password');
  assert.deepEqual({ ok: created.ok, state: created.state }, { ok: true, state: 'waiting' });
  const updated = await browser.update(EXISTING, 'updated-password');
  assert.equal(updated.ok, true);
  await browser.send('lock');
  await browser.start();
  assert.equal(await browser.localPassword(created.proposalId), 'new-password');
  assert.equal(await browser.localPassword(updated.proposalId), 'updated-password');

  await browser.send('lock');
  const locked = await browser.send('read-local-field', {
    proposalId: created.proposalId,
    fieldName: 'password',
    passphrase: null,
  });
  assert.equal(locked, null);
  const copy = Buffer.from(browser.local.get(browser.copyKeys(created.proposalId).local), 'base64');
  await assert.rejects(browser.api.crypto.openLocal(new Uint8Array(copy), browser.keys.ck));
  assert.equal((await browser.api.crypto.openLocal(new Uint8Array(copy), browser.keys.sk)).entry.path, NEW);
});

test('B-P2: an altered, moved or differently signed local copy is rejected', async () => {
  const browser = await open();
  const first = await browser.create(NEW, 'first-password');
  const second = await browser.create(`${NEW}-2`, 'second-password');
  const key = browser.copyKeys(first.proposalId).local;
  const original = browser.local.get(key);
  const { sk, ck, master, other } = browser.keys;
  const proposal = await browser.api.crypto.openLocal(new Uint8Array(Buffer.from(original, 'base64')), sk);
  const store = (bytes) => browser.local.set(key, Buffer.from(bytes).toString('base64'));

  store(await seal(proposal, [sk], sk));
  assert.equal(await browser.localPassword(first.proposalId), 'first-password', 'a copy as this device makes it');
  const altered = Buffer.from(original, 'base64');
  altered[altered.length - 30] ^= 1;
  const rejected = {
    altered,
    moved: Buffer.from(browser.local.get(browser.copyKeys(second.proposalId).local), 'base64'),
    'signed by the master': await seal(proposal, [master], sk),
    'signed by CK': await seal(proposal, [ck], sk),
    'signed by another device': await seal(proposal, [other], sk),
    'signed twice': await seal(proposal, [sk, master], sk),
    'signed twice by SK': await seal(proposal, [sk, sk], sk),
    unsigned: await seal(proposal, [], sk),
    'with another base': await seal({ ...proposal, op: 'update', base_sha256: 'a'.repeat(64) }, [sk], sk),
    'with another sequence': await seal({ ...proposal, seq: proposal.seq + 9 }, [sk], sk),
    'of another device': await seal({ ...proposal, device_id: randomUUID() }, [sk], sk),
    'with another path': await seal({ ...proposal, entry: { ...proposal.entry, path: 'other' } }, [sk], sk),
  };
  for (const [name, bytes] of Object.entries(rejected)) {
    store(bytes);
    assert.equal(await browser.localPassword(first.proposalId), null, name);
    const edit = await browser.send('read-local-for-edit', { proposalId: first.proposalId, passphrase: PASSPHRASE });
    assert.deepEqual(edit, { ok: false }, name);
  }
});

test('B-P3: a repository file signed by the device is rejected and never replaced by the local version', async () => {
  const browser = await open();
  const { vault, ids, keys } = browser;
  const id = ids[EXISTING];
  await browser.api.originMappings.set(ORIGIN, id, EXISTING);
  const change = await browser.update(EXISTING, 'local-password');
  const entry = { schema: 1, kind: 'entry', id, path: EXISTING, fields: login('forged-password') };
  const read = () => browser.send('read-field', { entryId: id, fieldName: 'password', passphrase: PASSPHRASE });
  assert.equal((await read()).value, 'approved-password', 'the approved source stays the approved source');
  for (const signer of [keys.sk, keys.ck]) {
    vault.files.set(`entries/${id}.pgp`, await seal(entry, [signer], keys.sk));
    assert.equal(await read(), null);
    // The local copy itself is not an approved entry either.
    const local = Buffer.from(browser.local.get(browser.copyKeys(change.proposalId).local), 'base64');
    vault.files.set(`entries/${id}.pgp`, new Uint8Array(local));
    assert.equal(await read(), null);
  }
  const { decryptVerified } = browser.api.crypto;
  await assert.rejects(decryptVerified(await seal(entry, [keys.sk], keys.sk), keys.sk, keys.master.toPublic()));

  // Discarded or not, a failed approved read fills nothing.
  await browser.send('sync');
  vault.outcomes = [];
  await vault.process('conflict');
  await browser.send('sync');
  vault.files.set(`entries/${id}.pgp`, await seal(entry, [keys.sk], keys.sk));
  assert.equal(await browser.provider.resolve(id, ORIGIN, ['password'], PASSPHRASE), null);
});

test('B-P4: a stop before the save publishes and keeps nothing', async () => {
  const browser = await open();
  const reached = stopAt(browser, 'beforeWrite', (keys) => keys.includes(PENDING_KEY));
  void browser.create(NEW, 'new-password');
  await reached;
  await browser.start();
  assert.deepEqual(await browser.changes(), []);
  assert.deepEqual(browser.copies(), []);
  assert.equal(publishes(browser), 0);
});

for (const [when, stop, arrived] of [
  ['before the push', (browser) => stopAt(browser, 'beforeRequest', (_method, path) => path === '/git/blobs'), false],
  ['before the final request', (browser) => stopAt(browser, 'publish'), false],
  [
    'after the push',
    (browser) =>
      new Promise((resolve) => {
        browser.hooks.publish = (apply) => {
          apply();
          resolve();
          return new Promise(() => {});
        };
      }),
    true,
  ],
  [
    'before the final save',
    (browser) => stopAt(browser, 'beforeWrite', (keys) => keys.includes(PENDING_KEY) && publishes(browser) > 0),
    true,
  ],
]) {
  test(`B-P4: a stop ${when} reconciles, with one applied change`, async () => {
    const browser = await open();
    const reached = stop(browser);
    void browser.create(NEW, 'new-password', { origin: ORIGIN });
    await reached;
    await browser.start();
    const [change] = await browser.changes();
    assert.equal(change.state, 'sending');
    assert.equal(await browser.localPassword(change.proposalId), 'new-password');
    await browser.send('sync');
    assert.deepEqual(await browser.states(), [arrived ? 'waiting' : 'sending']);
    if (!arrived)
      assert.equal((await browser.send('resend-change', { proposalId: change.proposalId })).state, 'waiting');
    const applied = await browser.vault.process();
    assert.deepEqual(
      applied.map(({ id }) => id),
      [change.proposalId],
    );
    await browser.send('sync');
    assert.deepEqual(await browser.changes(), []);
    assert.deepEqual(browser.copies(), []);
    assert.equal([...browser.vault.entries.values()].filter(({ path }) => path === NEW).length, 1);
  });
}

test('B-P4: a change that was applied before its delivery was recorded is settled by the catalog alone', async () => {
  const browser = await open();
  browser.hooks.publish = (apply) => {
    apply();
    return unavailable();
  };
  assert.equal((await browser.create(NEW, 'new-password')).state, 'sending');
  await browser.vault.process();
  await browser.send('sync');
  assert.deepEqual(await browser.changes(), []);
});

test('B-P5: an uncertain push that arrived becomes waiting', async () => {
  for (const lost of [unavailable, () => new Response('not json'), () => Promise.reject(new TypeError('network'))]) {
    const browser = await open();
    browser.hooks.publish = (apply) => {
      apply();
      return lost();
    };
    assert.equal((await browser.create(NEW, 'new-password')).state, 'sending');
    await browser.send('sync');
    assert.deepEqual(await browser.states(), ['waiting']);
    assert.equal(browser.local.has(browser.copyKeys((await browser.changes())[0].proposalId).outgoing), false);
  }
});

test('B-P5: an uncertain push that did not arrive is sent again with the same bytes and without SK', async () => {
  const browser = await open();
  browser.hooks.publish = unavailable;
  const change = await browser.create(NEW, 'new-password');
  assert.equal(change.state, 'sending');
  await browser.send('sync');
  assert.deepEqual(await browser.states(), ['sending'], 'a proposal that is not on the branch stays unconfirmed');
  const outgoing = browser.local.get(browser.copyKeys(change.proposalId).outgoing);
  const { proposalId } = change;
  // Still refused or lost: the change is kept, because no editor holds its text.
  assert.equal((await browser.send('resend-change', { proposalId })).state, 'sending');
  browser.hooks.publish = () => new Response('', { status: 422 });
  assert.deepEqual(await browser.send('resend-change', { proposalId }), { ok: false, reason: 'not-sent' });
  assert.deepEqual(await browser.states(), ['sending']);

  await browser.start();
  assert.equal((await browser.send('session-state')).unlocked, false);
  assert.equal((await browser.send('resend-change', { proposalId })).state, 'waiting');
  assert.deepEqual([...browser.vault.inbox.keys()], [`proposals/${proposalId}.pgp`]);
  assert.equal(Buffer.from(browser.vault.inbox.get(`proposals/${proposalId}.pgp`)).toString('base64'), outgoing);
  assert.equal(browser.local.has(browser.copyKeys(proposalId).outgoing), false);
  const before = publishes(browser);
  assert.equal((await browser.send('resend-change', { proposalId })).state, 'waiting');
  assert.equal(publishes(browser), before, 'a delivered change is not pushed again');
});

test('a refused push keeps nothing, so the editor can send its text again', async () => {
  const browser = await open();
  browser.hooks.publish = () => new Response('', { status: 422 });
  assert.deepEqual(await browser.create(NEW, 'new-password'), { ok: false, reason: 'not-sent' });
  assert.deepEqual(await browser.changes(), []);
  assert.deepEqual(browser.copies(), []);
});

test('B-P6: full storage stops a submission before any request to GitHub', async () => {
  const browser = await open();
  const requests = browser.vault.requests.length;
  browser.hooks.beforeWrite = () => {
    throw new Error('QUOTA_BYTES quota exceeded');
  };
  assert.deepEqual(await browser.create(NEW, 'new-password'), { ok: false, reason: 'storage-full' });
  browser.hooks.beforeWrite = (keys) => {
    if (keys.includes(PENDING_KEY)) throw new Error('QUOTA_BYTES quota exceeded');
  };
  assert.deepEqual(await browser.create(NEW, 'new-password'), { ok: false, reason: 'storage-full' });
  assert.equal(browser.vault.requests.length, requests);
  assert.deepEqual(await browser.changes(), []);
  assert.deepEqual(browser.copies(), []);
});

test('B-P6: the copies have a total limit that the largest entry fits in, beside the largest catalog', async () => {
  const browser = await open();
  const { MAX_PENDING_BYTES } = browser.api.pending;
  const megabyte = 1024 * 1024;
  // The proposal around the value takes less than 1 KB of the 1 MiB that an entry may have.
  const largest = [{ name: 'password', value: 'x'.repeat(megabyte - 1024) }];
  const options = { fields: largest, passphrase: PASSPHRASE };
  assert.equal((await browser.send('propose-create', { path: NEW, ...options })).ok, true);
  const [change] = await browser.changes();
  const local = browser.local.get(browser.copyKeys(change.proposalId).local).length;
  assert.ok(2 * local < MAX_PENDING_BYTES, `two copies of the largest entry take ${2 * local} bytes`);
  // Only the local copy is left after the push, so another entry of this size still fits.
  assert.equal((await browser.send('propose-create', { path: `${NEW}-2`, ...options })).ok, true);
  const refused = await browser.send('propose-create', { path: `${NEW}-3`, ...options });
  assert.deepEqual(refused, { ok: false, reason: 'storage-full' });

  const { vault } = browser;
  for (let i = 0; i < 10_000; i++)
    vault.entries.set(randomUUID(), { path: `synthetic/folder-${i % 100}/entry-${i}`, fields: [] });
  const entries = [...vault.entries].map(([id, { path }]) => ({
    id,
    path,
    sha256: 'a'.repeat(64),
    fields: ['password', 'username', 'url', 'otp'],
  }));
  const catalog = await seal({ kind: 'catalog', entries }, [browser.keys.master], browser.keys.ck);
  const stored = Math.ceil(catalog.byteLength / 3) * 4;
  assert.ok(stored + MAX_PENDING_BYTES < 10 * megabyte - 2 * megabyte, `the catalog cache takes ${stored} bytes`);
});

test('B-P7: conflict, rejected and unknown changes stay until they are discarded or replaced', async () => {
  for (const [status, options, state] of [
    ['conflict', {}, 'conflict'],
    ['rejected', {}, 'rejected'],
    ['applied', { keepOutcome: false }, 'unknown'],
  ]) {
    const browser = await open();
    const change = await browser.create(NEW, 'new-password');
    await browser.vault.process(status, options);
    await browser.send('sync');
    await browser.send('sync');
    await browser.start();
    assert.deepEqual(await browser.states(), [state]);
    assert.equal(await browser.localPassword(change.proposalId), 'new-password');
    assert.deepEqual(await browser.send('discard-change', { proposalId: change.proposalId }), { ok: true });
    assert.deepEqual(await browser.changes(), []);
    assert.deepEqual(browser.copies(), []);
  }
});

test('B-P7: a waiting proposal that the master deleted without an outcome becomes unknown', async () => {
  const browser = await open();
  const change = await browser.create(NEW, 'new-password');
  assert.deepEqual(await browser.send('discard-change', { proposalId: change.proposalId }), { ok: false });
  browser.vault.inbox = null;
  // An unread inbox proves nothing.
  browser.hooks.beforeRequest = (_method, path) => {
    if (path.includes('/inbox/')) throw new TypeError('network');
  };
  assert.equal((await browser.send('sync')).ok, true);
  assert.deepEqual(await browser.states(), ['waiting']);
  browser.hooks.beforeRequest = undefined;
  await browser.send('sync');
  assert.deepEqual(await browser.states(), ['unknown']);
});

test('B-P7: a replacement hides the old change, and a refused one brings it back', async () => {
  const browser = await open();
  const first = await browser.create(NEW, 'first-password', { origin: ORIGIN });
  await browser.vault.process('rejected');
  await browser.send('sync');
  const again = { replaces: first.proposalId };
  browser.hooks.publish = () => new Response('', { status: 422 });
  assert.equal((await browser.create(NEW, 'second-password', again)).ok, false);
  assert.deepEqual(await browser.states(), ['rejected']);
  assert.equal(await browser.localPassword(first.proposalId), 'first-password');

  browser.hooks.publish = undefined;
  const second = await browser.create(NEW, 'second-password', again);
  assert.equal(second.state, 'waiting');
  const changes = await browser.changes();
  assert.deepEqual(
    changes.map(({ proposalId, origins }) => ({ proposalId, origins })),
    [{ proposalId: second.proposalId, origins: [ORIGIN] }],
    'the links are carried to the replacement',
  );
  assert.deepEqual(browser.copies(), [browser.copyKeys(second.proposalId).local]);
  // A change that is on its way cannot be replaced.
  const refused = await browser.create(`${NEW}-2`, 'third-password', { replaces: second.proposalId });
  assert.deepEqual(refused, { ok: false, reason: 'invalid' });
});

test('B-P4: a stop while a change is replaced leaves only the replacement', async () => {
  const browser = await open();
  const first = await browser.create(NEW, 'first-password');
  await browser.vault.process('rejected');
  await browser.send('sync');
  const reached = stopAt(browser, 'beforeRemove', (keys) => keys.includes(browser.copyKeys(first.proposalId).local));
  void browser.create(NEW, 'second-password', { replaces: first.proposalId });
  await reached;
  await browser.start();
  await browser.send('sync');
  const [change, ...others] = await browser.changes();
  assert.deepEqual(others, []);
  assert.equal(change.state, 'waiting');
  assert.equal(await browser.localPassword(change.proposalId), 'second-password');
  assert.deepEqual(browser.copies(), [browser.copyKeys(change.proposalId).local]);
});

test('B-P7: a reset removes the changes and their copies, also in the middle of a submission', async () => {
  const browser = await open();
  await browser.create(NEW, 'new-password');
  let release;
  const reached = new Promise((resolve) => {
    browser.hooks.publish = (apply) => {
      resolve();
      return new Promise((done) => {
        release = () => {
          apply();
          done(unavailable());
        };
      });
    };
  });
  const submission = browser.create(`${NEW}-2`, 'second-password');
  await reached;
  const queued = browser.create(`${NEW}-3`, 'third-password');
  const reset = browser.send('reset');
  release();
  assert.equal((await reset).ok, true);
  assert.equal((await submission).ok, true);
  assert.deepEqual(await queued, { ok: false, reason: 'failed' });
  assert.deepEqual([...browser.local.keys()], []);
});

test('B-P8: a second change to a pending entry is refused', async () => {
  const browser = await open();
  await browser.update(EXISTING, 'first-update');
  const refused = { ok: false, reason: 'entry-pending' };
  assert.deepEqual(await browser.update(EXISTING, 'second-update'), refused);
  const [entry] = (await browser.send('catalog')).entries;
  const deletion = { entryId: entry.id, baseSha256: entry.sha256, passphrase: PASSPHRASE };
  assert.deepEqual(await browser.send('propose-delete', deletion), refused);
  await browser.create(NEW, 'new-password');
  assert.deepEqual(await browser.create(NEW, 'other-password'), refused);
});

test('B-P8: a new change while another is unconfirmed first checks it, and is refused if it did not arrive', async () => {
  const browser = await open();
  browser.hooks.publish = unavailable;
  await browser.create(NEW, 'new-password');
  assert.deepEqual(await browser.update(EXISTING, 'update'), { ok: false, reason: 'undelivered' });
  browser.hooks.beforeRequest = () => {
    throw new TypeError('network');
  };
  assert.deepEqual(await browser.update(EXISTING, 'update'), { ok: false, reason: 'undelivered' });
  browser.hooks.beforeRequest = undefined;
  browser.hooks.publish = (apply) => {
    apply();
    return unavailable();
  };
  const [{ proposalId }] = await browser.changes();
  assert.equal((await browser.send('resend-change', { proposalId })).state, 'sending');
  browser.hooks.publish = undefined;
  assert.equal((await browser.update(EXISTING, 'update')).state, 'waiting', 'the earlier change did arrive');
  assert.deepEqual(await browser.states(), ['waiting', 'waiting']);
});

test('B-P8: collisions, a changed base and a missing approved entry are noted', async () => {
  const browser = await open({ [EXISTING]: 'one', 'synthetic/leaves': 'two' });
  const { vault, ids } = browser;
  for (const [path, id] of Object.entries(ids)) await browser.api.originMappings.set(ORIGIN, id, path);
  await browser.create(NEW, 'new-password');
  await browser.update(EXISTING, 'local-one');
  await browser.update('synthetic/leaves', 'local-two');
  const labels = () => browser.provider.candidates(ORIGIN).map(({ label, pending }) => [label, pending?.state]);
  assert.deepEqual(labels(), [
    [EXISTING, 'waiting'],
    ['synthetic/leaves', 'waiting'],
  ]);
  const seen = (await browser.send('catalog')).entries.find(({ id }) => id === ids[EXISTING]).sha256;

  vault.addEntry(NEW, 'other-password');
  vault.entries.delete(ids['synthetic/leaves']);
  await vault.publish();
  await browser.send('sync');
  assert.deepEqual(
    (await browser.changes()).map(({ note }) => note),
    ['collision', 'base-changed', 'missing'],
  );
  assert.equal(
    (await browser.provider.resolve(ids[EXISTING], ORIGIN, ['password'], PASSPHRASE)).password,
    'one',
    'an update that will conflict is not filled',
  );
  assert.deepEqual(labels(), [[EXISTING, 'waiting']]);

  // An edit names the version the user saw, not the one a sync brought meanwhile.
  await vault.process('conflict');
  await browser.send('sync');
  const conflicting = await browser.update(EXISTING, 'again', { baseSha256: seen });
  assert.equal(conflicting.ok, true);
  const proposal = await vault.openProposal(vault.inbox.get(`proposals/${conflicting.proposalId}.pgp`));
  assert.equal(proposal.base_sha256, seen);
});

test('B-P9: a pending create fills only on its linked origins, and stops when it is not applied', async () => {
  const browser = await open();
  const { entryId } = await browser.create(NEW, 'new-password', { origin: ORIGIN });
  const fill = (origin) => browser.provider.resolve(entryId, origin, ['username', 'password'], PASSPHRASE);
  assert.deepEqual(await fill(ORIGIN), { username: 'synthetic-user', password: 'new-password' });
  for (const origin of ['https://beta.example', 'http://alpha.example', 'https://sub.alpha.example', `${ORIGIN}:444`])
    assert.equal(await fill(origin), null, origin);
  assert.deepEqual(browser.provider.candidates(ORIGIN), [
    { entryId, label: NEW, pending: { op: 'create', state: 'waiting' } },
  ]);

  const link = { origin: 'https://beta.example', entryId };
  assert.deepEqual(await browser.send('set-origin-mapping', link), { ok: true });
  assert.equal((await fill(link.origin)).password, 'new-password');
  assert.deepEqual(await browser.send('remove-origin-mapping', { ...link, origin: ORIGIN }), { ok: true });
  assert.equal(await fill(ORIGIN), null);

  await browser.vault.process('rejected');
  await browser.send('sync');
  assert.equal(await fill(link.origin), null);
  assert.deepEqual((await browser.changes())[0].origins, [link.origin]);
  assert.deepEqual(
    browser.provider.allEntries().map(({ label }) => label),
    [EXISTING],
  );
});

test('B-P9: the links survive a stop while the create is being applied', async () => {
  const browser = await open();
  const { entryId } = await browser.create(NEW, 'new-password', { origin: ORIGIN });
  await browser.vault.process();
  const mappingsKey = browser.api.LOCAL_KEYS.originMappings;
  const reached = stopAt(
    browser,
    'beforeWrite',
    (keys) => keys.includes(PENDING_KEY) && browser.local.has(mappingsKey),
  );
  void browser.send('sync');
  await reached;
  assert.equal(browser.local.has(mappingsKey), true, 'the link is saved before the record is deleted');
  await browser.start();
  assert.deepEqual(await browser.changes(), []);
  const { mappings } = await browser.send('origin-mappings');
  assert.deepEqual(
    mappings.map(({ origin, entryId: id }) => [origin, id]),
    [[ORIGIN, entryId]],
  );
  const filled = await browser.provider.resolve(entryId, ORIGIN, ['password'], PASSPHRASE);
  assert.deepEqual(filled, { password: 'new-password' });
});

test('B-P10: a fill that was requested before the pending changes changed fails', async () => {
  const browser = await open();
  const id = browser.ids[EXISTING];
  await browser.api.originMappings.set(ORIGIN, id, EXISTING);
  await browser.send('sync');
  await browser.unlock();
  // The approved read waits for GitHub while an update is saved.
  let release;
  const reading = new Promise((resolve) => {
    browser.hooks.beforeRequest = (_method, path) => {
      if (!path.startsWith('/contents/entries/')) return undefined;
      resolve();
      return new Promise((done) => {
        release = done;
      });
    };
  });
  const fill = browser.provider.resolve(id, ORIGIN, ['password']);
  await reading;
  browser.hooks.beforeRequest = undefined;
  assert.equal((await browser.update(EXISTING, 'local-password')).ok, true);
  release();
  assert.equal(await fill, null);
  assert.deepEqual(await browser.provider.resolve(id, ORIGIN, ['password'], PASSPHRASE), {
    password: 'local-password',
  });
});

test('an unlock keeps a pending fill, and a lock ends it', async () => {
  const browser = await open();
  const id = browser.ids[EXISTING];
  await browser.api.originMappings.set(ORIGIN, id, EXISTING);
  await browser.send('sync');
  const fills = [];
  let listener;
  Object.assign(chrome, {
    permissions: { contains: async () => true },
    action: { openPopup: async () => {} },
    tabs: {
      sendMessage: async (_tab, message) => {
        fills.push(message.values);
        return { ok: true, filled: ['password'], skipped: 0 };
      },
    },
  });
  chrome.runtime.onMessage = {
    addListener: (value) => {
      listener = value;
    },
  };
  browser.api.startBroker({ provider: browser.provider, extra: browser.handler });
  const popup = { id: 'synthetic', origin: 'null', url: 'chrome-extension://synthetic/popup.html' };
  const page = { id: 'synthetic', tab: { id: 1, url: ORIGIN }, frameId: 0, documentId: 'page', origin: ORIGIN };
  const send = (message, sender = popup) => new Promise((resolve) => listener(message, sender, resolve));
  const request = () => send({ type: 'passmesh:request-fill', targetId: randomUUID(), fields: ['password'] }, page);

  await request();
  const { requestId } = await send({ type: 'passmesh:get-pending' });
  assert.deepEqual(await send({ type: 'passmesh:unlock', passphrase: PASSPHRASE }), { ok: true });
  const authorize = { type: 'passmesh:authorize', requestId, entryId: id };
  assert.equal(await send(authorize, page), null, 'only the popup can authorize');
  assert.equal((await send(authorize)).ok, true);
  assert.deepEqual(fills, [{ password: 'approved-password' }]);

  await request();
  await send({ type: 'passmesh:lock' });
  assert.equal(await send({ type: 'passmesh:get-pending' }), null);
});

test('a one-time code is read with the time when it expires, and other values without one', async () => {
  const browser = await open();
  const seed = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const fields = [...login('new-password'), { name: 'otp', value: seed }];
  const { proposalId } = await browser.send('propose-create', { path: NEW, fields, passphrase: PASSPHRASE });
  const read = (fieldName) => browser.send('read-local-field', { proposalId, fieldName, passphrase: PASSPHRASE });
  const before = Date.now();
  const code = await read('otp');
  assert.match(code.value, /^[0-9]{6}$/);
  assert.equal(code.expiresAt % 30_000, 0);
  assert.ok(code.expiresAt > before && code.expiresAt <= Date.now() + 30_000);
  assert.deepEqual(await read('password'), { name: 'password', value: 'new-password' });
});

test('a delete that is waiting still fills the approved entry', async () => {
  const browser = await open();
  const [entry] = (await browser.send('catalog')).entries;
  await browser.api.originMappings.set(ORIGIN, entry.id, EXISTING);
  const deletion = { entryId: entry.id, baseSha256: entry.sha256, passphrase: PASSPHRASE };
  const { proposalId } = await browser.send('propose-delete', deletion);
  assert.deepEqual(browser.provider.candidates(ORIGIN), [
    { entryId: entry.id, label: EXISTING, pending: { op: 'delete', state: 'waiting' } },
  ]);
  const filled = await browser.provider.resolve(entry.id, ORIGIN, ['password'], PASSPHRASE);
  assert.deepEqual(filled, { password: 'approved-password' });
  assert.deepEqual(browser.copies(), [], 'a delete has no text to keep');
  assert.equal(await browser.localPassword(proposalId), null);
});

test('B-P11: pages and content scripts cannot list, read, resend or discard changes', async () => {
  const browser = await open();
  browser.hooks.publish = unavailable;
  const { proposalId } = await browser.create(NEW, 'new-password');
  const senders = [
    { id: 'synthetic', url: 'https://alpha.example/', tab: { id: 1 } },
    { id: 'other', url: 'chrome-extension://synthetic/popup.html' },
    { id: 'synthetic', url: 'chrome-extension://synthetic/other.html' },
    { id: 'synthetic' },
  ];
  const messages = [
    ['proposal-state', {}],
    ['catalog', {}],
    ['read-local-field', { proposalId, fieldName: 'password', passphrase: PASSPHRASE }],
    ['read-local-for-edit', { proposalId, passphrase: PASSPHRASE }],
    ['resend-change', { proposalId }],
    ['discard-change', { proposalId }],
  ];
  for (const sender of senders)
    for (const [type, message] of messages) assert.equal(await browser.send(type, message, sender), undefined, type);
  // A trusted page must name one source, and nothing else.
  const both = { proposalId, entryId: randomUUID(), fieldName: 'password', passphrase: PASSPHRASE };
  assert.equal(await browser.send('read-local-field', both), undefined);
  assert.deepEqual(await browser.states(), ['sending']);
  assert.deepEqual(browser.provider.candidates(ORIGIN), []);
});

test('B-P12: names and values are stored only encrypted, and errors do not contain them', async () => {
  const browser = await open();
  browser.hooks.publish = unavailable;
  await browser.create(NEW, 'new-password', { origin: ORIGIN });
  const stored = JSON.stringify([...browser.local, ...browser.session]);
  for (const text of ['new-password', 'synthetic-user', NEW, ORIGIN, PASSPHRASE]) {
    assert.equal(stored.includes(text), false, text);
    assert.equal(stored.includes(Buffer.from(text).toString('base64').slice(0, -4)), false, text);
  }
  const invalid = await browser.send('propose-create', {
    path: NEW,
    fields: [...login('repeated-password'), ...login('repeated-password')],
    passphrase: PASSPHRASE,
  });
  assert.equal(JSON.stringify(invalid).includes('repeated-password'), false);
  assert.equal(invalid.ok, false);
});

test('B-P12: a record from before local copies still loads and resolves', async () => {
  const browser = await open();
  const { vault, keys } = browser;
  const entryId = randomUUID();
  const record = { proposalId: randomUUID(), op: 'create', entryId, path: NEW, seq: 1, linkedOrigin: ORIGIN };
  const message = await openpgp.createMessage({ text: JSON.stringify([record]) });
  const stored = await openpgp.encrypt({ message, encryptionKeys: keys.ck.toPublic(), format: 'armored' });
  browser.local.set(PENDING_KEY, stored);
  await browser.start();
  const [change] = await browser.changes();
  assert.deepEqual(
    { state: change.state, hasLocal: change.hasLocal, fields: change.fields, origins: change.origins },
    { state: 'waiting', hasLocal: false, fields: [], origins: [ORIGIN] },
  );
  assert.equal(await browser.localPassword(change.proposalId), null);
  assert.deepEqual(browser.provider.candidates(ORIGIN), [], 'it has no content to fill');

  vault.entries.set(entryId, { path: NEW, fields: login('new-password') });
  vault.through = 1;
  vault.outcomes = [{ seq: 1, status: 'applied' }];
  await vault.publish();
  await browser.send('sync');
  assert.deepEqual(await browser.changes(), []);
  assert.deepEqual(browser.provider.candidates(ORIGIN), [{ entryId, label: NEW }]);
});

test('unreadable pending changes do not stop the catalog, and nothing can be sent over them', async () => {
  const browser = await open();
  await browser.create(NEW, 'new-password');
  browser.local.set(PENDING_KEY, 'damaged');
  await browser.start();
  assert.equal((await browser.send('sync')).ok, true);
  const catalog = await browser.send('catalog');
  assert.equal(catalog.entries.length, 1);
  assert.equal(catalog.changes, null);
  assert.deepEqual(await browser.create(`${NEW}-2`, 'other-password'), { ok: false, reason: 'failed' });
  assert.equal(browser.local.get(PENDING_KEY), 'damaged');
});

test('changes sent at the same time get their own sequences and are all kept', async () => {
  const browser = await open();
  const results = await Promise.all([1, 2, 3].map((i) => browser.create(`${NEW}-${i}`, `password-${i}`)));
  assert.ok(results.every(({ ok }) => ok));
  const sent = await Promise.all([...browser.vault.inbox.values()].map((bytes) => browser.vault.openProposal(bytes)));
  assert.deepEqual(sent.map(({ seq }) => seq).sort(), [1, 2, 3]);
  assert.deepEqual(await browser.states(), ['waiting', 'waiting', 'waiting']);
});

test('a change beyond the number that the master accepts is refused', async () => {
  const browser = await open();
  const records = Array.from({ length: browser.api.pending.MAX_WAITING_PROPOSALS }, (_, index) => ({
    proposalId: randomUUID(),
    op: 'create',
    entryId: randomUUID(),
    path: `${NEW}-${index}`,
    seq: index + 1,
  }));
  const message = await openpgp.createMessage({ text: JSON.stringify(records) });
  const encryptionKeys = browser.keys.ck.toPublic();
  browser.local.set(PENDING_KEY, await openpgp.encrypt({ message, encryptionKeys, format: 'armored' }));
  await browser.start();
  assert.deepEqual(await browser.create(NEW, 'new-password'), { ok: false, reason: 'too-many-pending' });
});

test('a wrong passphrase saves and sends nothing', async () => {
  const browser = await open();
  const refused = await browser.create(NEW, 'new-password', { passphrase: 'wrong' });
  assert.deepEqual(refused, { ok: false, reason: 'locked' });
  assert.deepEqual(browser.copies(), []);
  assert.equal(publishes(browser), 0);
});
