import { initializeEnrollmentStorage } from './enrollment-store.js';

export type ResetResult = { ok: true; status: 'reset'; guidance: string } | { ok: false; reason: 'reset-failed' };

export type ResetGuard = {
  /** Synchronously block new vault operations, invalidate grants and wait for active writes to stop. */
  quiesce(): Promise<void>;
};

/**
 * Removes this browser's local enrollment. The caller must invoke this only
 * for a trusted extension page after an explicit destructive-action confirm.
 * Quiescing is required so pending sync/enrollment work cannot recreate state.
 */
export async function resetLocalEnrollment(guard: ResetGuard): Promise<ResetResult> {
  try {
    await initializeEnrollmentStorage();
    await guard.quiesce();
    // Both areas hold only passmesh state, so clearing them cannot miss a key.
    await chrome.storage.local.clear();
    await chrome.storage.session.clear();
    await chrome.alarms.clearAll();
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
