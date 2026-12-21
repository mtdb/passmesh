import * as openpgp from 'openpgp';
import type { ProposalOutcome } from '../core/format.js';
import { LOCAL_KEYS } from '../shared/storage-keys.js';
import { readPendingEnrollment } from './enrollment-store.js';

export type PendingProposal = {
  proposalId: string;
  op: 'create' | 'update' | 'delete';
  entryId: string;
  path: string;
  seq: number;
  linkedOrigin?: string;
};
export type ProposalResolution = 'pending' | 'applied' | 'not-applied' | 'unknown';
export type ProposalNotice = 'not-applied' | 'unknown';

/** Use only the master's explicit outcome; an evicted result is unknown. */
export function proposalResolution(
  seq: number,
  through: number,
  outcomes: readonly ProposalOutcome[],
): ProposalResolution {
  if (seq > through) return 'pending';
  const outcome = outcomes.find((item) => item.seq === seq);
  if (outcome === undefined) return 'unknown';
  return outcome.status === 'applied' ? 'applied' : 'not-applied';
}

let stateQueue: Promise<unknown> = Promise.resolve();

/**
 * Runs one read-modify-write of proposal state at a time. Two proposals saved
 * together would otherwise reserve the same sequence, and a sync resolving the
 * list could overwrite a record added meanwhile.
 */
function withProposalState<Result>(operation: () => Promise<Result>): Promise<Result> {
  const run = stateQueue.then(operation);
  stateQueue = run.catch(() => undefined);
  return run;
}

/** The number of proposals the master accepts on one inbox branch. */
export const MAX_WAITING_PROPOSALS = 100;

/** True while fewer than MAX_WAITING_PROPOSALS proposals await the master. */
export async function canAddProposal(through: number): Promise<boolean> {
  const waiting = (await pendingProposals()).filter((item) => item.seq > through);
  return waiting.length < MAX_WAITING_PROPOSALS;
}

/** Reserve and persist the next sequence before any network operation starts. */
export function reserveProposalSequence(): Promise<number> {
  return withProposalState(reserveSequence);
}

async function reserveSequence(): Promise<number> {
  const stored = (await chrome.storage.local.get(LOCAL_KEYS.proposalSequence))[LOCAL_KEYS.proposalSequence];
  const next = stored === undefined ? 1 : Number(stored);
  if (!Number.isSafeInteger(next) || next < 1 || next >= Number.MAX_SAFE_INTEGER)
    throw new Error('proposal sequence unavailable');
  await chrome.storage.local.set({ [LOCAL_KEYS.proposalSequence]: next + 1 });
  return next;
}

export async function pendingProposals(): Promise<PendingProposal[]> {
  const stored = (await chrome.storage.local.get(LOCAL_KEYS.pendingProposals))[LOCAL_KEYS.pendingProposals];
  if (stored === undefined) return [];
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
  if (!Array.isArray(decoded) || !decoded.every(isPendingProposal)) throw new Error('pending proposal state invalid');
  return decoded;
}

export async function addPendingProposal(proposal: PendingProposal): Promise<void> {
  if (!isPendingProposal(proposal)) throw new Error('invalid pending proposal');
  await withProposalState(async () => {
    const current = await pendingProposals();
    await writeEncrypted([...current.filter((item) => item.proposalId !== proposal.proposalId), proposal]);
  });
}

/** Record an exact site origin on an encrypted pending create until it is published. */
export async function linkPendingCreate(entryId: string, origin: string): Promise<boolean> {
  if (!isHttpsOrigin(origin)) return false;
  return withProposalState(async () => {
    const current = await pendingProposals();
    const index = current.findIndex((item) => isMatchingCreate(item, entryId));
    if (index < 0) return false;
    const updated = current.map((item, itemIndex) => (itemIndex === index ? { ...item, linkedOrigin: origin } : item));
    await writeEncrypted(updated);
    return true;
  });
}

function isMatchingCreate(item: PendingProposal, entryId: string): boolean {
  return item.op === 'create' && item.entryId === entryId;
}

export async function resolvePendingProposals(through: number): Promise<PendingProposal[]> {
  if (!Number.isSafeInteger(through) || through < 0) throw new Error('invalid proposal sequence');
  return withProposalState(async () => {
    const current = await pendingProposals();
    const resolved = current.filter((item) => item.seq <= through);
    await writeEncrypted(current.filter((item) => item.seq > through));
    return resolved;
  });
}

export async function setProposalNotice(notice: ProposalNotice = 'not-applied'): Promise<void> {
  await chrome.storage.local.set({ [LOCAL_KEYS.proposalNotice]: notice });
}

export async function takeProposalNotice(): Promise<ProposalNotice | null> {
  const stored = (await chrome.storage.local.get(LOCAL_KEYS.proposalNotice))[LOCAL_KEYS.proposalNotice];
  if (stored === 'not-applied' || stored === 'unknown') {
    await chrome.storage.local.remove(LOCAL_KEYS.proposalNotice);
    return stored;
  }
  // Read notices written by the previous boolean-only implementation.
  if (stored === true) {
    await chrome.storage.local.remove(LOCAL_KEYS.proposalNotice);
    return 'not-applied';
  }
  return null;
}

async function writeEncrypted(proposals: PendingProposal[]): Promise<void> {
  const enrollment = await readPendingEnrollment();
  if (enrollment === null) throw new Error('enrollment missing');
  const publicKey = await openpgp.readKey({ armoredKey: enrollment.catalogPublicKey });
  const message = await openpgp.createMessage({ text: JSON.stringify(proposals) });
  const encrypted = await openpgp.encrypt({ message, encryptionKeys: publicKey, format: 'armored' });
  await chrome.storage.local.set({ [LOCAL_KEYS.pendingProposals]: encrypted });
}

function isPendingProposal(value: unknown): value is PendingProposal {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  return hasPendingIdentity(item) && hasPendingDetails(item);
}

function hasPendingIdentity(item: Record<string, unknown>): boolean {
  return (
    typeof item.proposalId === 'string' &&
    /^[0-9a-f-]{36}$/.test(item.proposalId) &&
    typeof item.entryId === 'string' &&
    /^[0-9a-f-]{36}$/.test(item.entryId)
  );
}

function hasPendingDetails(item: Record<string, unknown>): boolean {
  return (
    validPendingOperation(item.op) &&
    typeof item.path === 'string' &&
    validPendingSequence(item.seq) &&
    (item.linkedOrigin === undefined || isHttpsOrigin(item.linkedOrigin))
  );
}

function validPendingOperation(value: unknown): value is PendingProposal['op'] {
  return value === 'create' || value === 'update' || value === 'delete';
}

function validPendingSequence(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isHttpsOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value && url.pathname === '/' && !url.search && !url.hash;
  } catch {
    return false;
  }
}
