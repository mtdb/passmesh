// The words for a pending change: its state, what will happen to it and why
// one could not be sent. They never include a value.

import type { ChangeView, PendingNote, PendingOperation, PendingState } from '../shared/pending.js';
import { isRecord } from './api.js';

const STATES: Record<PendingState, string> = {
  sending: 'Delivery not confirmed',
  waiting: 'Waiting for master',
  conflict: 'Not applied: the entry changed before the master reviewed it',
  rejected: 'Not applied: the master rejected it',
  unknown: 'Result unknown',
};

export function stateLabel(change: { op: PendingOperation; state: PendingState }): string {
  return change.op === 'delete' && change.state === 'waiting' ? 'Deletion pending' : STATES[change.state];
}

const NOTES: Record<PendingNote, string> = {
  collision: 'Another entry now has this path, so this change will be rejected.',
  'base-changed': 'The approved entry may have changed since, so this change may conflict.',
  missing: 'The approved entry is no longer shared with this browser.',
};

/** What will happen to a change that the catalog no longer fits, or null. */
export function noteText(change: ChangeView): string | null {
  const decided = change.state !== 'sending' && change.state !== 'waiting';
  return change.note === null || decided ? null : NOTES[change.note];
}

export const OPERATIONS: Record<PendingOperation, string> = {
  create: 'New entry',
  update: 'Edited entry',
  delete: 'Deletion',
};

export function sentText(state: unknown): string {
  return state === 'sending'
    ? 'Saved in this browser, but its delivery is not confirmed. Sync to check it, or try again from the unapplied changes.'
    : 'Waiting for master.';
}

const FAILURES: Record<string, string> = {
  'too-many-pending': 'Too many changes are waiting for the master. Apply them on the master, sync, and try again.',
  'entry-pending': 'This entry already has a change waiting for the master.',
  'entry-missing': 'This entry is no longer in the catalog. Sync and check it.',
  undelivered: 'An earlier change is not confirmed. Try it again or discard it in the unapplied changes first.',
  'storage-full':
    'This browser has no space left to save the change, so it was not sent. Discard unapplied changes and try again.',
  'not-sent':
    'GitHub did not accept the change, so it was not sent. Check your connection and the token’s write access.',
  'sync-failed': 'Could not check an earlier change. Sync and try again.',
  locked: 'Could not send this change. Check the passphrase and try again.',
};

/** Why a change was not sent. `result` is the worker's answer, or null if there was none. */
export function submitFailureText(result: unknown): string {
  const reason = isRecord(result) && typeof result.reason === 'string' ? result.reason : '';
  return Object.hasOwn(FAILURES, reason)
    ? (FAILURES[reason] as string)
    : 'Could not send this change. Check write access and try again.';
}
