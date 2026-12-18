import { ReaderCore, type ReaderState, type StateStore } from '../core/reader.js';
import { GitHubReader, parseRepository } from '../core/github.js';
import type { Catalog } from '../core/format.js';
import { readPendingEnrollment, replaceRepositoryToken } from './enrollment-store.js';
import * as openpgp from 'openpgp';
import { SecretSession } from './session.js';
import { unlockPrivateKey } from '../core/crypto.js';
import { otpCode } from '../core/otp.js';

const ROLLBACK_KEY = 'passmesh.rollback.v1';
const SESSION_TIMEOUT_KEY = 'passmesh.secret.timeout.v1';
let core: ReaderCore | null = null;
let lastCatalog: Catalog | null = null;
let serial: Promise<void> = Promise.resolve();
let secretSession: SecretSession<openpgp.PrivateKey> | null = null;
let activeIdentity = '';
let syncsInProgress = 0;
let operationEpoch = 0;

type RollbackRecord = Pick<ReaderState, 'repository' | 'deviceId' | 'masterFingerprint' | 'masterPublicKey' | 'generation' | 'catalogHash' | 'commit'>;

/** Trusted popup entry point. Catalog plaintext remains in worker memory only. */
export async function syncVault(): Promise<{ ok: boolean; status: 'synced' | 'pending' | 'error' }> {
  lastCatalog = null;
  operationEpoch++;
  secretSession?.lock();
  syncsInProgress++;
  const release = await acquireSerial();
  lastCatalog = null;
  try {
    const enrollment = await readPendingEnrollment();
    if (!enrollment || enrollment.masterFingerprint === null) return { ok: false, status: 'pending' };
    const identity = `${enrollment.repository}|${enrollment.deviceId}|${enrollment.masterFingerprint}|${enrollment.token}`;
    if (identity !== activeIdentity) {
      secretSession?.lock();
      core = null;
      activeIdentity = identity;
      secretSession = new SecretSession((passphrase) => unlockPrivateKey(enrollment.secretPrivateKey, passphrase), await configuredTimeout(), Date.now, (key) => (key as unknown as { clearPrivateParams(): void }).clearPrivateParams());
    }
    if (!core) {
      const repo = parseRepository(enrollment.repository);
      const store = new RollbackStore(repo, enrollment.deviceId, enrollment.masterFingerprint);
      const github = new GitHubReader(repo, enrollment.token);
      core = new ReaderCore(github, store, enrollment.deviceId, enrollment.masterFingerprint,
        async () => openpgp.readPrivateKey({ armoredKey: enrollment.catalogPrivateKey }),
        async () => { throw new Error('secret unlock required'); });
    }
    lastCatalog = await core.sync();
    return { ok: true, status: 'synced' };
  } catch {
    lastCatalog = null;
    secretSession?.lock();
    return { ok: false, status: 'error' };
  } finally {
    syncsInProgress--;
    release();
  }
}

export function syncedCatalog(): Catalog | null { return lastCatalog; }
export function currentReadEpoch(): number { return operationEpoch; }
export function vaultSyncInProgress(): boolean { return syncsInProgress > 0; }
export async function replaceTokenSerialized(token: string): Promise<boolean> {
  return runSerialized(() => replaceRepositoryToken(token));
}

export async function runSerialized<Result>(operation: () => Promise<Result>): Promise<Result> {
  const release = await acquireSerial();
  try { return await operation(); }
  finally { release(); }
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
  serial = new Promise<void>((resolve) => { release = resolve; });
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
      secretSession = new SecretSession((value) => unlockPrivateKey(enrollment.secretPrivateKey, value), timeoutMs, Date.now, (key) => (key as unknown as { clearPrivateParams(): void }).clearPrivateParams());
    }
    return { ok: true };
  });
}

async function configuredTimeout(): Promise<number> {
  const value = (await chrome.storage.local.get(SESSION_TIMEOUT_KEY))[SESSION_TIMEOUT_KEY];
  return typeof value === 'number' && [0, 60_000, 300_000, 900_000].includes(value) ? value : 300_000;
}

export async function unlockVault(passphrase: string): Promise<{ ok: boolean }> {
  const epoch = operationEpoch;
  try {
    if (syncsInProgress > 0) return { ok: false };
    if (!secretSession) {
      const enrollment = await readPendingEnrollment();
      if (epoch !== operationEpoch || syncsInProgress > 0) return { ok: false };
      if (!enrollment || enrollment.masterFingerprint === null) return { ok: false };
      const identity = `${enrollment.repository}|${enrollment.deviceId}|${enrollment.masterFingerprint}|${enrollment.token}`;
      if (identity !== activeIdentity) {
        core = null;
        activeIdentity = identity;
        secretSession = new SecretSession((value) => unlockPrivateKey(enrollment.secretPrivateKey, value), await configuredTimeout(), Date.now, (key) => (key as unknown as { clearPrivateParams(): void }).clearPrivateParams());
      }
    }
    if (epoch !== operationEpoch || syncsInProgress > 0 || !secretSession) return { ok: false };
    const targetSession = secretSession;
    await targetSession.unlock(passphrase);
    if (epoch !== operationEpoch || targetSession !== secretSession || syncsInProgress > 0) {
      targetSession.lock();
      return { ok: false };
    }
    return { ok: true };
  } catch { return { ok: false }; }
}

