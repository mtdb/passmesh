// The records of this device's own proposals, from before the push until the
// change is applied or discarded (docs/core.md, "Pending changes"). The list
// is encrypted to CK and holds names only. Each change's local and outgoing
// copies have their own keys, so listing does not load them. Except for
// currentPending, call these functions only while serialized (lifecycle.ts).

import * as openpgp from 'openpgp';
import { decodeBase64, encodeBase64 } from '../core/base64.js';
import { type ProposalOutcome, validName, validPath } from '../core/format.js';
import { hasExactKeys, isRecord, isUuid } from '../shared/guards.js';
import {
  type ApprovedEntry,
  type ChangeView,
  changeNote,
  PENDING_STATES,
  type PendingOperation,
  type PendingState,
} from '../shared/pending.js';
import { LOCAL_KEYS, pendingCopyKeys } from '../shared/storage-keys.js';
import { readPendingEnrollment } from './enrollment-store.js';
import { canonicalHttpsOrigin, isHttpsOrigin } from './origin-mappings.js';

export type PendingChange = {
  proposalId: string;
  op: PendingOperation;
  entryId: string;
  path: string;
  seq: number;
  /** Absent for a create, and in records from before local copies. */
  baseSha256?: string;
  fields: string[];
  state: PendingState;
  hasLocal: boolean;
  /** The sites a pending create is linked to; links to other entries are in origin-mappings.ts. */
  origins: string[];
  /** The unapplied change that this one replaces. It is hidden now and deleted once this one is not refused. */
  replaces?: string;
};
type ChangeList = {
  version: 2;
  changes: PendingChange[];
  /** Changes whose copies are being deleted, so that an interruption leaves none behind. */
  removed: string[];
};

/** The number of proposals the master accepts on one inbox branch. */
export const MAX_WAITING_PROPOSALS = 100;

/**
 * The most that copies of pending changes may take of the 10 MB that Chrome allows the extension. The
 * two copies of the largest possible entry take 2.8 MB, and a catalog of 10,000 entries about 3 MB.
 */
export const MAX_PENDING_BYTES = 4 * 1024 * 1024;

export class PendingStorageError extends Error {
  constructor() {
    super('pending changes cannot be saved');
    this.name = 'PendingStorageError';
  }
}

const NONE: readonly PendingChange[] = [];
let cached: { stored: unknown; list: ChangeList; visible: readonly PendingChange[] } | null = null;

/**
 * The changes last read or written, without those being replaced. The array is replaced whenever a
 * change is, so its identity tells whether a fill request still matches what the user saw.
 */
export function currentPending(): readonly PendingChange[] {
  return cached?.visible ?? NONE;
}

/** False until the stored changes were read once; this worker is the only writer after that. */
export function isPendingLoaded(): boolean {
  return cached !== null;
}

/** The current changes as trusted pages and the fill provider use them. Without a catalog they have no note. */
export function pendingViews(entries: readonly ApprovedEntry[] | null): ChangeView[] {
  return currentPending().map((change) => {
    const { proposalId, op, entryId, path, fields, state, hasLocal, origins } = change;
    const note = entries === null ? null : changeNote(change, entries);
    return { proposalId, op, entryId, path, fields, state, hasLocal, note, origins };
  });
}

/** Forgets the names in memory, for a reset. */
export function forgetPending(): void {
  cached = null;
}

/** Use only the master's explicit outcome; an evicted result is unknown. */
export function proposalOutcome(seq: number, outcomes: readonly ProposalOutcome[]): PendingState | 'applied' {
  return outcomes.find((item) => item.seq === seq)?.status ?? 'unknown';
}

/** Reserve and persist the next sequence before any network operation starts. */
export async function reserveProposalSequence(): Promise<number> {
  const stored = (await chrome.storage.local.get(LOCAL_KEYS.proposalSequence))[LOCAL_KEYS.proposalSequence];
  const next = stored === undefined ? 1 : Number(stored);
  if (!Number.isSafeInteger(next) || next < 1 || next >= Number.MAX_SAFE_INTEGER)
    throw new Error('proposal sequence unavailable');
  await writeStorage({ [LOCAL_KEYS.proposalSequence]: next + 1 });
  return next;
}

export async function loadPending(): Promise<readonly PendingChange[]> {
  await readList();
  return currentPending();
}

