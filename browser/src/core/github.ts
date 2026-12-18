declare const __PASSMESH_GITHUB_API__: string;
const API = typeof __PASSMESH_GITHUB_API__ === 'string' ? __PASSMESH_GITHUB_API__ : 'https://api.github.com';
const API_VERSION = '2022-11-28';

export type Repository = { owner: string; name: string };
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

function safePath(path: string): string {
  if (
    path !== 'vault.json' &&
    !/^catalogs\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pgp$/.test(path) &&
    !/^entries\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pgp$/.test(path)
  )
    throw new GitHubError('invalid-response');
  return path;
}

function validRequestInput(url: URL, token: string): boolean {
  if (url.origin !== API) return false;
  if (!token) return false;
  return !/[\r\n]/.test(token);
}

async function fetchResponse(url: URL, token: string, accept: string): Promise<Response> {
  try {
    return await fetch(url, {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Accept: accept,
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': API_VERSION,
      },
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
  const response = await fetchResponse(url, token, accept);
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
  if (!/^[0-9a-f]{40,64}$/.test(object.sha)) throw new GitHubError('invalid-response');
  return object.sha;
}

export class GitHubReader {
  constructor(
    private readonly repository: Repository,
    private readonly token: string,
  ) {}

  async sync(deviceId: string): Promise<SyncSnapshot> {
    const base = `/repos/${encodeURIComponent(this.repository.owner)}/${encodeURIComponent(this.repository.name)}`;
    const ref = new URL(`${API}${base}/git/ref/heads/main`);
    const refBytes = await request(ref, this.token, 'application/vnd.github+json', 64 * 1024);
    const commit = parseCommitSha(refBytes);
    const fetchFile = async (path: string, cap: number) =>
      request(
        new URL(`${API}${base}/contents/${safePath(path).split('/').map(encodeURIComponent).join('/')}?ref=${commit}`),
        this.token,
        'application/vnd.github.raw+json',
        cap,
      );
    const [vault, catalog] = await Promise.all([
      fetchFile('vault.json', 64 * 1024),
      fetchFile(`catalogs/${deviceId}.pgp`, 10 * 1024 * 1024 + 256 * 1024),
    ]);
    return { repository: this.repository, commit, vault, catalog };
  }

  fetchEntry(commit: string, entryId: string): Promise<Uint8Array> {
    if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new GitHubError('invalid-response');
    const base = `/repos/${encodeURIComponent(this.repository.owner)}/${encodeURIComponent(this.repository.name)}`;
    const path = safePath(`entries/${entryId}.pgp`);
    return request(
      new URL(`${API}${base}/contents/${path}?ref=${commit}`),
      this.token,
      'application/vnd.github.raw+json',
      1024 * 1024 + 256 * 1024,
    );
  }
}
