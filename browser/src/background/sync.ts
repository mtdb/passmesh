// The reader's state in the service worker: the verified catalog, the reader
// core for the current enrollment and its secret key session. Catalog
// plaintext stays in worker memory. Every change runs through the serial
// queue; operation epochs discard results that a sync, lock or reset made stale.

import * as openpgp from 'openpgp';
import { encryptProposal, openLocal, parsePublicKey, sealLocal, unlockPrivateKey } from '../core/crypto.js';
import type { Catalog, Proposal } from '../core/format.js';
import { GitHubError, GitHubReader, parseRepository } from '../core/github.js';
import { otpCode } from '../core/otp.js';
import { ReaderCore, ReaderSyncError } from '../core/reader.js';
import { DEFAULT_SESSION_TIMEOUT_MS, isSessionTimeout, type SessionTimeout } from '../shared/messages.js';
import { LOCAL_KEYS } from '../shared/storage-keys.js';
import { type PinnedEnrollment, readPinnedEnrollment } from './enrollment-store.js';
import { runSerialized } from './lifecycle.js';
import { currentPending, forgetPending, type PendingChange, readPendingCopy } from './proposal-state.js';
import { confirmDelivered, type HeldProposals, settlePending } from './reconcile.js';
import { RollbackStore } from './rollback-store.js';
import { clearStoredSecretKey, removeExpiredSecretKey, secretKeyStore } from './secret-key-store.js';
import { SecretSession } from './session.js';

type Reader = {
  /** Changes when the repository, device, pin or token changes. */
  identity: string;
  deviceId: string;
  github: GitHubReader;
  core: ReaderCore;
  session: SecretSession<openpgp.PrivateKey>;
  /** The catalog this core last verified, from a sync or the encrypted cache. */
  catalog: Catalog | null;
};
export type VerifiedEntry = { id: string; path: string; fields: { name: string; value: string }[] };
export type SyncFailure =
  | 'github-auth'
  | 'github-permission'
  | 'github-not-found'
  | 'github-rate-limit'
  | 'github-network'
  | 'github-response'
  | ReaderSyncError['reason']
  | 'unknown';
export type SyncResult =
  | { ok: true; status: 'synced' }
  | { ok: false; status: 'pending' }
  | { ok: false; status: 'error'; reason: SyncFailure };

let reader: Reader | null = null;
let syncsInProgress = 0;
let operationEpoch = 0;
/** Set while a local reset removes storage; nothing may load state until it resumes. */
let quiesced = false;

const GITHUB_FAILURES: Record<GitHubError['code'], SyncFailure> = {
  'invalid-token': 'github-auth',
  forbidden: 'github-permission',
  'not-found': 'github-not-found',
  'rate-limited': 'github-rate-limit',
  network: 'github-network',
  http: 'github-response',
  'too-large': 'github-response',
  'invalid-response': 'github-response',
};

function syncFailure(error: unknown): SyncFailure {
  if (error instanceof ReaderSyncError) return error.reason;
  if (error instanceof GitHubError) return GITHUB_FAILURES[error.code];
  return 'unknown';
}

function wipeKey(key: openpgp.PrivateKey): void {
  // Best effort: OpenPGP.js clears the key's secret parameters, but JavaScript cannot guarantee erasure.
  (key as unknown as { clearPrivateParams(): void }).clearPrivateParams();
}

/** Fails closed at once: later results of earlier operations are discarded and the key is locked. */
function invalidate(): void {
  operationEpoch++;
  reader?.session.lock();
}

async function configuredTimeout(): Promise<SessionTimeout> {
  const value = (await chrome.storage.local.get(LOCAL_KEYS.sessionTimeout))[LOCAL_KEYS.sessionTimeout];
  return isSessionTimeout(value) ? value : DEFAULT_SESSION_TIMEOUT_MS;
}

async function createSession(
  enrollment: PinnedEnrollment,
  timeoutMs: SessionTimeout,
): Promise<SecretSession<openpgp.PrivateKey>> {
  const session = new SecretSession(
    (passphrase) => unlockPrivateKey(enrollment.secretPrivateKey, passphrase),
    timeoutMs,
    Date.now,
    wipeKey,
    secretKeyStore(enrollment.deviceId, enrollment.secretPrivateKey),
  );
  await session.restore();
  return session;
}

function createCore(enrollment: PinnedEnrollment, github: GitHubReader): ReaderCore {
  return new ReaderCore(
    github,
    new RollbackStore(parseRepository(enrollment.repository), enrollment.deviceId, enrollment.masterFingerprint),
    enrollment.deviceId,
    enrollment.masterFingerprint,
    async () => openpgp.readPrivateKey({ armoredKey: enrollment.catalogPrivateKey }),
    async () => {
      throw new Error('secret unlock required');
    },
  );
}

