import { isUuid } from '../shared/guards.js';
import { encodeBase64 } from './base64.js';
import { CIPHER_OVERHEAD, MAX_CATALOG_BYTES, MAX_ENTRY_BYTES, MAX_VAULT_BYTES } from './format.js';

declare const __PASSMESH_GITHUB_API__: string;
declare const __PASSMESH_FIXTURE__: boolean;
const API = typeof __PASSMESH_GITHUB_API__ === 'string' ? __PASSMESH_GITHUB_API__ : 'https://api.github.com';

function apiBase(): string {
  if (typeof __PASSMESH_FIXTURE__ === 'boolean' && __PASSMESH_FIXTURE__) {
    const override = (globalThis as { __passmeshGithubApi?: unknown }).__passmeshGithubApi;
    if (typeof override === 'string') return override;
  }
  return API;
}
const API_VERSION = '2022-11-28';
const GITHUB_JSON = 'application/vnd.github+json';

export type Repository = { owner: string; name: string };
/** Whether a push was confirmed. After an uncertain one, the proposal may be on the branch or not. */
export type Delivery = 'delivered' | 'uncertain';
export type SyncSnapshot = { repository: Repository; commit: string; vault: Uint8Array; catalog: Uint8Array };

export class GitHubError extends Error {
  constructor(
    readonly code:
      | 'invalid-token'
      | 'forbidden'
      | 'not-found'
      | 'rate-limited'
      | 'http'
      | 'network'
      | 'too-large'
      | 'invalid-response',
  ) {
    super(code);
    this.name = 'GitHubError';
  }
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;
const STATUS_CODES: Readonly<Record<number, GitHubError['code']>> = {
  401: 'invalid-token',
  403: 'forbidden',
  404: 'not-found',
};

function invalidRepository(): never {
  throw new GitHubError('invalid-response');
}

function isGitHubUrl(url: URL): boolean {
  if (url.protocol !== 'https:') return false;
  if (url.hostname.toLowerCase() !== 'github.com') return false;
  if (url.port) return false;
  if (url.username) return false;
  if (url.password) return false;
  if (url.search) return false;
  return url.hash === '';
}

function parseRepositoryUrl(input: string): Repository {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return invalidRepository();
  }
  if (!isGitHubUrl(url)) invalidRepository();
  const match = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.pathname);
  if (!match) invalidRepository();
  try {
    return {
      owner: decodeURIComponent(match[1] ?? ''),
      name: decodeURIComponent(match[2] ?? ''),
    };
  } catch {
    return invalidRepository();
  }
}

function parseRepositorySlug(input: string): Repository {
  const parts = input.split('/');
  if (parts.length !== 2) invalidRepository();
  const [owner, name] = parts as [string, string];
  return { owner, name };
}

function validRepository(repository: Repository): boolean {
  if (!OWNER.test(repository.owner)) return false;
  if (!REPO.test(repository.name)) return false;
  return !repository.name.includes('..');
}

export function parseRepository(input: string): Repository {
  const repository = /^https:\/\//i.test(input) ? parseRepositoryUrl(input) : parseRepositorySlug(input);
  if (!validRepository(repository)) invalidRepository();
  return repository;
}

const COMMIT = /^[0-9a-f]{40,64}$/;

/** Only the vault file, a catalog or an entry may be requested. */
function isVaultPath(path: string): boolean {
  if (path === 'vault.json') return true;
  const match = /^(?:catalogs|entries)\/([^/]+)\.pgp$/.exec(path);
  return match !== null && isUuid(match[1]);
}

function validRequestInput(url: URL, token: string): boolean {
  if (url.origin !== apiBase()) return false;
  if (!token) return false;
  return !/[\r\n]/.test(token);
}

async function fetchApi(url: URL, token: string, accept: string, method = 'GET', body?: unknown): Promise<Response> {
  try {
    return await fetch(url, {
      method,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Accept: accept,
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': API_VERSION,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new GitHubError('network');
  }
}

function isRateLimited(response: Response): boolean {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  if (response.headers.get('x-ratelimit-remaining') === '0') return true;
  return response.headers.has('retry-after');
}

function responseError(response: Response): GitHubError | null {
  if (response.ok) return null;
  if (isRateLimited(response)) return new GitHubError('rate-limited');
  const code = STATUS_CODES[response.status] ?? 'http';
  return new GitHubError(code);
}

async function readChunks(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBytes: number,
): Promise<{ chunks: Uint8Array[]; size: number }> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { chunks, size };
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new GitHubError('too-large');
    }
    chunks.push(value);
  }
}

function transportReadError(error: unknown): GitHubError {
  if (error instanceof GitHubError) return error;
  return new GitHubError('network');
}

