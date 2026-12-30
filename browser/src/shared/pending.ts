// What a writer's own pending changes mean for the entries it is shown. The
// worker, its fill provider and the trusted pages share these rules, which
// docs/core.md defines in "Pending changes". Nothing here holds a value.

/** `sending` is saved but its delivery is not confirmed; an applied change has no state. */
export const PENDING_STATES = ['sending', 'waiting', 'conflict', 'rejected', 'unknown'] as const;
export type PendingState = (typeof PENDING_STATES)[number];
export type PendingOperation = 'create' | 'update' | 'delete';

/** What the verified catalog says about a change that the master has not decided. */
export type PendingNote =
  /** The path of a new entry belongs to an approved entry: it will be rejected. */
  | 'collision'
  /** The approved entry has another file since: the change conflicts if its content differs. */
  | 'base-changed'
  /** The approved entry has left the catalog. */
  | 'missing';

export type ChangeView = {
  proposalId: string;
  op: PendingOperation;
  entryId: string;
  path: string;
  /** Field names. Empty for a delete, and for records from before local copies. */
  fields: string[];
  state: PendingState;
  /** Whether this browser has the text of the change. */
  hasLocal: boolean;
  note: PendingNote | null;
  /** The sites linked to a new entry until it is applied. */
  origins: string[];
};

export type ApprovedEntry = { id: string; path: string; sha256: string; fields: string[] };

/** One version of an entry. `local` is the change it comes from, or null for the approved version. */
export type EntryVersion = {
  id: string;
  path: string;
  fields: string[];
  /** The hash of the approved version, which an edit or delete of it names as its base. */
  sha256: string | null;
  local: string | null;
};

/** The master may still apply it, so its entry cannot be changed again. */
export function isUnresolved(change: Pick<ChangeView, 'state'>): boolean {
  return change.state === 'sending' || change.state === 'waiting';
}

/** The changes the user has to look at: not applied, not confirmed, or without an entry. */
export function isUnapplied(change: ChangeView): boolean {
  return change.state !== 'waiting' || change.note === 'missing';
}

export function changeNote(
  change: { op: PendingOperation; entryId: string; path: string; baseSha256?: string },
  entries: readonly ApprovedEntry[],
): PendingNote | null {
  if (change.op === 'create')
    return entries.some((entry) => entry.path === change.path && entry.id !== change.entryId) ? 'collision' : null;
  const entry = entries.find((item) => item.id === change.entryId);
  if (entry === undefined) return 'missing';
  // Records from before local copies have no base; nothing can be said about them.
  return change.baseSha256 === undefined || change.baseSha256 === entry.sha256 ? null : 'base-changed';
}

export function approvedVersion(entry: ApprovedEntry): EntryVersion {
  return { id: entry.id, path: entry.path, fields: entry.fields, sha256: entry.sha256, local: null };
}

export function localVersion(change: ChangeView): EntryVersion {
  return { id: change.entryId, path: change.path, fields: change.fields, sha256: null, local: change.proposalId };
}

/**
 * The version shown of every entry, then the pending new entries. A waiting update is shown in place
 * of the approved version unless it may conflict, and unapplied changes are not shown at all.
 */
export function shownVersions(entries: readonly ApprovedEntry[], changes: readonly ChangeView[]): EntryVersion[] {
  const unresolved = changes.filter(isUnresolved);
  const updates = new Map(
    unresolved
      .filter((change) => change.op === 'update' && change.hasLocal && change.note === null)
      .map((change) => [change.entryId, change]),
  );
  const existing = entries.map((entry) => {
    const update = updates.get(entry.id);
    return update === undefined ? approvedVersion(entry) : localVersion(update);
  });
  return [...existing, ...unresolved.filter((change) => change.op === 'create').map(localVersion)];
}

/** The change that `version` comes from, or else the one that is waiting for its entry. */
export function changeOf(version: EntryVersion, changes: readonly ChangeView[]): ChangeView | null {
  const found =
    version.local === null
      ? changes.find((change) => isUnresolved(change) && change.entryId === version.id)
      : changes.find((change) => change.proposalId === version.local);
  return found ?? null;
}
