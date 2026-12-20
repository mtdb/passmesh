// Every storage key the extension uses. Both areas are limited to trusted
// extension contexts; local reset clears them completely.

/** chrome.storage.local: kept on disk in the browser profile. */
export const LOCAL_KEYS = {
  enrollment: 'passmesh.enrollment.v1',
  rollback: 'passmesh.rollback.v1',
  catalogCache: 'passmesh.catalog-cache.v1',
  sessionTimeout: 'passmesh.secret.timeout.v1',
  originMappings: 'passmesh.origin-mappings.v1',
  entryIcons: 'passmesh.entry-icons.v1',
  proposalSequence: 'passmesh.proposal-sequence.v1',
  pendingProposals: 'passmesh.pending-proposals.v1',
  proposalNotice: 'passmesh.proposal-notice.v1',
} as const;

/** chrome.storage.session: memory only, cleared when the browser or extension restarts. */
export const SESSION_KEYS = {
  unlockedSecret: 'passmesh.unlocked-secret.v1',
  repositoryDraft: 'passmesh.enrollment.repositoryDraft',
} as const;
