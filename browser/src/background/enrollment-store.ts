export type PendingEnrollment = {
  state: 'pending';
  repository: string;
  token: string;
  deviceId: string;
  deviceName: string;
  group: string;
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

const STORAGE_KEY = 'passmesh.enrollment.v1';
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

export function initializeEnrollmentStorage(): Promise<void> {
  ready ??= Promise.all([
    chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
    chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  ]).then(() => undefined);
  return ready;
}

export async function readPendingEnrollment(): Promise<PendingEnrollment | null> {
  await initializeEnrollmentStorage();
  const record = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
  if (record === undefined) return null;
  if (!isPendingEnrollment(record)) throw new Error('stored enrollment is invalid');
  return record;
}

export async function writePendingEnrollment(enrollment: PendingEnrollment): Promise<void> {
  await initializeEnrollmentStorage();
  await chrome.storage.local.set({ [STORAGE_KEY]: enrollment });
}

/** Replaces only the repository credential, preserving device keys and pins. */
export async function replaceRepositoryToken(token: string): Promise<boolean> {
  if (!token.trim() || token.length > 512 || /[^\x20-\x7e]/.test(token)) return false;
  const enrollment = await readPendingEnrollment();
  if (enrollment === null) return false;
  await writePendingEnrollment({ ...enrollment, token });
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasStringFields(record: Record<string, unknown>, fields: readonly string[]): boolean {
  return fields.every((field) => typeof record[field] === 'string');
}

function isPendingEnrollment(value: unknown): value is PendingEnrollment {
  if (!isRecord(value)) return false;
  if (value.state !== 'pending') return false;
  if (!hasStringFields(value, STRING_FIELDS)) return false;
  const fingerprint = value.masterFingerprint;
  if (fingerprint === null) return true;
  return typeof fingerprint === 'string';
}