function concatChunks(chunks: Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readBoundedResponse(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new GitHubError('too-large');
  if (!response.body) throw new GitHubError('invalid-response');
  try {
    const { chunks, size } = await readChunks(response.body.getReader(), maxBytes);
    return concatChunks(chunks, size);
  } catch (error) {
    throw transportReadError(error);
  }
}

async function request(url: URL, token: string, accept: string, maxBytes: number): Promise<Uint8Array> {
  if (!validRequestInput(url, token)) throw new GitHubError('invalid-response');
  const response = await fetchApi(url, token, accept);
  const error = responseError(response);
  if (error !== null) throw error;
  return readBoundedResponse(response, maxBytes);
}

function parseCommitSha(bytes: Uint8Array): string {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new GitHubError('invalid-response');
  }
  if (!body || typeof body !== 'object') throw new GitHubError('invalid-response');
  const object = (body as { object?: { type?: unknown; sha?: unknown } }).object;
  if (object?.type !== 'commit') throw new GitHubError('invalid-response');
  if (typeof object.sha !== 'string') throw new GitHubError('invalid-response');
  if (!COMMIT.test(object.sha)) throw new GitHubError('invalid-response');
  return object.sha;
}

export class GitHubReader {
  private readonly base: string;

  constructor(
    private readonly repository: Repository,
    private readonly token: string,
  ) {
    this.base = `${apiBase()}/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`;
  }

  async sync(deviceId: string): Promise<SyncSnapshot> {
    const ref = await request(new URL(`${this.base}/git/ref/heads/main`), this.token, GITHUB_JSON, 64 * 1024);
    const commit = parseCommitSha(ref);
    const [vault, catalog] = await Promise.all([
      this.file(commit, 'vault.json', MAX_VAULT_BYTES),
      this.file(commit, `catalogs/${deviceId}.pgp`, MAX_CATALOG_BYTES + CIPHER_OVERHEAD),
    ]);
    return { repository: this.repository, commit, vault, catalog };
  }

  async fetchEntry(commit: string, entryId: string): Promise<Uint8Array> {
    return this.file(commit, `entries/${entryId}.pgp`, MAX_ENTRY_BYTES + CIPHER_OVERHEAD);
  }

  /** The IDs of the proposals on this device's own inbox branch, which may not exist. */
  async heldProposals(deviceId: string): Promise<ReadonlySet<string>> {
    if (!isUuid(deviceId)) throw new GitHubError('invalid-response');
    const parent = await inboxParent(this.base, this.token, deviceId);
    return parent === null ? new Set() : proposalsIn(this.base, this.token, parent.tree);
  }

  /**
   * Append one proposal to this device's inbox branch using a non-forced ref update. A proposal the
   * branch already holds counts as delivered. Rejects only if nothing was published: before the ref
   * update is sent, or if GitHub refuses it.
   */
  async pushProposal(deviceId: string, proposalId: string, proposal: Uint8Array): Promise<Delivery> {
    validateProposalInput(deviceId, proposalId, proposal);
    const parent = await inboxParent(this.base, this.token, deviceId);
    if (parent !== null && (await proposalsIn(this.base, this.token, parent.tree)).has(proposalId)) return 'delivered';
    const commitSha = await makeProposalCommit({
      base: this.base,
      token: this.token,
      parent,
      proposalId,
      proposal,
    });
    return publishInboxCommit({ base: this.base, token: this.token, deviceId, creating: parent === null, commitSha });
  }

  /** One file in raw format at exactly `commit`. */
  private async file(commit: string, path: string, maxBytes: number): Promise<Uint8Array> {
    if (!COMMIT.test(commit) || !isVaultPath(path)) throw new GitHubError('invalid-response');
    const url = new URL(`${this.base}/contents/${path}?ref=${commit}`);
    return request(url, this.token, 'application/vnd.github.raw+json', maxBytes);
  }
}

type InboxParent = { sha: string; tree: string } | null;

function validateProposalInput(deviceId: string, proposalId: string, proposal: Uint8Array): void {
  if (!isUuid(deviceId) || !isUuid(proposalId)) throw new GitHubError('invalid-response');
  if (proposal.byteLength === 0 || proposal.byteLength > MAX_ENTRY_BYTES + CIPHER_OVERHEAD)
    throw new GitHubError('invalid-response');
}

async function inboxParent(base: string, token: string, deviceId: string): Promise<InboxParent> {
  const existing = await fetchJson(new URL(`${base}/git/ref/heads/inbox/${deviceId}`), token, 'GET', null, true);
  if (existing === null) return null;
  const object = (existing as { object?: { type?: unknown; sha?: unknown } }).object;
  if (object?.type !== 'commit' || typeof object.sha !== 'string' || !COMMIT.test(object.sha))
    throw new GitHubError('invalid-response');
  const commit = await fetchJson(new URL(`${base}/git/commits/${object.sha}`), token, 'GET', null);
  const tree = (commit as { tree?: { sha?: unknown } }).tree?.sha;
  if (typeof tree !== 'string' || !COMMIT.test(tree)) throw new GitHubError('invalid-response');
  return { sha: object.sha, tree };
}

