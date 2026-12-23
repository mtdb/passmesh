import { isRecord, isUuid } from '../shared/guards.js';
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
const GITHUB_RAW = 'application/vnd.github.raw+json';
/** Far above any JSON answer used here; the largest lists the at most 100 proposals of an inbox. */
const MAX_JSON_BYTES = 1024 * 1024;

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
    /** GitHub answered with a client error, so it did not do what was asked. */
    readonly refused = false,
  ) {
    super(code);
    this.name = 'GitHubError';
  }
}

// Managed users have an underscore in their name.
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
// "." and ".." would change the path of an API request.
const REPO = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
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

export function parseRepository(text: string): Repository {
  const input = text.trim();
  const repository = /^https:\/\//i.test(input) ? parseRepositoryUrl(input) : parseRepositorySlug(input);
  if (!OWNER.test(repository.owner) || !REPO.test(repository.name)) invalidRepository();
  return repository;
}

const COMMIT = /^[0-9a-f]{40,64}$/;

/** Only the vault file, a catalog or an entry may be requested. */
function isVaultPath(path: string): boolean {
  if (path === 'vault.json') return true;
  const match = /^(?:catalogs|entries)\/([^/]+)\.pgp$/.exec(path);
  return match !== null && isUuid(match[1]);
}

async function fetchApi(url: URL, token: string, accept: string, method = 'GET', body?: unknown): Promise<Response> {
  if (url.origin !== apiBase() || !token || /[\r\n]/.test(token)) throw new GitHubError('invalid-response');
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
  const code = isRateLimited(response) ? 'rate-limited' : (STATUS_CODES[response.status] ?? 'http');
  return new GitHubError(code, response.status >= 400 && response.status < 500);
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

type Json = Record<string, unknown>;

async function readJson(response: Response): Promise<Json> {
  const bytes = await readBoundedResponse(response, MAX_JSON_BYTES);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new GitHubError('invalid-response');
  }
  if (!isRecord(value)) throw new GitHubError('invalid-response');
  return value;
}

/** The `sha` of one object in an answer. */
function shaOf(value: unknown): string {
  if (!isRecord(value) || typeof value.sha !== 'string' || !COMMIT.test(value.sha))
    throw new GitHubError('invalid-response');
  return value.sha;
}

/** The commit that a branch points to. */
function commitOf(ref: Json): string {
  if (!isRecord(ref.object) || ref.object.type !== 'commit') throw new GitHubError('invalid-response');
  return shaOf(ref.object);
}

type InboxParent = { sha: string; tree: string };
const PROPOSAL_FILE = /^proposals\/([^/]+)\.pgp$/;

export class GitHubReader {
  private readonly base: string;

  constructor(
    private readonly repository: Repository,
    private readonly token: string,
  ) {
    this.base = `${apiBase()}/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`;
  }

  async sync(deviceId: string): Promise<SyncSnapshot> {
    const commit = commitOf(await this.json('git/ref/heads/main'));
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
    return this.proposalsIn(await this.inboxParent(deviceId));
  }

  /**
   * Append one proposal to this device's inbox branch using a non-forced ref update. A proposal the
   * branch already holds counts as delivered. Rejects only if nothing was published: before the ref
   * update is sent, or if GitHub refuses it.
   */
  async pushProposal(deviceId: string, proposalId: string, proposal: Uint8Array): Promise<Delivery> {
    if (!isUuid(deviceId) || !isUuid(proposalId)) throw new GitHubError('invalid-response');
    if (proposal.byteLength === 0 || proposal.byteLength > MAX_ENTRY_BYTES + CIPHER_OVERHEAD)
      throw new GitHubError('invalid-response');
    const parent = await this.inboxParent(deviceId);
    if ((await this.proposalsIn(parent)).has(proposalId)) return 'delivered';
    const commit = await this.commitProposal(parent, proposalId, proposal);
    return this.publish(deviceId, parent === null, commit);
  }

  private async inboxParent(deviceId: string): Promise<InboxParent | null> {
    let ref: Json;
    try {
      ref = await this.json(`git/ref/heads/inbox/${deviceId}`);
    } catch (error) {
      if (error instanceof GitHubError && error.code === 'not-found') return null;
      throw error;
    }
    const sha = commitOf(ref);
    return { sha, tree: shaOf((await this.json(`git/commits/${sha}`)).tree) };
  }

  private async proposalsIn(parent: InboxParent | null): Promise<ReadonlySet<string>> {
    if (parent === null) return new Set();
    const { tree: files, truncated } = await this.json(`git/trees/${parent.tree}?recursive=1`);
    if (!Array.isArray(files) || truncated === true) throw new GitHubError('invalid-response');
    const ids = files.map((file: { path?: unknown } | null) => PROPOSAL_FILE.exec(String(file?.path))?.[1]);
    return new Set(ids.filter(isUuid));
  }

  private async commitProposal(parent: InboxParent | null, proposalId: string, proposal: Uint8Array): Promise<string> {
    const blob = await this.json('git/blobs', { content: encodeBase64(proposal), encoding: 'base64' });
    const tree = await this.json('git/trees', {
      ...(parent === null ? {} : { base_tree: parent.tree }),
      tree: [{ path: `proposals/${proposalId}.pgp`, mode: '100644', type: 'blob', sha: shaOf(blob) }],
    });
    const commit = await this.json('git/commits', {
      message: 'passmesh proposal',
      tree: shaOf(tree),
      ...(parent === null ? {} : { parents: [parent.sha] }),
      author: { name: 'passmesh', email: 'passmesh@localhost' },
    });
    return shaOf(commit);
  }

  /** Only this request can publish the proposal, so only its result can be uncertain. */
  private async publish(deviceId: string, creating: boolean, sha: string): Promise<Delivery> {
    const branch = `heads/inbox/${deviceId}`;
    try {
      const updated = creating
        ? await this.json('git/refs', { ref: `refs/${branch}`, sha })
        : await this.json(`git/refs/${branch}`, { sha, force: false }, 'PATCH');
      return isRecord(updated.object) && updated.object.sha === sha ? 'delivered' : 'uncertain';
    } catch (error) {
      if (error instanceof GitHubError && error.refused) throw error;
      return 'uncertain';
    }
  }

  /** One JSON answer; a body makes it a write. */
  private async json(path: string, body?: Json, method = body === undefined ? 'GET' : 'POST'): Promise<Json> {
    return readJson(await this.request(path, GITHUB_JSON, method, body));
  }

  /** One file in raw format at exactly `commit`. */
  private async file(commit: string, path: string, maxBytes: number): Promise<Uint8Array> {
    if (!COMMIT.test(commit) || !isVaultPath(path)) throw new GitHubError('invalid-response');
    return readBoundedResponse(await this.request(`contents/${path}?ref=${commit}`, GITHUB_RAW), maxBytes);
  }

  private async request(path: string, accept: string, method?: string, body?: Json): Promise<Response> {
    const response = await fetchApi(new URL(`${this.base}/${path}`), this.token, accept, method, body);
    const error = responseError(response);
    if (error !== null) throw error;
    return response;
  }
}
