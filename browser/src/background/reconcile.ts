// Gives pending changes the state that this device's inbox branch and the
// verified catalog prove. The inbox is read before the catalog: the master
// publishes first and then deletes the branch, so the opposite order could
// miss a processed proposal. Call these functions only while serialized.

import type { Catalog } from '../core/format.js';
import { isUnresolved, type PendingState } from '../shared/pending.js';
import { originMappings } from './origin-mappings.js';
import {
  finishPendingWork,
  loadPending,
  type PendingChange,
  proposalOutcome,
  removePending,
  setPendingState,
} from './proposal-state.js';

/** The proposals on the inbox branch, or null if it was not read; then a missing one means nothing. */
export type HeldProposals = ReadonlySet<string> | null;

/** Reads the inbox branch if a change may be on it, and marks what it holds as delivered. */
export async function confirmDelivered(readInbox: () => Promise<ReadonlySet<string>>): Promise<HeldProposals> {
  if (!(await loadPending()).some(isUnresolved)) return null;
  // A sync must work without the inbox; an unread one only leaves the states as they are.
  const held = await readInbox().catch(() => null);
  if (held === null) return null;
  for (const change of await loadPending())
    if (change.state === 'sending' && held.has(change.proposalId)) await setPendingState(change.proposalId, 'waiting');
  return held;
}

/** Applies the outcomes of `catalog`. Repeating it after an interruption is harmless. */
export async function settlePending(catalog: Catalog, held: HeldProposals): Promise<void> {
  await finishPendingWork();
  for (const change of await loadPending()) {
    const state = settledState(change, catalog, held);
    if (state === 'applied') {
      // The links are saved before the record that holds them is deleted.
      await keepLinks(change, catalog);
      await removePending(change.proposalId);
    } else if (state !== change.state) await setPendingState(change.proposalId, state);
  }
}

function settledState(change: PendingChange, catalog: Catalog, held: HeldProposals): PendingState | 'applied' {
  if (change.state === 'conflict' || change.state === 'rejected') return change.state;
  if (change.seq <= catalog.proposals_through) return proposalOutcome(change.seq, catalog.proposal_outcomes);
  if (held === null) return change.state;
  if (held.has(change.proposalId)) return 'waiting';
  // Neither on the branch nor processed: the master deletes unreadable proposals without an outcome.
  return change.state === 'waiting' ? 'unknown' : change.state;
}

/** Turns the links of an applied new entry into normal ones. */
async function keepLinks(change: PendingChange, catalog: Catalog): Promise<void> {
  if (!catalog.entries.some((entry) => entry.id === change.entryId && entry.path === change.path)) return;
  for (const origin of change.origins) await originMappings.set(origin, change.entryId, change.path);
}