const PROPOSAL_FILE = /^proposals\/([^/]+)\.pgp$/;

async function proposalsIn(base: string, token: string, tree: string): Promise<ReadonlySet<string>> {
  const listing = await fetchJson(new URL(`${base}/git/trees/${tree}?recursive=1`), token, 'GET', null);
  const { tree: files, truncated } = listing as { tree?: unknown; truncated?: unknown };
  if (!Array.isArray(files) || truncated === true) throw new GitHubError('invalid-response');
  const ids = files.map((file: { path?: unknown } | null) => PROPOSAL_FILE.exec(String(file?.path))?.[1]);
  return new Set(ids.filter(isUuid));
}

async function makeProposalCommit(input: {
  base: string;
  token: string;
  parent: InboxParent;
  proposalId: string;
  proposal: Uint8Array;
}): Promise<string> {
  const { base, token, parent, proposalId, proposal } = input;
  const blob = await fetchJson(new URL(`${base}/git/blobs`), token, 'POST', {
    content: encodeBase64(proposal),
    encoding: 'base64',
  });
  const blobSha = responseSha(blob);
  const tree = await fetchJson(new URL(`${base}/git/trees`), token, 'POST', {
    ...(parent === null ? {} : { base_tree: parent.tree }),
    tree: [{ path: `proposals/${proposalId}.pgp`, mode: '100644', type: 'blob', sha: blobSha }],
  });
  const treeSha = responseSha(tree);
  const commit = await fetchJson(new URL(`${base}/git/commits`), token, 'POST', {
    message: 'passmesh proposal',
    tree: treeSha,
    ...(parent === null ? {} : { parents: [parent.sha] }),
    author: { name: 'passmesh', email: 'passmesh@localhost' },
  });
  return responseSha(commit);
}

function responseSha(value: unknown): string {
  const sha = (value as { sha?: unknown } | null)?.sha;
  if (typeof sha !== 'string' || !COMMIT.test(sha)) throw new GitHubError('invalid-response');
  return sha;
}

/** Only this request can publish the proposal, so only its result can be uncertain. */
async function publishInboxCommit(input: {
  base: string;
  token: string;
  deviceId: string;
  creating: boolean;
  commitSha: string;
}): Promise<Delivery> {
  const { base, token, deviceId, creating, commitSha } = input;
  const branch = `heads/inbox/${deviceId}`;
  const url = new URL(creating ? `${base}/git/refs` : `${base}/git/refs/${branch}`);
  const body = creating ? { ref: `refs/${branch}`, sha: commitSha } : { sha: commitSha, force: false };
  validateJsonRequest(url, token);
  let response: Response;
  try {
    response = await fetchApi(url, token, GITHUB_JSON, creating ? 'POST' : 'PATCH', body);
  } catch {
    return 'uncertain';
  }
  return deliveryOf(response, commitSha);
}

/** A 4xx answer is a definite refusal. Anything but a clear confirmation is uncertain. */
async function deliveryOf(response: Response, commitSha: string): Promise<Delivery> {
  if (response.status >= 400 && response.status < 500) throw responseError(response) ?? new GitHubError('http');
  if (!response.ok) return 'uncertain';
  const updated = (await response.json().catch(() => null)) as { object?: { sha?: unknown } } | null;
  return updated?.object?.sha === commitSha ? 'delivered' : 'uncertain';
}

async function fetchJson(
  url: URL,
  token: string,
  method: string,
  body: unknown,
  missingOk = false,
): Promise<unknown | null> {
  validateJsonRequest(url, token);
  const response = await fetchApi(url, token, GITHUB_JSON, method, body === null ? undefined : body);
  if (isMissingJsonResponse(response, missingOk)) return null;
  if (!response.ok) throw responseStatusError(response.status);
  return readJsonResponse(response);
}

function validateJsonRequest(url: URL, token: string): void {
  if (url.origin !== apiBase() || !token || /[\r\n]/.test(token)) throw new GitHubError('invalid-response');
}

function isMissingJsonResponse(response: Response, missingOk: boolean): boolean {
  return missingOk && response.status === 404;
}

async function readJsonResponse(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new GitHubError('invalid-response');
  }
}

function responseStatusError(status: number): GitHubError {
  if (status === 401) return new GitHubError('invalid-token');
  if (status === 403) return new GitHubError('forbidden');
  if (status === 404) return new GitHubError('not-found');
  return new GitHubError('http');
}
