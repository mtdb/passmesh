// A writer's service worker in Node: the real background modules over an
// in-memory chrome.storage and GitHub, and a synthetic master that publishes
// signed catalogs. Every key and value is throwaway.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import * as openpgp from 'openpgp';

export const PASSPHRASE = 'synthetic-passphrase';
export const ORIGIN = 'https://alpha.example';
export const PENDING_KEY = 'passmesh.pending-proposals.v1';
const API = '/repos/synthetic/vault';
const PAGE = { id: 'synthetic', url: 'chrome-extension://synthetic/popup.html' };
const root = new URL('../../', import.meta.url).pathname;
const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
const sha = () => createHash('sha1').update(randomUUID()).digest('hex');

/** Never settles, like the rest of an operation whose worker Chrome stopped. */
const stopped = () => new Promise(() => {});

const EXPORTS = `
  export { LOCAL_KEYS, pendingCopyKeys } from './src/shared/storage-keys.ts';
  export * as crypto from './src/core/crypto.ts';
  export * as pending from './src/background/proposal-state.ts';
  export * as sync from './src/background/sync.ts';
  export { originMappings } from './src/background/origin-mappings.ts';
  export { PassmeshCredentialProvider } from './src/background/passmesh-provider.ts';
  export { startBroker } from './src/background/broker.ts';
  export { TrustedPages, trustedPageHandler } from './src/background/trusted-pages.ts';
`;