export function lockVault(): { ok: boolean } {
  operationEpoch++;
  secretSession?.lock();
  return { ok: true };
}

export async function secretSessionState(): Promise<{ ok: true; unlocked: boolean; timeoutMs: number; remainingMs: number; expiresAt: number }> {
  return { ok: true, unlocked: secretSession?.unlocked ?? false, timeoutMs: await configuredTimeout(), remainingMs: secretSession?.remainingMs ?? 0, expiresAt: secretSession?.deadline ?? 0 };
}

export async function readEntry(entryId: string, passphrase: string | null = null): Promise<{ id: string; path: string; fields: { name: string; value: string }[] } | null> {
  const coreAtStart = core;
  const sessionAtStart = secretSession;
  if (!coreAtStart || !sessionAtStart || !lastCatalog || !lastCatalog.entries.some((entry) => entry.id === entryId)) return null;
  try {
    const entry = await sessionAtStart.withKey(passphrase, (key) => coreAtStart.entry(entryId, key));
    if (core !== coreAtStart || secretSession !== sessionAtStart) return null;
    return entry;
  } catch { return null; }
}

export async function readFieldValue(entryId: string, fieldName: string, passphrase: string | null = null): Promise<string | null> {
  const coreAtStart = core;
  const sessionAtStart = secretSession;
  if (!coreAtStart || !sessionAtStart || !lastCatalog || !lastCatalog.entries.some((entry) => entry.id === entryId)) return null;
  try {
    const value = await sessionAtStart.withKey(passphrase, async (key) => {
      const entry = await coreAtStart.entry(entryId, key);
      const field = entry?.fields.find((item) => item.name === fieldName);
      if (!field) return null;
      return fieldName === 'otp' ? otpCode(field.value, new Date()) : field.value;
    });
    return core === coreAtStart && secretSession === sessionAtStart ? value : null;
  } catch { return null; }
}

export class RollbackStore implements StateStore {
  constructor(private readonly repository: { owner: string; name: string }, private readonly deviceId: string, private readonly masterFingerprint: string) {}

  async read(): Promise<ReaderState | null> {
    const raw = (await chrome.storage.local.get(ROLLBACK_KEY))[ROLLBACK_KEY];
    if (raw === undefined) {
      const enrollment = (await chrome.storage.local.get('passmesh.enrollment.v1'))['passmesh.enrollment.v1'];
      if (enrollment && typeof enrollment === 'object' && (enrollment as Record<string, unknown>)['syncInitialized'] === true) throw new Error('rollback state missing; re-enrollment required');
      return null;
    }
    if (!isRollbackRecord(raw) || raw.deviceId !== this.deviceId || raw.masterFingerprint !== this.masterFingerprint ||
        raw.repository.owner !== this.repository.owner || raw.repository.name !== this.repository.name) {
      throw new Error('rollback state invalid; re-enrollment required');
    }
    return { ...raw, catalog: { schema: 1, kind: 'catalog', device_id: this.deviceId, generation: raw.generation, issued_at: '', entries: [] } };
  }

  async write(state: ReaderState): Promise<void> {
    const record: RollbackRecord = {
      repository: state.repository, deviceId: state.deviceId, masterFingerprint: state.masterFingerprint,
      masterPublicKey: state.masterPublicKey, generation: state.generation, catalogHash: state.catalogHash, commit: state.commit,
    };
    const stored = (await chrome.storage.local.get('passmesh.enrollment.v1'))['passmesh.enrollment.v1'];
    if (!stored || typeof stored !== 'object') throw new Error('enrollment missing');
    await chrome.storage.local.set({ [ROLLBACK_KEY]: record, 'passmesh.enrollment.v1': { ...stored, syncInitialized: true } });
  }
}

function isRollbackRecord(value: unknown): value is RollbackRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const repo = v['repository'];
  return !!repo && typeof repo === 'object' && typeof (repo as Record<string, unknown>)['owner'] === 'string' &&
    typeof (repo as Record<string, unknown>)['name'] === 'string' && typeof v['deviceId'] === 'string' &&
    typeof v['masterFingerprint'] === 'string' && typeof v['masterPublicKey'] === 'string' &&
    Number.isSafeInteger(v['generation']) && typeof v['catalogHash'] === 'string' && typeof v['commit'] === 'string';
}
