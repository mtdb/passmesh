declare const __PASSMESH_GITHUB_API__: string;
const API = typeof __PASSMESH_GITHUB_API__ === 'string' ? __PASSMESH_GITHUB_API__ : 'https://api.github.com';
const API_VERSION = '2022-11-28';
const MAX_BODY = 11 * 1024 * 1024;

export type Repository = { owner: string; name: string };
export type SyncSnapshot = { repository: Repository; commit: string; vault: Uint8Array; catalog: Uint8Array };

export class GitHubError extends Error {
  constructor(readonly code: 'invalid-token' | 'forbidden' | 'not-found' | 'rate-limited' | 'http' | 'network' | 'too-large' | 'invalid-response') {
    super(code);
    this.name = 'GitHubError';
  }
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;
export function parseRepository(input: string): Repository {
  let owner: string, name: string;
  if (/^https:\/\//i.test(input)) {
    let url: URL;
    try { url = new URL(input); } catch { throw new GitHubError('invalid-response'); }
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || url.port || url.username || url.password || url.search || url.hash) throw new GitHubError('invalid-response');
    const match = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.pathname);
    if (!match) throw new GitHubError('invalid-response');
    try { owner = decodeURIComponent(match[1] ?? ''); name = decodeURIComponent(match[2] ?? ''); } catch { throw new GitHubError('invalid-response'); }
  } else {
    const parts = input.split('/');
    if (parts.length !== 2) throw new GitHubError('invalid-response');
    [owner, name] = parts as [string, string];
  }
  if (!OWNER.test(owner) || !REPO.test(name) || name.includes('..')) throw new GitHubError('invalid-response');
  return { owner, name };
}

function safePath(path: string): string {
  if (path !== 'vault.json' && !/^catalogs\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pgp$/.test(path) && !/^entries\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pgp$/.test(path)) throw new GitHubError('invalid-response');
  return path;
}

async function request(url: URL, token: string, accept: string, maxBytes: number): Promise<Uint8Array> {
  if (url.origin !== API || !token || /[\r\n]/.test(token)) throw new GitHubError('invalid-response');
  let response: Response;
  try {
    response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20_000), headers: {
      Accept: accept, Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': API_VERSION,
    } });
  } catch { throw new GitHubError('network'); }
  if (!response.ok) {
    if (response.status === 401) throw new GitHubError('invalid-token');
    if (response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after'))) throw new GitHubError('rate-limited');
    if (response.status === 403) throw new GitHubError('forbidden');
    if (response.status === 404) throw new GitHubError('not-found');
    if (response.status === 429) throw new GitHubError('rate-limited');
    throw new GitHubError('http');
  }
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new GitHubError('too-large');
  if (!response.body) throw new GitHubError('invalid-response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new GitHubError('too-large'); }
      chunks.push(value);
    }
  } catch (error) { if (error instanceof GitHubError) throw error; throw new GitHubError('network'); }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

export class GitHubReader {
  constructor(private readonly repository: Repository, private readonly token: string) {}

  async sync(deviceId: string): Promise<SyncSnapshot> {
    const base = `/repos/${encodeURIComponent(this.repository.owner)}/${encodeURIComponent(this.repository.name)}`;
    const ref = new URL(`${API}${base}/git/ref/heads/main`);
    const refBytes = await request(ref, this.token, 'application/vnd.github+json', 64 * 1024);
    let body: unknown;
    try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(refBytes)); } catch { throw new GitHubError('invalid-response'); }
    if (!body || typeof body !== 'object') throw new GitHubError('invalid-response');
    const object = (body as { object?: { type?: unknown; sha?: unknown } }).object;
    if (!object || object.type !== 'commit' || typeof object.sha !== 'string' || !/^[0-9a-f]{40,64}$/.test(object.sha)) throw new GitHubError('invalid-response');
    const commit = object.sha;
    const fetchFile = async (path: string, cap: number) => request(new URL(`${API}${base}/contents/${safePath(path).split('/').map(encodeURIComponent).join('/')}?ref=${commit}`), this.token, 'application/vnd.github.raw+json', cap);
    const [vault, catalog] = await Promise.all([fetchFile('vault.json', 64 * 1024), fetchFile(`catalogs/${deviceId}.pgp`, 10 * 1024 * 1024 + 256 * 1024)]);
    return { repository: this.repository, commit, vault, catalog };
  }

  fetchEntry(commit: string, entryId: string): Promise<Uint8Array> {
    if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new GitHubError('invalid-response');
    const base = `/repos/${encodeURIComponent(this.repository.owner)}/${encodeURIComponent(this.repository.name)}`;
    const path = safePath(`entries/${entryId}.pgp`);
    return request(new URL(`${API}${base}/contents/${path}?ref=${commit}`), this.token, 'application/vnd.github.raw+json', 1024 * 1024 + 256 * 1024);
  }
}