/** The reader for the stored enrollment, created once per identity. Call only while serialized. */
async function loadReader(): Promise<Reader | null> {
  const enrollment = await readPinnedEnrollment();
  if (enrollment === null) return null;
  const identity = [enrollment.repository, enrollment.deviceId, enrollment.masterFingerprint, enrollment.token].join(
    '\n',
  );
  if (reader?.identity === identity) return reader;
  reader?.session.lock();
  reader = null;
  const session = await createSession(enrollment, await configuredTimeout());
  const github = new GitHubReader(parseRepository(enrollment.repository), enrollment.token);
  const core = createCore(enrollment, github);
  reader = { identity, deviceId: enrollment.deviceId, github, core, session, catalog: null };
  return reader;
}

/** Loads the reverified encrypted cache unless a catalog is already held. */
async function restoreCatalog(target: Reader): Promise<void> {
  if (target.catalog !== null) return;
  try {
    target.catalog = await target.core.restore();
  } catch {
    target.catalog = null;
  }
  if (target.catalog !== null) await settle(target.catalog, null);
}

/**
 * Applies the catalog's outcomes to the pending changes. A failure to save them does not make the
 * verified catalog unusable: they stay as they are, and the next sync or restore repeats this.
 */
async function settle(catalog: Catalog, held: HeldProposals): Promise<void> {
  await settlePending(catalog, held).catch(() => undefined);
}

/** Trusted entry point. A sync always locks the secret key. */
export async function syncVault(): Promise<SyncResult> {
  invalidate();
  if (reader) reader.catalog = null;
  syncsInProgress++;
  try {
    return await runSerialized(() => syncSerialized());
  } finally {
    syncsInProgress--;
  }
}

async function syncSerialized(): Promise<SyncResult> {
  if (quiesced) return { ok: false, status: 'error', reason: 'unknown' };
  let target: Reader | null = null;
  try {
    target = await loadReader();
    if (target === null) return { ok: false, status: 'pending' };
    target.catalog = null;
    const { deviceId, github } = target;
    // Unreadable pending changes are reported where they are listed, not as a failed sync.
    const held = await confirmDelivered(() => github.heldProposals(deviceId)).catch(() => null);
    target.catalog = await target.core.sync();
    await settle(target.catalog, held);
    return { ok: true, status: 'synced' };
  } catch (error) {
    const reason = syncFailure(error);
    // Offline, the reverified cache stays usable; any other failure fails closed.
    if (target !== null && reason === 'github-network') await restoreCatalog(target);
    return { ok: false, status: 'error', reason };
  }
}

/**
 * Loads the reader and the reverified encrypted catalog cache without
 * contacting GitHub, for example after Chrome restarted the worker.
 */
export async function restoreVault(): Promise<Catalog | null> {
  return runSerialized(async () => {
    if (quiesced) return null;
    const target = await loadReader();
    if (target === null) return null;
    await restoreCatalog(target);
    return target.catalog;
  });
}

export function syncedCatalog(): Catalog | null {
  return reader?.catalog ?? null;
}

/** What sending a change may use, while the queue is held. */
export type Writer = {
  deviceId: string;
  catalog: Catalog;
  github: GitHubReader;
  /** Makes both copies of a change with SK. Rejects if SK is locked or the passphrase is wrong. */
  seal(proposal: Proposal, passphrase: string | null): Promise<{ local: Uint8Array | null; outgoing: Uint8Array }>;
};

/** The writer for the last verified catalog, or null without write access. Call only while serialized. */
export async function currentWriter(): Promise<Writer | null> {
  if (quiesced) return null;
  const target = await loadReader();
  const context = target?.core.acceptedWriterContext() ?? null;
  if (!target?.catalog || context?.catalog !== target.catalog || context.catalog.access !== 'write') return null;
  const { deviceId, catalog, github, session } = target;
  const master = await parsePublicKey(context.masterPublicKey);
  return {
    deviceId,
    catalog,
    github,
    seal: (proposal, passphrase) =>
      session.withKey(passphrase, async (key) => ({
        local: proposal.op === 'delete' ? null : await sealLocal(proposal, key),
        outgoing: await encryptProposal(proposal, key, master),
      })),
  };
}

/**
 * Syncs in the middle of sending a change. Unlike syncVault it keeps SK, which the change still
 * needs, but it discards the results of reads that started before. Call only while serialized.
 */
export async function syncForSubmission(): Promise<SyncResult> {
  operationEpoch++;
  return syncSerialized();
}

export function currentReadEpoch(): number {
  return operationEpoch;
}

/** Blocks loading, clears worker state and waits for active work, before a reset removes storage. */
export async function quiesceVault(): Promise<void> {
  quiesced = true;
  invalidate();
  await runSerialized(async () => {
    invalidate();
    reader = null;
    forgetPending();
  });
  await clearStoredSecretKey();
}

/** Allows loading again after a successful reset. */
export function resumeVault(): void {
  quiesced = false;
}