/** Saves a new change with its copies in one write, or throws PendingStorageError and saves nothing. */
export async function addPending(
  change: PendingChange,
  copies: { local: Uint8Array | null; outgoing: Uint8Array },
): Promise<void> {
  if (!isPendingChange(change) || change.hasLocal !== (copies.local !== null))
    throw new Error('invalid pending change');
  const list = await readList();
  const keys = pendingCopyKeys(change.proposalId);
  const items: Record<string, string> = { [keys.outgoing]: encodeBase64(copies.outgoing) };
  if (copies.local !== null) items[keys.local] = encodeBase64(copies.local);
  const size = Object.values(items).reduce((total, item) => total + item.length, 0);
  if (size + (await storedCopySize(list)) > MAX_PENDING_BYTES) throw new PendingStorageError();
  await writeList({ ...list, changes: [...list.changes, change] }, items);
}

/** Saves a new state. It also deletes a replaced change, and the outgoing copy once it is not needed. */
export async function setPendingState(proposalId: string, state: PendingState): Promise<void> {
  const list = await readList();
  const replaced = list.changes.find((item) => item.proposalId === proposalId)?.replaces;
  const changes = list.changes
    .filter((item) => item.proposalId !== replaced)
    .map((item) => (item.proposalId === proposalId ? { ...withoutReplaces(item), state } : item));
  await writeList({ ...list, changes, removed: [...list.removed, ...(replaced === undefined ? [] : [replaced])] });
  if (state !== 'sending') await chrome.storage.local.remove(pendingCopyKeys(proposalId).outgoing);
  await removeCopies();
}

/** Deletes a change. One that it was replacing is shown again. */
export async function removePending(proposalId: string): Promise<void> {
  const list = await readList();
  const changes = list.changes.filter((item) => item.proposalId !== proposalId);
  await writeList({ ...list, changes, removed: [...list.removed, proposalId] });
  await removeCopies();
}

/** Finishes what an interruption left: replaced changes, and copies that are not needed. */
export async function finishPendingWork(): Promise<void> {
  const replacing = (await readList()).changes.filter((item) => item.replaces !== undefined);
  for (const item of replacing) await setPendingState(item.proposalId, item.state);
  const delivered = currentPending().filter((item) => item.state !== 'sending');
  if (delivered.length > 0)
    await chrome.storage.local.remove(delivered.map((item) => pendingCopyKeys(item.proposalId).outgoing));
  await removeCopies();
}

/** Links a pending create to exactly one more origin, or removes it. False if there is no such create. */
export async function changePendingOrigin(entryId: string, origin: string, change: 'set' | 'remove'): Promise<boolean> {
  const canonical = canonicalHttpsOrigin(origin);
  const list = await readList();
  const target = currentPending().find((item) => item.op === 'create' && item.entryId === entryId);
  if (target === undefined) return false;
  const origins = target.origins.filter((item) => item !== canonical);
  if (change === 'set') origins.push(canonical);
  await writeList({
    ...list,
    changes: list.changes.map((item) => (item.proposalId === target.proposalId ? { ...item, origins } : item)),
  });
  return true;
}

export async function readPendingCopy(kind: 'local' | 'outgoing', proposalId: string): Promise<Uint8Array | null> {
  const key = pendingCopyKeys(proposalId)[kind];
  const stored = (await chrome.storage.local.get(key))[key];
  return typeof stored === 'string' ? decodeBase64(stored) : null;
}

async function storedCopySize(list: ChangeList): Promise<number> {
  const keys = list.changes.flatMap(({ proposalId }) => Object.values(pendingCopyKeys(proposalId)));
  if (keys.length === 0) return 0;
  return Object.values(await chrome.storage.local.get(keys)).reduce<number>(
    (total, item) => total + (typeof item === 'string' ? item.length : 0),
    0,
  );
}

async function removeCopies(): Promise<void> {
  const list = await readList();
  if (list.removed.length === 0) return;
  await chrome.storage.local.remove(list.removed.flatMap((id) => Object.values(pendingCopyKeys(id))));
  await writeList({ ...list, removed: [] });
}

function withoutReplaces({ replaces: _replaced, ...change }: PendingChange): PendingChange {
  return change;
}