/** Builds the worker once per test file; every import with a new query is a fresh worker. */
export async function buildWorker() {
  const dir = await mkdtemp(join(root, 'tests', '.writer-worker-'));
  const outfile = join(dir, 'worker.mjs');
  await build({
    stdin: { contents: EXPORTS, resolveDir: root, loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['openpgp'],
    outfile,
  });
  return { url: pathToFileURL(outfile).href, remove: () => rm(dir, { recursive: true, force: true }) };
}

function generateKey(passphrase) {
  return openpgp.generateKey({
    type: 'ecc',
    curve: 'ed25519Legacy',
    userIDs: [{ name: 'passmesh' }],
    subkeys: [{ curve: 'curve25519Legacy' }],
    ...(passphrase === undefined ? {} : { passphrase }),
    format: 'object',
  });
}

let keys = null;
/** The master, the device's CK and SK, and another device, shared by all tests of a file. */
export async function testKeys() {
  keys ??= (async () => {
    const [master, ck, sk, other] = await Promise.all([1, 2, 3, 4].map(() => generateKey()));
    const locked = await openpgp.encryptKey({ privateKey: sk.privateKey, passphrase: PASSPHRASE });
    return {
      master: master.privateKey,
      ck: ck.privateKey,
      sk: sk.privateKey,
      other: other.privateKey,
      lockedSecretKey: locked.armor(),
    };
  })();
  return keys;
}

export async function seal(value, signers, recipient) {
  const message = await openpgp.createMessage({ binary: value instanceof Uint8Array ? value : encode(value) });
  return openpgp.encrypt({
    message,
    encryptionKeys: recipient.toPublic(),
    signingKeys: signers,
    format: 'binary',
  });
}

/** Chrome's storage areas. `beforeWrite` may throw, like a full quota, or never settle, like a stop. */
function storageArea(values, hooks) {
  const listed = (key) => (key === null ? [...values.keys()] : [key].flat());
  return {
    setAccessLevel: async () => {},
    get: async (key) => Object.fromEntries(listed(key).flatMap((k) => (values.has(k) ? [[k, values.get(k)]] : []))),
    set: async (items) => {
      await hooks.beforeWrite?.(Object.keys(items), items);
      for (const [key, value] of Object.entries(items)) values.set(key, structuredClone(value));
    },
    remove: async (key) => {
      await hooks.beforeRemove?.(listed(key));
      for (const item of listed(key)) values.delete(item);
    },
    clear: async () => values.clear(),
  };
}

/** The master and the repository that it and the device share. */
class Vault {
  constructor(testKeySet) {
    this.keys = testKeySet;
    this.deviceId = randomUUID();
    this.generation = 0;
    this.access = 'write';
    this.entries = new Map();
    this.through = 0;
    this.outcomes = [];
    /** The files of this device's inbox branch, or null if there is none. */
    this.inbox = null;
    this.git = { blobs: new Map(), trees: new Map(), commits: new Map(), head: null };
    this.requests = [];
  }

  /** Publishes the entries and outcomes as the next generation. */
  async publish() {
    const { master, ck, sk } = this.keys;
    this.generation++;
    this.files = new Map([['vault.json', encode({ schema: 1, master_public_key: master.toPublic().armor() })]]);
    const listed = [];
    for (const [id, { path, fields }] of this.entries) {
      const file = await seal({ schema: 1, kind: 'entry', id, path, fields }, master, sk);
      this.files.set(`entries/${id}.pgp`, file);
      const sha256 = createHash('sha256').update(file).digest('hex');
      listed.push({ id, path, sha256, fields: fields.map(({ name }) => name) });
    }
    const catalog = {
      schema: 1,
      kind: 'catalog',
      device_id: this.deviceId,
      generation: this.generation,
      issued_at: '2026-12-22T00:00:00Z',
      access: this.access,
      proposals_through: this.through,
      proposal_outcomes: this.outcomes,
      entries: listed,
    };
    this.files.set(`catalogs/${this.deviceId}.pgp`, await seal(catalog, master, ck));
    this.commit = sha();
  }

  addEntry(path, password) {
    const id = randomUUID();
    this.entries.set(id, { path, fields: login(password) });
    return id;
  }

  async openProposal(bytes) {
    const { master, sk } = this.keys;
    const { data, signatures } = await openpgp.decrypt({
      message: await openpgp.readMessage({ binaryMessage: bytes }),
      decryptionKeys: master,
      verificationKeys: sk.toPublic(),
      expectSigned: true,
    });
    await signatures[0].verified;
    return JSON.parse(data);
  }

  /** Processes the inbox as the Go master does: in order, once per sequence, then deletes the branch. */
  async process(status = 'applied', { keepOutcome = true } = {}) {
    const proposals = await Promise.all([...(this.inbox ?? new Map()).values()].map((item) => this.openProposal(item)));
    for (const { seq, op, entry } of proposals.sort((a, b) => a.seq - b.seq)) {
      if (seq <= this.through) throw new Error('the master refuses a replayed sequence');
      this.through = seq;
      if (keepOutcome) this.outcomes.push({ seq, status });
      if (status !== 'applied') continue;
      if (op === 'delete') this.entries.delete(entry.id);
      else this.entries.set(entry.id, { path: entry.path, fields: entry.fields });
    }
    await this.publish();
    this.inbox = null;
    return proposals;
  }
}

export function login(password) {
  return [
    { name: 'password', value: password },
    { name: 'username', value: 'synthetic-user' },
  ];
}

const json = (value, status = 200) => Response.json(value, { status });
const missing = () => new Response('', { status: 404 });
const commitRef = (id) => (id === null ? missing() : json({ object: { type: 'commit', sha: id } }));

/** Creates Git objects, and publishes them on the inbox branch unless `hooks.publish` answers itself. */
function writeRoutes(vault, hooks, inboxRef) {
  const { git } = vault;
  const add = (objects, value) => {
    const id = sha();
    objects.set(id, value);
    return json({ sha: id });
  };
  const publish = async (body) => {
    const apply = () => {
      git.head = body.sha;
      vault.inbox = git.trees.get(git.commits.get(body.sha));
    };
    const answer = await hooks.publish?.(apply);
    if (answer !== undefined) return answer;
    apply();
    return json({ ref: `refs/heads/${inboxRef}`, object: { type: 'commit', sha: body.sha } }, 201);
  };
  return {
    'POST /git/blobs': (body) => add(git.blobs, new Uint8Array(Buffer.from(body.content, 'base64'))),
    'POST /git/trees': (body) => {
      const changed = body.tree.map((file) => [file.path, git.blobs.get(file.sha)]);
      return add(git.trees, new Map([...(git.trees.get(body.base_tree) ?? []), ...changed]));
    },
    'POST /git/commits': (body) => add(git.commits, body.tree),
    'POST /git/refs': publish,
    [`PATCH /git/refs/heads/${inboxRef}`]: publish,
  };
}

/** Reads one Git object or one file of the vault. */
function readObject(vault, path) {
  const { trees, commits } = vault.git;
  const [, kind, id] = /^\/(git\/commits|git\/trees|contents)\/(.+)$/.exec(path) ?? [];
  const read = {
    'git/commits': [commits, (tree) => json({ tree: { sha: tree } })],
    'git/trees': [
      trees,
      (files) => json({ tree: [...files.keys()].map((name) => ({ path: name })), truncated: false }),
    ],
    contents: [vault.files, (file) => new Response(file)],
  }[kind];
  return read?.[0].has(id) ? read[1](read[0].get(id)) : missing();
}

/** GitHub's Data API for one vault. `hooks.publish` may drop the final request or its answer. */
function githubApi(vault, hooks) {
  const inboxRef = `inbox/${vault.deviceId}`;
  const routes = {
    'GET /git/ref/heads/main': () => commitRef(vault.commit),
    // The master deletes the branch, and with it the head.
    [`GET /git/ref/heads/${inboxRef}`]: () => commitRef(vault.inbox === null ? null : vault.git.head),
    ...writeRoutes(vault, hooks, inboxRef),
  };
  return async (input, { method = 'GET', body } = {}) => {
    const path = new URL(input).pathname.slice(API.length);
    vault.requests.push(`${method} ${path}`);
    await hooks.beforeRequest?.(method, path);
    const route = routes[`${method} ${path}`];
    return route === undefined ? readObject(vault, path) : route(body === undefined ? undefined : JSON.parse(body));
  };
}

/** One browser profile. `start` runs a new worker over the same storage and stops the earlier one. */
export class Browser {
  static async create(worker, { entries = {} } = {}) {
    const browser = new Browser();
    browser.worker = worker;
    browser.keys = await testKeys();
    browser.vault = new Vault(browser.keys);
    browser.ids = Object.fromEntries(
      Object.entries(entries).map(([path, password]) => [path, browser.vault.addEntry(path, password)]),
    );
    await browser.vault.publish();
    browser.local = new Map([['passmesh.enrollment.v1', browser.enrollment()]]);
    browser.session = new Map();
    await browser.start();
    await browser.send('sync');
    return browser;
  }

  enrollment() {
    const { ck, sk, master, lockedSecretKey } = this.keys;
    return {
      state: 'pending',
      repository: 'synthetic/vault',
      token: 'synthetic-token',
      deviceId: this.vault.deviceId,
      deviceName: 'synthetic writer',
      group: 'synthetic',
      access: 'write',
      catalogPublicKey: ck.toPublic().armor(),
      catalogPrivateKey: ck.armor(),
      secretPublicKey: sk.toPublic().armor(),
      secretPrivateKey: lockedSecretKey,
      requestJson: '{}',
      requestCode: 'synthetic',
      masterFingerprint: master.getFingerprint(),
    };
  }

  async start() {
    if (this.hooks) {
      // The stopped worker does nothing more, whatever it was waiting for.
      for (const name of ['beforeWrite', 'beforeRemove', 'beforeRequest', 'publish']) this.hooks[name] = stopped;
    }
    this.hooks = {};
    const alarms = { create: async () => {}, clear: async () => true, clearAll: async () => true };
    globalThis.chrome = {
      runtime: { id: 'synthetic', getURL: (path) => `chrome-extension://synthetic${path}` },
      storage: { local: storageArea(this.local, this.hooks), session: storageArea(this.session, {}) },
      alarms,
    };
    const api = githubApi(this.vault, this.hooks);
    globalThis.fetch = api;
    this.api = await import(`${this.worker.url}?worker=${randomUUID()}`);
    const { sync, pending, originMappings, PassmeshCredentialProvider, TrustedPages, trustedPageHandler } = this.api;
    const { syncedCatalog, readEntry, readLocalChange } = sync;
    const { currentPending, pendingViews } = pending;
    this.provider = new PassmeshCredentialProvider(
      { syncedCatalog, readEntry, currentPending, pendingViews, readLocalChange },
      originMappings,
    );
    const pages = new TrustedPages(this.provider, originMappings);
    this.handler = trustedPageHandler(pages);
    await pages.restore(0);
  }

  /** Sends one trusted command, as the popup does. */
  send(type, message = {}, sender = PAGE) {
    return this.handler({ type: `passmesh:${type}`, ...message }, sender);
  }

  unlock() {
    return this.send('unlock', { passphrase: PASSPHRASE });
  }

  create(path, password, options = {}) {
    return this.send('propose-create', { path, fields: login(password), passphrase: PASSPHRASE, ...options });
  }

  /** Updates the version that the catalog lists now, unless `baseSha256` says otherwise. */
  async update(path, password, options = {}) {
    const entry = (await this.send('catalog')).entries.find((item) => item.path === path);
    return this.send('propose-update', {
      entryId: entry.id,
      baseSha256: entry.sha256,
      fields: login(password),
      passphrase: PASSPHRASE,
      ...options,
    });
  }

  async changes() {
    return (await this.send('proposal-state')).changes;
  }

  async states() {
    return (await this.changes()).map(({ state }) => state);
  }

  async localPassword(proposalId) {
    const read = await this.send('read-local-field', { proposalId, fieldName: 'password', passphrase: PASSPHRASE });
    return read?.value ?? null;
  }

  copyKeys(proposalId) {
    return this.api.pendingCopyKeys(proposalId);
  }

  /** The keys of every stored copy, of any change. */
  copies() {
    return [...this.local.keys()].filter((key) => /pending-(local|outgoing)/.test(key));
  }
}

/** Resolves when `hook` is reached; from then on the worker makes no progress. */
export function stopAt(browser, hook, matches = () => true) {
  return new Promise((resolve) => {
    browser.hooks[hook] = (...args) => {
      if (!matches(...args)) return undefined;
      resolve();
      return stopped();
    };
  });
}
