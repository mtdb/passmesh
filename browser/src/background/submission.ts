// Sending this device's changes to the master, in the order of docs/core.md,
// "Pending changes": check, save the change with both copies, push, then
// record the result. Each operation holds the worker's queue from the first
// check to the last write, so a sync, a new token or a reset cannot run in the
// middle, and a request that a reset made stale writes nothing.

import { type Catalog, type Proposal, parseProposal } from '../core/format.js';
import type { Delivery } from '../core/github.js';
import { isUnresolved, type PendingOperation, type PendingState } from '../shared/pending.js';
import type { TextField } from '../shared/stored-text.js';
import { runIfCurrent } from './lifecycle.js';
import {
  addPending,
  currentPending,
  finishPendingWork,
  loadPending,
  MAX_WAITING_PROPOSALS,
  type PendingChange,
  PendingStorageError,
  readPendingCopy,
  removePending,
  reserveProposalSequence,
  setPendingState,
} from './proposal-state.js';
import { currentWriter, syncForSubmission, type Writer } from './sync.js';

export type ChangeRequest = {
  op: PendingOperation;
  /** The entry to update or delete; null for a create. */
  entryId: string | null;
  /** The path of a new entry; an existing entry keeps its own. */
  path: string;
  fields: TextField[] | null;
  /** The hash of the version the user saw. A sync since then must not replace it. */
  baseSha256: string | null;
  /** The unapplied change that this one replaces. */
  replaces: string | null;
  /** A site to link a new entry to. */
  origin: string | null;
  passphrase: string | null;
};

export type SubmitFailure =
  | 'not-allowed'
  | 'invalid'
  | 'entry-missing'
  | 'entry-pending'
  | 'undelivered'
  | 'too-many-pending'
  | 'locked'
  | 'storage-full'
  | 'not-sent'
  | 'sync-failed'
  | 'failed';
export type SubmitResult =
  | { ok: true; proposalId: string; entryId: string; state: PendingState | 'applied' }
  | { ok: false; reason: SubmitFailure };

class SubmissionError extends Error {
  constructor(readonly reason: SubmitFailure) {
    super(reason);
    this.name = 'SubmissionError';
  }
}

/** Saves and pushes one change. A failure means that nothing was published and no new change is kept. */
export function submitChange(request: ChangeRequest, epoch: number): Promise<SubmitResult> {
  return submission(epoch, async () => {
    let checked = await checkChange(request);
    if (currentPending().some((change) => change.state === 'sending')) {
      // The master could process this change first and then refuse the earlier one as a replay.
      const synced = await syncForSubmission();
      // Offline, the change stays undelivered, which is what the user can act on.
      if (!synced.ok && !(synced.status === 'error' && synced.reason === 'github-network'))
        throw new SubmissionError('sync-failed');
      checked = await checkChange(request);
      if (currentPending().some((change) => change.state === 'sending')) throw new SubmissionError('undelivered');
    }
    return saveAndPush(request, checked);
  });
}

/** Pushes an unconfirmed change again with the same bytes, without SK, unless it did arrive. */
export function resendChange(proposalId: string, epoch: number): Promise<SubmitResult> {
  return submission(epoch, async () => {
    const change = await findChange(proposalId);
    const synced = await syncForSubmission();
    if (!synced.ok) throw new SubmissionError('sync-failed');
    const current = currentPending().find((item) => item.proposalId === proposalId);
    if (current?.state !== 'sending') return sent(change, current?.state ?? 'applied');
    const writer = await requireWriter();
    const outgoing = await readPendingCopy('outgoing', proposalId);
    if (outgoing === null) throw new SubmissionError('failed');
    // A refusal keeps the change: no editor holds its text.
    return sent(change, await recordDelivery(change, await push(writer, proposalId, outgoing)));
  });
}

/** Deletes a change that was not applied or not confirmed. It cannot recall a push that arrives later. */
export function discardChange(proposalId: string, epoch: number): Promise<{ ok: boolean }> {
  return runIfCurrent(epoch, async () => {
    const change = (await loadPending()).find((item) => item.proposalId === proposalId);
    if (change === undefined || change.state === 'waiting') return { ok: false };
    await removePending(proposalId);
    return { ok: true };
  }).catch(() => ({ ok: false }));
}

async function submission(epoch: number, operation: () => Promise<SubmitResult>): Promise<SubmitResult> {
  try {
    return await runIfCurrent(epoch, operation);
  } catch (error) {
    if (error instanceof SubmissionError) return { ok: false, reason: error.reason };
    return { ok: false, reason: error instanceof PendingStorageError ? 'storage-full' : 'failed' };
  }
}

function sent(change: PendingChange, state: PendingState | 'applied'): SubmitResult {
  return { ok: true, proposalId: change.proposalId, entryId: change.entryId, state };
}

