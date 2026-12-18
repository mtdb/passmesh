import * as openpgp from 'openpgp';
import { unlockPrivateKey } from '../core/crypto.js';
import type { Catalog } from '../core/format.js';
import { GitHubError, GitHubReader, parseRepository } from '../core/github.js';
import { otpCode } from '../core/otp.js';
import { ReaderCore, type ReaderState, ReaderSyncError, type StateStore } from '../core/reader.js';
import { type PendingEnrollment, readPendingEnrollment, replaceRepositoryToken } from './enrollment-store.js';
import { SecretSession } from './session.js';

const ROLLBACK_KEY = 'passmesh.rollback.v1';
const CATALOG_CACHE_KEY = 'passmesh.catalog-cache.v1';
const SESSION_TIMEOUT_KEY = 'passmesh.secret.timeout.v1';
let core: ReaderCore | null = null;
let lastCatalog: Catalog | null = null;
let serial: Promise<void> = Promise.resolve();
let secretSession: SecretSession<openpgp.PrivateKey> | null = null;
let activeIdentity = '';
let syncsInProgress = 0;
let operationEpoch = 0;

type RollbackRecord = Pick<
  ReaderState,
  'repository' | 'deviceId' | 'masterFingerprint' | 'masterPublicKey' | 'generation' | 'catalogHash' | 'commit'
>;
type EntryContext = { core: ReaderCore; session: SecretSession<openpgp.PrivateKey> };
export type SyncFailure =
  | 'github-auth'
  | 'github-permission'
  | 'github-not-found'
  | 'github-rate-limit'
  | 'github-network'
  | 'github-response'
  | 'master'
  | 'catalog'
  | 'catalog-format'
  | 'catalog-decryption'
  | 'catalog-signature'
  | 'catalog-packet'
  | 'rollback'
  | 'storage'
  | 'unknown';

function syncFailure(error: unknown): SyncFailure {
  if (error instanceof ReaderSyncError) return error.reason;
  if (!(error instanceof GitHubError)) return 'unknown';
  switch (error.code) {
    case 'invalid-token':
      return 'github-auth';
    case 'forbidden':
      return 'github-permission';
    case 'not-found':
      return 'github-not-found';
    case 'rate-limited':
      return 'github-rate-limit';
    case 'network':
      return 'github-network';
    default:
      return 'github-response';
  }
}

function wipeKey(key: openpgp.PrivateKey): void {
  (key as unknown as { clearPrivateParams(): void }).clearPrivateParams();
}

function enrollmentIdentity(enrollment: PendingEnrollment): string {
  return `${enrollment.repository}|${enrollment.deviceId}|${enrollment.masterFingerprint}|${enrollment.token}`;
}

function createSession(enrollment: PendingEnrollment, timeoutMs: number): SecretSession<openpgp.PrivateKey> {
  return new SecretSession(
    (value) => unlockPrivateKey(enrollment.secretPrivateKey, value),
    timeoutMs,
    Date.now,
    wipeKey,
  );
}

async function createCore(enrollment: PendingEnrollment, masterFingerprint: string): Promise<ReaderCore> {
  const repo = parseRepository(enrollment.repository);
  const store = new RollbackStore(repo, enrollment.deviceId, masterFingerprint);
  const github = new GitHubReader(repo, enrollment.token);
  return new ReaderCore(
    github,
    store,
    enrollment.deviceId,
    masterFingerprint,
    async () => openpgp.readPrivateKey({ armoredKey: enrollment.catalogPrivateKey }),
    async () => {
      throw new Error('secret unlock required');
    },
  );
}

/** Trusted popup entry point. Catalog plaintext remains in worker memory only. */
export async function syncVault(): Promise<
  | { ok: true; status: 'synced' }
  | { ok: false; status: 'pending' }
  | { ok: false; status: 'error'; reason: SyncFailure }
