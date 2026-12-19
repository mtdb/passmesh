// Persisted rollback protection and the encrypted catalog cache. Only
// ciphertext and metadata are stored; restoring the cache repeats every
// verification in ReaderCore.

import type { Repository } from '../core/github.js';
import type { RollbackState, StateStore } from '../core/reader.js';
import { hasStringFields, isRecord } from '../shared/guards.js';
import { LOCAL_KEYS } from '../shared/storage-keys.js';
import { enrollmentItem, readPendingEnrollment } from './enrollment-store.js';

const MAX_CACHE_BASE64 = 14 * 1024 * 1024;
const STRING_FIELDS = ['deviceId', 'masterFingerprint', 'masterPublicKey', 'catalogHash', 'commit'] as const;

function invalidState(detail: string): never {
  throw new Error(`${detail}; re-enrollment required`);
}

export class RollbackStore implements StateStore {
  constructor(
    private readonly repository: Repository,
    private readonly deviceId: string,
    private readonly masterFingerprint: string,
  ) {}

  async read(): Promise<RollbackState | null> {
    const raw = (await chrome.storage.local.get(LOCAL_KEYS.rollback))[LOCAL_KEYS.rollback];
    if (raw === undefined) {
      // After the first verified sync, a missing record would silently reset rollback protection.
      if ((await readPendingEnrollment())?.syncInitialized === true) invalidState('rollback state missing');
      return null;
    }
    if (!isRollbackState(raw) || !this.matchesIdentity(raw)) invalidState('rollback state invalid');
    return rollbackState(raw);
  }

  /** Stores rollback state, the cache and the approval mark in one atomic write. */
  async write(state: RollbackState, encryptedCatalog: Uint8Array): Promise<void> {
    const enrollment = await readPendingEnrollment();
    if (enrollment === null) throw new Error('enrollment missing');
    const record = rollbackState(state);
    await chrome.storage.local.set({
      [LOCAL_KEYS.rollback]: record,
      [LOCAL_KEYS.catalogCache]: { ...record, ciphertext: bytesToBase64(encryptedCatalog) },
      ...enrollmentItem({ ...enrollment, syncInitialized: true }),
    });
  }

  async readCatalog(): Promise<{ state: RollbackState; encryptedCatalog: Uint8Array } | null> {
    const raw = (await chrome.storage.local.get(LOCAL_KEYS.catalogCache))[LOCAL_KEYS.catalogCache];
    if (raw === undefined) return null;
    const state = await this.read();
    if (state === null || !isCachedCatalog(raw, state)) invalidState('cached catalog invalid');
    return { state, encryptedCatalog: base64ToBytes(raw.ciphertext) };
  }

  private matchesIdentity(state: RollbackState): boolean {
    return (
      state.deviceId === this.deviceId &&
      state.masterFingerprint === this.masterFingerprint &&
      state.repository.owner === this.repository.owner &&
      state.repository.name === this.repository.name
    );
  }
}

/** Copies exactly the rollback fields, so nothing else is ever persisted. */
function rollbackState(state: RollbackState): RollbackState {
  const { repository, deviceId, masterFingerprint, masterPublicKey, generation, catalogHash, commit } = state;
  return {
    repository: { owner: repository.owner, name: repository.name },
    deviceId,
    masterFingerprint,
    masterPublicKey,
    generation,
    catalogHash,
    commit,
  };
}

function sameState(a: RollbackState, b: RollbackState): boolean {
  return JSON.stringify(rollbackState(a)) === JSON.stringify(rollbackState(b));
}

function isRollbackState(value: unknown): value is RollbackState & Record<string, unknown> {
  return (
    isRecord(value) &&
    isRecord(value.repository) &&
    hasStringFields(value.repository, ['owner', 'name']) &&
    Number.isSafeInteger(value.generation) &&
    hasStringFields(value, STRING_FIELDS)
  );
}

function isCachedCatalog(value: unknown, state: RollbackState): value is RollbackState & { ciphertext: string } {
  return isRollbackState(value) && typeof value.ciphertext === 'string' && sameState(value, state);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  if (
    value.length > MAX_CACHE_BASE64 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  )
    invalidState('cached catalog invalid');
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
