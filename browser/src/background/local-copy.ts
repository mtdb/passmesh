// Opens this device's own copy of a pending change. It is not approved
// content: every check of "Local changes" in docs/core.md comes first.

import type * as openpgp from 'openpgp';
import { openLocal } from '../core/crypto.js';
import type { Proposal } from '../core/format.js';
import { type PendingChange, readPendingCopy } from './proposal-state.js';

/** Reads the copy, opens it with the key that `withKey` gives, and rejects anything but the recorded change. */
export async function openRecordedCopy(
  change: PendingChange,
  deviceId: string,
  withKey: (use: (key: openpgp.PrivateKey) => Promise<Proposal>) => Promise<Proposal>,
): Promise<Proposal> {
  const copy = await readPendingCopy('local', change.proposalId);
  if (copy === null) throw new Error('local copy missing');
  const proposal = await withKey((key) => openLocal(copy, key));
  if (!isRecordedChange(proposal, change, deviceId)) throw new Error('local copy invalid');
  return proposal;
}

/** A copy is only valid for the record it was stored under. */
function isRecordedChange(proposal: Proposal, change: PendingChange, deviceId: string): boolean {
  if (proposal.op === 'delete' || proposal.device_id !== deviceId) return false;
  const { id, op, seq, entry, base_sha256 } = proposal;
  const signed = [id, op, seq, entry.id, entry.path, base_sha256, ...(entry.fields ?? []).map(({ name }) => name)];
  const { proposalId, entryId, path, baseSha256, fields } = change;
  const recorded = [proposalId, change.op, change.seq, entryId, path, baseSha256, ...fields];
  return signed.length === recorded.length && signed.every((value, index) => value === recorded[index]);
}