> {
  lastCatalog = null;
  operationEpoch++;
  secretSession?.lock();
  syncsInProgress++;
  const release = await acquireSerial();
  lastCatalog = null;
  try {
    const enrollment = await readPendingEnrollment();
    if (!enrollment || enrollment.masterFingerprint === null) return { ok: false, status: 'pending' };
    const identity = enrollmentIdentity(enrollment);
    if (identity !== activeIdentity) {
      secretSession?.lock();
      core = null;
      activeIdentity = identity;
      secretSession = createSession(enrollment, await configuredTimeout());
    }
    if (!core) core = await createCore(enrollment, enrollment.masterFingerprint);
    await restoreCatalog(core);
    lastCatalog = await core.sync();
    return { ok: true, status: 'synced' };
  } catch (error) {
    if (syncFailure(error) === 'github-network' && core) await restoreCatalog(core).catch(() => undefined);
    else lastCatalog = null;
    secretSession?.lock();
    return { ok: false, status: 'error', reason: syncFailure(error) };
  } finally {
    syncsInProgress--;
    release();
  }
}

async function restoreCatalog(target: ReaderCore): Promise<void> {
  if (lastCatalog !== null) return;
  try {
    lastCatalog = await target.restore();
  } catch {
    lastCatalog = null;
  }
}

/** Rehydrates the encrypted cache without contacting GitHub; it is reverified by ReaderCore. */
export async function restoreCachedCatalog(): Promise<Catalog | null> {
  const enrollment = await readPendingEnrollment();
  if (!enrollment?.masterFingerprint) return null;
  const identity = enrollmentIdentity(enrollment);
  if (identity !== activeIdentity) {
    secretSession?.lock();
    core = null;
    activeIdentity = identity;
    secretSession = createSession(enrollment, await configuredTimeout());
  }
  core ??= await createCore(enrollment, enrollment.masterFingerprint);
  await restoreCatalog(core);
  return lastCatalog;
}

export function syncedCatalog(): Catalog | null {
  return lastCatalog;
}
export function currentReadEpoch(): number {
  return operationEpoch;
}
export function vaultSyncInProgress(): boolean {
  return syncsInProgress > 0;
}
export async function replaceTokenSerialized(token: string): Promise<boolean> {
  return runSerialized(() => replaceRepositoryToken(token));
}

export async function runSerialized<Result>(operation: () => Promise<Result>): Promise<Result> {
  const release = await acquireSerial();
  try {
    return await operation();
  } finally {
    release();
  }
}

export async function quiesceVault(): Promise<void> {
  operationEpoch++;
  secretSession?.lock();
  await runSerialized(async () => {
    operationEpoch++;
    secretSession?.lock();
    secretSession = null;
    core = null;
    lastCatalog = null;
    activeIdentity = '';
  });
}

async function acquireSerial(): Promise<() => void> {
  let release!: () => void;
  const previous = serial;
  serial = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  return release;
}

export async function setSessionTimeout(timeoutMs: number): Promise<{ ok: boolean }> {
  if (![0, 60_000, 300_000, 900_000].includes(timeoutMs)) return { ok: false };
  return runSerialized(async () => {
    await chrome.storage.local.set({ [SESSION_TIMEOUT_KEY]: timeoutMs });
    operationEpoch++;
    secretSession?.lock();
    const enrollment = await readPendingEnrollment();
    if (enrollment?.masterFingerprint) {
      secretSession = createSession(enrollment, timeoutMs);
    }
    return { ok: true };
  });
}

async function configuredTimeout(): Promise<number> {
  const value = (await chrome.storage.local.get(SESSION_TIMEOUT_KEY))[SESSION_TIMEOUT_KEY];
  return typeof value === 'number' && [0, 60_000, 300_000, 900_000].includes(value) ? value : 300_000;
}

async function prepareUnlockSession(epoch: number): Promise<void> {
  if (secretSession !== null) return;
  const enrollment = await readPendingEnrollment();
  if (epoch !== operationEpoch) return;
  if (syncsInProgress > 0) return;
  if (!enrollment) return;
  if (enrollment.masterFingerprint === null) return;
  const identity = enrollmentIdentity(enrollment);
  if (identity === activeIdentity) return;
  core = null;
  activeIdentity = identity;
  secretSession = createSession(enrollment, await configuredTimeout());
}

