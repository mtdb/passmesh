import { hasStringFields, isRecord } from '../shared/guards.js';
import { LOCAL_KEYS } from '../shared/storage-keys.js';

export type PendingEnrollment = {
  state: 'pending';
  repository: string;
  token: string;
  deviceId: string;
  deviceName: string;
  group: string;
  access: 'read' | 'write';
  catalogPublicKey: string;
  catalogPrivateKey: string;
  secretPublicKey: string;
  secretPrivateKey: string;
  requestJson: string;
  requestCode: string;
  masterFingerprint: string | null;
  /** Set by the first verified sync, which proves the master approved this device. */
  syncInitialized?: boolean;
};

/** An enrollment whose master fingerprint the user has pinned. */
export type PinnedEnrollment = PendingEnrollment & { masterFingerprint: string };

const KEY = LOCAL_KEYS.enrollment;
const STRING_FIELDS = [
  'repository',
  'token',
  'deviceId',
  'deviceName',
  'group',
  'catalogPublicKey',
  'catalogPrivateKey',
  'secretPublicKey',
  'secretPrivateKey',
  'requestJson',
  'requestCode',
] as const;
let ready: Promise<void> | null = null;

/** Restricts both storage areas to trusted extension contexts before any secret is read or written. */
export function initializeEnrollmentStorage(): Promise<void> {
  ready ??= Promise.all([
    chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
    chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  ]).then(() => undefined);
  return ready;
}

/** A fine-grained token as GitHub issues it: printable ASCII, bounded. */
export function validToken(token: string): boolean {
  return token.trim().length > 0 && token.length <= 512 && !/[^\x20-\x7e]/.test(token);
}

export async function readPendingEnrollment(): Promise<PendingEnrollment | null> {
  await initializeEnrollmentStorage();
  const record = (await chrome.storage.local.get(KEY))[KEY];
  if (record === undefined) return null;
  if (!isPendingEnrollment(record)) throw new Error('stored enrollment is invalid');
  return record;
}

export async function readPinnedEnrollment(): Promise<PinnedEnrollment | null> {
  const enrollment = await readPendingEnrollment();
  return enrollment?.masterFingerprint ? (enrollment as PinnedEnrollment) : null;
}

/** The storage item for `enrollment`, for callers that must write it atomically with other items. */
export function enrollmentItem(enrollment: PendingEnrollment): Record<string, PendingEnrollment> {
  return { [KEY]: enrollment };
}

export async function writePendingEnrollment(enrollment: PendingEnrollment): Promise<void> {
  await initializeEnrollmentStorage();
  await chrome.storage.local.set(enrollmentItem(enrollment));
}

/** Replaces only the repository credential, preserving device keys and pins. */
export async function replaceRepositoryToken(token: string): Promise<boolean> {
  if (!validToken(token)) return false;
  const enrollment = await readPendingEnrollment();
  if (enrollment === null) return false;
  await writePendingEnrollment({ ...enrollment, token });
  return true;
}

function isPendingEnrollment(value: unknown): value is PendingEnrollment {
  if (!isRecord(value) || value.state !== 'pending' || !hasStringFields(value, STRING_FIELDS)) return false;
  if (value.syncInitialized !== undefined && typeof value.syncInitialized !== 'boolean') return false;
  return value.masterFingerprint === null || typeof value.masterFingerprint === 'string';
}
