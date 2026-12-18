import type { PrivateKey, PublicKey } from 'openpgp';
import {
  type DecryptFailure,
  DecryptVerificationError,
  decryptVerified,
  fingerprint,
  parsePublicKey,
} from './crypto.js';
import {
  type Catalog,
  type CatalogEntry,
  checkRollback,
  parseCatalog,
  parseEntry,
  parseVault,
  sha256,
} from './format.js';
import type { GitHubReader, Repository } from './github.js';

export type ReaderSyncFailure =
  | 'master'
  | 'catalog-format'
  | 'catalog'
  | 'catalog-decryption'
  | 'catalog-signature'
  | 'catalog-packet'
  | 'rollback'
  | 'storage';

export class ReaderSyncError extends Error {
  constructor(readonly reason: ReaderSyncFailure) {
    super(reason);
    this.name = 'ReaderSyncError';
  }
}

export type ReaderState = {
  repository: Repository;
  deviceId: string;
  masterFingerprint: string;
  masterPublicKey: string;
  generation: number;
  catalogHash: string;
  commit: string;
  catalog: Catalog;
};
export interface StateStore {
  read(): Promise<ReaderState | null>;
  // Implementations must atomically replace the complete record.
  write(state: ReaderState, encryptedCatalog: Uint8Array): Promise<void>;
  readCatalog(): Promise<{ state: ReaderState; encryptedCatalog: Uint8Array } | null>;
}

function identityChanged(
  previous: ReaderState,
  repository: Repository,
  deviceId: string,
  masterFingerprint: string,
): boolean {
  if (previous.repository.owner !== repository.owner) return true;
  if (previous.repository.name !== repository.name) return true;
  if (previous.deviceId !== deviceId) return true;
  return previous.masterFingerprint !== masterFingerprint;
}

type VerifiedMaster = { key: PublicKey; armored: string; fingerprint: string };

const CATALOG_FAILURES = {
  'message-format': 'catalog-packet',
  decryption: 'catalog-decryption',
  signature: 'catalog-signature',
} as const satisfies Record<DecryptFailure, ReaderSyncFailure>;

/** Runs one sync step; failures not already classified are reported as `reason`. */
async function classified<Result>(reason: ReaderSyncFailure, operation: () => Promise<Result>): Promise<Result> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ReaderSyncError) throw error;
    throw new ReaderSyncError(reason);
  }
}

export class ReaderCore {
  private accepted: ReaderState | null = null;
  constructor(
    private readonly github: GitHubReader,
    private readonly store: StateStore,
    private readonly deviceId: string,
    private readonly pinnedFingerprint: string,
    private readonly catalogKey: () => Promise<PrivateKey>,
    private readonly secretKey: () => Promise<PrivateKey>,
  ) {}

  async sync(): Promise<Catalog> {
    const snapshot = await this.github.sync(this.deviceId);
    const master = await classified('master', () => this.verifiedMaster(snapshot.vault));
    const plaintext = await this.decryptCatalog(snapshot.catalog, master.key);
    const catalog = await classified('catalog-format', async () => parseCatalog(plaintext, this.deviceId));
    const catalogHash = await sha256(snapshot.catalog);
    await classified('rollback', () =>
      this.checkPrevious(snapshot.repository, master.fingerprint, { generation: catalog.generation, catalogHash }),
    );
    const next: ReaderState = {
      repository: snapshot.repository,
      deviceId: this.deviceId,
      masterFingerprint: master.fingerprint,
      masterPublicKey: master.armored,
      generation: catalog.generation,
      catalogHash,
      commit: snapshot.commit,
      catalog,
    };
    await classified('storage', () => this.store.write(next, snapshot.catalog));
    this.accepted = next;
    return catalog;
  }

  /** Restore only encrypted bytes; decrypt and verify them again before acceptance. */
  async restore(): Promise<Catalog | null> {
    const cached = await this.store.readCatalog();
    if (!cached) return null;
    const { state, encryptedCatalog } = cached;
    if (state.deviceId !== this.deviceId || state.masterFingerprint !== this.pinnedFingerprint.toLowerCase())
      throw new ReaderSyncError('rollback');
    const hash = await sha256(encryptedCatalog);
    if (hash !== state.catalogHash) throw new ReaderSyncError('rollback');
    const master = await classified('master', async () => {
      const key = await parsePublicKey(state.masterPublicKey);
      if ((await fingerprint(key)) !== this.pinnedFingerprint.toLowerCase()) throw new ReaderSyncError('master');
      return key;
    });
    const plaintext = await this.decryptCatalog(encryptedCatalog, master);
    const catalog = await classified('catalog-format', async () => parseCatalog(plaintext, this.deviceId));
    if (catalog.generation !== state.generation) throw new ReaderSyncError('rollback');
    this.accepted = { ...state, catalog };
    return catalog;
  }

  private async verifiedMaster(vaultBytes: Uint8Array): Promise<VerifiedMaster> {
    const armored = parseVault(vaultBytes).master_public_key;
    const key = await parsePublicKey(armored);
    const actual = await fingerprint(key);
    if (actual !== this.pinnedFingerprint.toLowerCase()) throw new ReaderSyncError('master');
    return { key, armored, fingerprint: actual };
  }

  private async decryptCatalog(ciphertext: Uint8Array, master: PublicKey): Promise<Uint8Array> {
    try {
      // CK and SK share the same OpenPGP interface. The accessor is deferred so
      // catalog names remain available without unlocking the secret key.
      return await decryptVerified(ciphertext, await this.catalogKey(), master);
    } catch (error) {
      throw new ReaderSyncError(error instanceof DecryptVerificationError ? CATALOG_FAILURES[error.reason] : 'catalog');
    }
  }

  private async checkPrevious(
    repository: Repository,
    masterFingerprint: string,
    current: { generation: number; catalogHash: string },
  ): Promise<void> {
    const previous = await this.store.read();
    if (previous && identityChanged(previous, repository, this.deviceId, masterFingerprint))
      throw new ReaderSyncError('rollback');
    checkRollback(previous ? { generation: previous.generation, catalogHash: previous.catalogHash } : null, current);
  }

  async entry(
    entryId: string,
    unlockedKey?: PrivateKey,
  ): Promise<{ id: string; path: string; fields: { name: string; value: string }[] }> {
    const state = this.accepted;
    if (!state || state.deviceId !== this.deviceId || state.masterFingerprint !== this.pinnedFingerprint.toLowerCase())
      throw new Error('synchronize before reading entries');
    const descriptor: CatalogEntry | undefined = state.catalog.entries.find((entry) => entry.id === entryId);
    if (!descriptor) throw new Error('entry is not in the verified catalog');
    const ciphertext = await this.github.fetchEntry(state.commit, entryId);
    if ((await sha256(ciphertext)) !== descriptor.sha256) throw new Error('entry hash mismatch');
    const master = await parsePublicKey(state.masterPublicKey);
    if ((await fingerprint(master)) !== this.pinnedFingerprint.toLowerCase())
      throw new Error('master fingerprint mismatch');
    const plaintext = await decryptVerified(ciphertext, unlockedKey ?? (await this.secretKey()), master, 1024 * 1024);
    const entry = parseEntry(plaintext, descriptor);
    return { id: entry.id, path: entry.path, fields: entry.fields };
  }
}
