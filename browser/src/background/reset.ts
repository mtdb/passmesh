import { initializeEnrollmentStorage } from './enrollment-store.js';

const LOCAL_KEYS = [
  'passmesh.enrollment.v1',
  'passmesh.rollback.v1',
  'passmesh.catalog-cache.v1',
  'passmesh.secret.timeout.v1',
  'passmesh.origin-mappings.v1',
  'passmesh.entry-icons.v1',
] as const;

export type ResetResult =
  | { ok: true; status: 'reset'; guidance: string }
  | { ok: false; reason: 'confirmation-required' | 'reset-failed' };

export type ResetGuard = {
  /** Synchronously block new vault operations, invalidate grants and wait for active writes to stop. */
  quiesce(): Promise<void>;
};

/**
 * Removes this browser's local enrollment. The caller must invoke this only
 * from a trusted extension UI after an explicit destructive-action confirm.
 * Quiescing is required so pending sync/enrollment work cannot recreate state.
 */
export async function resetLocalEnrollment(confirmed: boolean, guard: ResetGuard): Promise<ResetResult> {
  if (confirmed !== true) return { ok: false, reason: 'confirmation-required' };
  try {
    await initializeEnrollmentStorage();
    await guard.quiesce();
    await chrome.storage.local.remove([...LOCAL_KEYS]);
    await chrome.storage.session.clear();
    return {
      ok: true,
      status: 'reset',
      guidance:
        'This browser device is removed locally. Revoke its device in the master vault to remove future access; previously shared entries may remain readable from Git history.',
    };
  } catch {
    // Fail closed: the guard stays quiesced if cleanup did not complete.
    return { ok: false, reason: 'reset-failed' };
  }
}