export async function setSessionTimeout(timeoutMs: unknown): Promise<{ ok: boolean }> {
  if (!isSessionTimeout(timeoutMs)) return { ok: false };
  return runSerialized(async () => {
    await chrome.storage.local.set({ [LOCAL_KEYS.sessionTimeout]: timeoutMs });
    invalidate();
    const enrollment = await readPinnedEnrollment();
    if (reader !== null && enrollment !== null) reader.session = await createSession(enrollment, timeoutMs);
    return { ok: true };
  });
}

/** An unlock result counts only if no sync, lock or reader change happened meanwhile. */
function unlockStillCurrent(epoch: number): boolean {
  return epoch === operationEpoch && syncsInProgress === 0;
}

async function currentSession(): Promise<Reader['session'] | null> {
  return runSerialized(async () => (quiesced ? null : ((await loadReader())?.session ?? null)));
}

export async function unlockVault(passphrase: string): Promise<{ ok: boolean }> {
  const epoch = operationEpoch;
  if (!unlockStillCurrent(epoch)) return { ok: false };
  const session = await currentSession().catch(() => null);
  if (session === null || !unlockStillCurrent(epoch)) return { ok: false };
  const unlocked = await session.unlock(passphrase).then(
    () => true,
    () => false, // A wrong passphrase or a stale request leaves the key locked.
  );
  if (!unlocked) return { ok: false };
  if (unlockStillCurrent(epoch) && reader?.session === session) return { ok: true };
  session.lock();
  return { ok: false };
}

/** Locks the key in memory and removes any copy kept for worker restarts. */
export async function lockVault(): Promise<{ ok: true }> {
  invalidate();
  await clearStoredSecretKey();
  return { ok: true };
}

/** Called by the expiry alarm; a restarted worker may hold no session, so storage is checked too. */
export async function expireSecretSession(): Promise<void> {
  if (reader !== null && !reader.session.unlocked) reader.session.lock();
  await removeExpiredSecretKey();
}

export async function secretSessionState(): Promise<{
  ok: true;
  unlocked: boolean;
  timeoutMs: number;
  remainingMs: number;
  expiresAt: number;
}> {
  if (reader === null) await restoreVault().catch(() => null);
  const session = reader?.session;
  return {
    ok: true,
    unlocked: session?.unlocked ?? false,
    timeoutMs: await configuredTimeout(),
    remainingMs: session?.remainingMs ?? 0,
    expiresAt: session?.deadline ?? 0,
  };
}

/** Decrypts one entry of the verified catalog, or returns null if locked, stale or not readable. */
export async function readEntry(entryId: string, passphrase: string | null = null): Promise<VerifiedEntry | null> {
  const target = reader;
  if (!target?.catalog?.entries.some((entry) => entry.id === entryId)) return null;
  const session = target.session;
  try {
    const entry = await session.withKey(passphrase, (key) => target.core.entry(entryId, key));
    return reader === target && target.session === session ? entry : null;
  } catch {
    return null;
  }
}

/**
 * Opens this device's own copy of a pending change, or returns null. It is not approved content, and
 * readEntry never returns it. Every check of "Local changes" in docs/core.md comes first.
 */
export async function readLocalChange(
  proposalId: string,
  passphrase: string | null = null,
): Promise<VerifiedEntry | null> {
  const target = reader;
  const change = currentPending().find((item) => item.proposalId === proposalId && item.hasLocal);
  if (!target?.catalog || change === undefined) return null;
  const session = target.session;
  try {
    const copy = await readPendingCopy('local', proposalId);
    if (copy === null) return null;
    const proposal = await session.withKey(passphrase, (key) => openLocal(copy, key));
    if (reader !== target || target.session !== session) return null;
    return isRecordedChange(proposal, change, target.deviceId)
      ? { id: proposal.entry.id, path: proposal.entry.path, fields: proposal.entry.fields ?? [] }
      : null;
  } catch {
    return null;
  }
}

/** A copy is only valid for the record it was stored under. */
function isRecordedChange(proposal: Proposal, change: PendingChange, deviceId: string): boolean {
  const names = (proposal.entry.fields ?? []).map((field) => field.name);
  return (
    proposal.op !== 'delete' &&
    proposal.device_id === deviceId &&
    proposal.id === change.proposalId &&
    proposal.op === change.op &&
    proposal.seq === change.seq &&
    proposal.entry.id === change.entryId &&
    proposal.entry.path === change.path &&
    proposal.base_sha256 === change.baseSha256 &&
    names.length === change.fields.length &&
    names.every((name, index) => name === change.fields[index])
  );
}

/** One field's value; an `otp` field yields the current code, never the seed. */
export async function readFieldValue(
  source: { entryId: string } | { proposalId: string },
  fieldName: string,
  passphrase: string | null = null,
): Promise<string | null> {
  // The caller names the source, and a failed read never falls back to the other one.
  const entry = await ('entryId' in source
    ? readEntry(source.entryId, passphrase)
    : readLocalChange(source.proposalId, passphrase));
  const field = entry?.fields.find((item) => item.name === fieldName);
  if (field === undefined) return null;
  if (fieldName !== 'otp') return field.value;
  return otpCode(field.value, new Date()).catch(() => null);
}