async function findChange(proposalId: string): Promise<PendingChange> {
  const change = (await loadPending()).find((item) => item.proposalId === proposalId);
  if (change === undefined) throw new SubmissionError('entry-missing');
  return change;
}

async function requireWriter(): Promise<Writer> {
  const writer = await currentWriter();
  if (writer === null) throw new SubmissionError('not-allowed');
  return writer;
}

type CheckedChange = { writer: Writer; draft: Proposal; replaced: PendingChange | null };

/** Every check that needs no network. The draft has no sequence of its own yet. */
async function checkChange(request: ChangeRequest): Promise<CheckedChange> {
  const writer = await requireWriter();
  const draft = draftProposal(request, writer);
  const pending = await loadPending();
  const replaced = pending.find((change) => change.proposalId === request.replaces) ?? null;
  if (request.replaces !== null && (replaced === null || isUnresolved(replaced))) throw new SubmissionError('invalid');
  const unresolved = pending.filter(isUnresolved);
  if (unresolved.some((change) => sameTarget(change, draft))) throw new SubmissionError('entry-pending');
  if (unresolved.length >= MAX_WAITING_PROPOSALS) throw new SubmissionError('too-many-pending');
  return { writer, draft, replaced };
}

function sameTarget(change: PendingChange, draft: Proposal): boolean {
  if (draft.op === 'create') return change.op === 'create' && change.path === draft.entry.path;
  return change.entryId === draft.entry.id;
}

function draftProposal(request: ChangeRequest, writer: Writer): Proposal {
  const target = changeTarget(request, writer.catalog);
  if (target === null) throw new SubmissionError('entry-missing');
  const draft = {
    schema: 1,
    kind: 'proposal',
    id: crypto.randomUUID(),
    device_id: writer.deviceId,
    seq: 1,
    op: request.op,
    entry: { ...target, ...(request.op === 'delete' ? {} : { fields: request.fields }) },
    ...(request.op === 'create' ? {} : { base_sha256: request.baseSha256 }),
  };
  try {
    return parseProposal(new TextEncoder().encode(JSON.stringify(draft)));
  } catch {
    throw new SubmissionError('invalid');
  }
}

function changeTarget(request: ChangeRequest, catalog: Catalog): { id: string; path: string } | null {
  if (request.op === 'create') return { id: crypto.randomUUID(), path: request.path };
  const entry = catalog.entries.find((item) => item.id === request.entryId);
  return entry === undefined ? null : { id: entry.id, path: entry.path };
}

async function saveAndPush(request: ChangeRequest, { writer, draft, replaced }: CheckedChange): Promise<SubmitResult> {
  const proposal: Proposal = { ...draft, seq: await reserveProposalSequence() };
  const copies = await writer.seal(proposal, request.passphrase).catch(() => {
    throw new SubmissionError('locked');
  });
  const change = pendingRecord(proposal, request, replaced);
  await addPending(change, copies);
  let delivery: Delivery;
  try {
    delivery = await push(writer, proposal.id, copies.outgoing);
  } catch (error) {
    // The editor still has the text, and a change that this one was replacing is shown again.
    await removePending(proposal.id);
    throw error;
  }
  return sent(change, await recordDelivery(change, delivery));
}

function pendingRecord(proposal: Proposal, request: ChangeRequest, replaced: PendingChange | null): PendingChange {
  const origins = request.origin === null ? (replaced?.origins ?? []) : [request.origin];
  return {
    proposalId: proposal.id,
    op: proposal.op,
    entryId: proposal.entry.id,
    path: proposal.entry.path,
    seq: proposal.seq,
    ...(proposal.base_sha256 === undefined ? {} : { baseSha256: proposal.base_sha256 }),
    fields: (proposal.entry.fields ?? []).map((field) => field.name),
    state: 'sending',
    hasLocal: proposal.op !== 'delete',
    origins: proposal.op === 'create' ? origins : [],
    ...(replaced === null ? {} : { replaces: replaced.proposalId }),
  };
}

async function push(writer: Writer, proposalId: string, outgoing: Uint8Array): Promise<Delivery> {
  try {
    return await writer.github.pushProposal(writer.deviceId, proposalId, outgoing);
  } catch {
    throw new SubmissionError('not-sent');
  }
}

/** Saves the result of a push. If that fails the change stays `sending`, and the next sync corrects it. */
async function recordDelivery(change: PendingChange, delivery: Delivery): Promise<PendingState> {
  try {
    if (delivery === 'uncertain') {
      await finishPendingWork();
      return 'sending';
    }
    await setPendingState(change.proposalId, 'waiting');
    return 'waiting';
  } catch {
    return 'sending';
  }
}
