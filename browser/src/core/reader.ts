import type { PrivateKey } from 'openpgp';
import { DecryptVerificationError, decryptVerified, fingerprint, parsePublicKey } from './crypto.js';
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
  write(state: ReaderState): Promise<void>;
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
    let master: Awaited<ReturnType<typeof parsePublicKey>>;
    let masterPublicKey: string;
    let actual: string;
    try {
      const vault = parseVault(snapshot.vault);
      masterPublicKey = vault.master_public_key;
      master = await parsePublicKey(masterPublicKey);
      actual = await fingerprint(master);
      if (actual !== this.pinnedFingerprint.toLowerCase()) throw new ReaderSyncError('master');
    } catch (error) {
      if (error instanceof ReaderSyncError) throw error;
      throw new ReaderSyncError('master');
    }
    let plaintext: Uint8Array;
    try {
      const ck = await this.catalogKey();
      // CK and SK share the same OpenPGP interface. The accessor is deferred so
      // catalog names remain available without unlocking the secret key.
      plaintext = await decryptVerified(snapshot.catalog, ck, master);
    } catch (error) {
      if (error instanceof DecryptVerificationError) {
        const reason = {
          'message-format': 'catalog-packet',
          decryption: 'catalog-decryption',
          signature: 'catalog-signature',
        } as const;
        throw new ReaderSyncError(reason[error.reason]);
      }
      throw new ReaderSyncError('catalog');
    }
    let catalog: Catalog;
    try {
      catalog = parseCatalog(plaintext, this.deviceId);
    } catch {
      throw new ReaderSyncError('catalog-format');
    }
    const catalogHash = await sha256(snapshot.catalog);
    let previous: ReaderState | null;
    try {
      previous = await this.store.read();
      if (previous && identityChanged(previous, snapshot.repository, this.deviceId, actual))
        throw new ReaderSyncError('rollback');
      checkRollback(previous ? { generation: previous.generation, catalogHash: previous.catalogHash } : null, {
        generation: catalog.generation,
        catalogHash,
      });
    } catch (error) {
      if (error instanceof ReaderSyncError) throw error;
      throw new ReaderSyncError('rollback');
    }
    const next: ReaderState = {
      repository: snapshot.repository,
      deviceId: this.deviceId,
      masterFingerprint: actual,
      masterPublicKey,
      generation: catalog.generation,
      catalogHash,
      commit: snapshot.commit,
      catalog,
    };
    try {
      await this.store.write(next);
    } catch {
      throw new ReaderSyncError('storage');
    }
    this.accepted = next;
    return catalog;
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