async function readList(): Promise<ChangeList> {
  const stored = (await chrome.storage.local.get(LOCAL_KEYS.pendingProposals))[LOCAL_KEYS.pendingProposals];
  if (cached === null || cached.stored !== stored) remember(stored, await decryptList(stored));
  return (cached as NonNullable<typeof cached>).list;
}

function remember(stored: unknown, list: ChangeList): void {
  const replaced = new Set(list.changes.map((item) => item.replaces));
  cached = { stored, list, visible: list.changes.filter((item) => !replaced.has(item.proposalId)) };
}

async function decryptList(stored: unknown): Promise<ChangeList> {
  if (stored === undefined) return { version: 2, changes: [], removed: [] };
  if (typeof stored !== 'string') throw new Error('pending proposal state invalid');
  const enrollment = await readPendingEnrollment();
  if (enrollment === null) throw new Error('enrollment missing');
  const privateKey = await openpgp.readPrivateKey({ armoredKey: enrollment.catalogPrivateKey });
  const message = await openpgp.readMessage({ armoredMessage: stored });
  const result = await openpgp.decrypt({ message, decryptionKeys: privateKey, format: 'utf8' });
  let decoded: unknown;
  try {
    decoded = JSON.parse(result.data);
  } catch {
    throw new Error('pending proposal state invalid');
  }
  const list = Array.isArray(decoded) ? upgradeList(decoded) : decoded;
  if (!isChangeList(list)) throw new Error('pending proposal state invalid');
  return list;
}

/** Records from before local copies: they were delivered, and offer no values. */
function upgradeList(items: unknown[]): unknown {
  const changes = items.map((item) => {
    if (!isRecord(item)) return item;
    const { linkedOrigin, ...rest } = item;
    return {
      ...rest,
      fields: [],
      state: 'waiting',
      hasLocal: false,
      origins: linkedOrigin === undefined ? [] : [linkedOrigin],
    };
  });
  return { version: 2, changes, removed: [] };
}

async function writeList(list: ChangeList, copies: Record<string, string> = {}): Promise<void> {
  const enrollment = await readPendingEnrollment();
  if (enrollment === null) throw new Error('enrollment missing');
  const publicKey = await openpgp.readKey({ armoredKey: enrollment.catalogPublicKey });
  const message = await openpgp.createMessage({ text: JSON.stringify(list) });
  const encrypted = await openpgp.encrypt({ message, encryptionKeys: publicKey, format: 'armored' });
  await writeStorage({ ...copies, [LOCAL_KEYS.pendingProposals]: encrypted });
  remember(encrypted, list);
}

async function writeStorage(items: Record<string, unknown>): Promise<void> {
  try {
    await chrome.storage.local.set(items);
  } catch {
    // Chrome rejects the whole write, for example when the extension's quota is used up.
    throw new PendingStorageError();
  }
}

function isChangeList(value: unknown): value is ChangeList {
  return (
    isRecord(value) &&
    hasExactKeys(value, ['version', 'changes', 'removed']) &&
    value.version === 2 &&
    Array.isArray(value.changes) &&
    value.changes.every(isPendingChange) &&
    Array.isArray(value.removed) &&
    value.removed.every(isUuid)
  );
}

function isPendingChange(value: unknown): value is PendingChange {
  return isRecord(value) && hasIdentity(value) && hasDetails(value) && hasLocalDetails(value);
}

function hasIdentity(item: Record<string, unknown>): boolean {
  return isUuid(item.proposalId) && isUuid(item.entryId) && (item.replaces === undefined || isUuid(item.replaces));
}

function hasDetails(item: Record<string, unknown>): boolean {
  return (
    ['create', 'update', 'delete'].includes(item.op as string) &&
    validPath(item.path) &&
    Number.isSafeInteger(item.seq) &&
    (item.seq as number) > 0 &&
    (item.baseSha256 === undefined || /^[0-9a-f]{64}$/.test(String(item.baseSha256)))
  );
}

function hasLocalDetails(item: Record<string, unknown>): boolean {
  return (
    (PENDING_STATES as readonly unknown[]).includes(item.state) &&
    typeof item.hasLocal === 'boolean' &&
    Array.isArray(item.fields) &&
    item.fields.every(validName) &&
    Array.isArray(item.origins) &&
    item.origins.every(isHttpsOrigin)
  );
}