function unlockStillCurrent(epoch: number, target: SecretSession<openpgp.PrivateKey>): boolean {
  if (epoch !== operationEpoch) return false;
  if (target !== secretSession) return false;
  return syncsInProgress === 0;
}

export async function unlockVault(passphrase: string): Promise<{ ok: boolean }> {
  const epoch = operationEpoch;
  try {
    if (syncsInProgress > 0) return { ok: false };
    await prepareUnlockSession(epoch);
    if (epoch !== operationEpoch) return { ok: false };
    if (syncsInProgress > 0) return { ok: false };
    if (!secretSession) return { ok: false };
    const targetSession = secretSession;
    await targetSession.unlock(passphrase);
    if (!unlockStillCurrent(epoch, targetSession)) {
      targetSession.lock();
      return { ok: false };
    }
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export function lockVault(): { ok: boolean } {
  operationEpoch++;
  secretSession?.lock();
  return { ok: true };
}

export async function secretSessionState(): Promise<{
  ok: true;
  unlocked: boolean;
  timeoutMs: number;
  remainingMs: number;
  expiresAt: number;
}> {
  return {
    ok: true,
    unlocked: secretSession?.unlocked ?? false,
    timeoutMs: await configuredTimeout(),
    remainingMs: secretSession?.remainingMs ?? 0,
    expiresAt: secretSession?.deadline ?? 0,
  };
}

function readableEntryContext(entryId: string): EntryContext | null {
  const coreAtStart = core;
  if (!coreAtStart) return null;
  const sessionAtStart = secretSession;
  if (!sessionAtStart) return null;
  if (!lastCatalog) return null;
  if (!lastCatalog.entries.some((entry) => entry.id === entryId)) return null;
  return { core: coreAtStart, session: sessionAtStart };
}

export async function readEntry(
  entryId: string,
  passphrase: string | null = null,
): Promise<{ id: string; path: string; fields: { name: string; value: string }[] } | null> {
  const context = readableEntryContext(entryId);
  if (context === null) return null;
  try {
    const entry = await context.session.withKey(passphrase, (key) => context.core.entry(entryId, key));
    if (core !== context.core) return null;
    if (secretSession !== context.session) return null;
    return entry;
  } catch {
    return null;
  }
}

async function entryFieldValue(
  entry: { fields: { name: string; value: string }[] } | null,
  fieldName: string,
): Promise<string | null> {
  if (!entry) return null;
  const field = entry.fields.find((item) => item.name === fieldName);
  if (!field) return null;
  if (fieldName === 'otp') return otpCode(field.value, new Date());
  return field.value;
}

export async function readFieldValue(
  entryId: string,
  fieldName: string,
  passphrase: string | null = null,
): Promise<string | null> {
  const context = readableEntryContext(entryId);
  if (context === null) return null;
  try {
    const value = await context.session.withKey(passphrase, async (key) => {
      const entry = await context.core.entry(entryId, key);
      return entryFieldValue(entry, fieldName);
    });
    if (core !== context.core) return null;
    if (secretSession !== context.session) return null;
    return value;
  } catch {
    return null;
  }
}

export class RollbackStore implements StateStore {
  constructor(
    private readonly repository: { owner: string; name: string },
    private readonly deviceId: string,
    private readonly masterFingerprint: string,
  ) {}

  async read(): Promise<ReaderState | null> {
    const raw = (await chrome.storage.local.get(ROLLBACK_KEY))[ROLLBACK_KEY];
    if (raw === undefined) return this.readMissingRollback();
    if (!isRollbackRecord(raw)) throw new Error('rollback state invalid; re-enrollment required');
    if (!this.matchesIdentity(raw)) throw new Error('rollback state invalid; re-enrollment required');
    return {
      ...raw,
      catalog: {
        schema: 1,
        kind: 'catalog',
        device_id: this.deviceId,
        generation: raw.generation,
        issued_at: '',
        entries: [],
      },
    };
  }

  private async readMissingRollback(): Promise<ReaderState | null> {
    const enrollment = (await chrome.storage.local.get('passmesh.enrollment.v1'))['passmesh.enrollment.v1'];
    if (!enrollment || typeof enrollment !== 'object') return null;
    if ((enrollment as Record<string, unknown>).syncInitialized !== true) return null;
    throw new Error('rollback state missing; re-enrollment required');
  }

  private matchesIdentity(raw: RollbackRecord): boolean {
    if (raw.deviceId !== this.deviceId) return false;
    if (raw.masterFingerprint !== this.masterFingerprint) return false;
    if (raw.repository.owner !== this.repository.owner) return false;
    return raw.repository.name === this.repository.name;
  }

  async write(state: ReaderState, encryptedCatalog: Uint8Array): Promise<void> {
    const record: RollbackRecord = {
      repository: state.repository,
      deviceId: state.deviceId,
      masterFingerprint: state.masterFingerprint,
      masterPublicKey: state.masterPublicKey,
      generation: state.generation,
      catalogHash: state.catalogHash,
      commit: state.commit,
    };
    const stored = (await chrome.storage.local.get('passmesh.enrollment.v1'))['passmesh.enrollment.v1'];
    if (!stored || typeof stored !== 'object') throw new Error('enrollment missing');
    await chrome.storage.local.set({
      [ROLLBACK_KEY]: record,
      [CATALOG_CACHE_KEY]: { ...record, ciphertext: bytesToBase64(encryptedCatalog) },
      'passmesh.enrollment.v1': { ...stored, syncInitialized: true },
    });
  }

  async readCatalog(): Promise<{ state: ReaderState; encryptedCatalog: Uint8Array } | null> {
    const raw = (await chrome.storage.local.get(CATALOG_CACHE_KEY))[CATALOG_CACHE_KEY];
    if (raw === undefined) return null;
    if (!isRecord(raw) || typeof raw.ciphertext !== 'string')
      throw new Error('cached catalog invalid; re-enrollment required');
    const ciphertext = raw.ciphertext;
    const state = await this.read();
    if (!state || !isRollbackRecord(raw)) throw new Error('cached catalog invalid; re-enrollment required');
    if (!sameRollbackRecord(raw, state)) throw new Error('cached catalog invalid; re-enrollment required');
    return { state, encryptedCatalog: base64ToBytes(ciphertext) };
  }
}

function sameRollbackRecord(a: RollbackRecord, b: RollbackRecord): boolean {
  return (
    a.repository.owner === b.repository.owner &&
    a.repository.name === b.repository.name &&
    a.deviceId === b.deviceId &&
    a.masterFingerprint === b.masterFingerprint &&
    a.generation === b.generation &&
    a.catalogHash === b.catalogHash &&
    a.commit === b.commit &&
    a.masterPublicKey === b.masterPublicKey
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  if (
    value.length > 14 * 1024 * 1024 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  )
    throw new Error('cached catalog invalid; re-enrollment required');
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  return !Array.isArray(value);
}

function isRepository(value: unknown): value is { owner: string; name: string } {
  if (!isRecord(value)) return false;
  if (typeof value.owner !== 'string') return false;
  return typeof value.name === 'string';
}

const ROLLBACK_STRING_FIELDS = ['deviceId', 'masterFingerprint', 'masterPublicKey', 'catalogHash', 'commit'] as const;

function hasRollbackFields(value: Record<string, unknown>): boolean {
  if (!Number.isSafeInteger(value.generation)) return false;
  return ROLLBACK_STRING_FIELDS.every((field) => typeof value[field] === 'string');
}

function isRollbackRecord(value: unknown): value is RollbackRecord {
  if (!isRecord(value)) return false;
  if (!isRepository(value.repository)) return false;
  return hasRollbackFields(value);
}
