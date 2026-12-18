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
};

const STORAGE_KEY = 'passmesh.enrollment.v1';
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

function isPendingEnrollment(value: unknown): value is PendingEnrollment {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record['state'] === 'pending' && typeof record['repository'] === 'string' &&
    typeof record['token'] === 'string' && typeof record['deviceId'] === 'string' &&
    typeof record['deviceName'] === 'string' && typeof record['group'] === 'string' &&
    typeof record['catalogPublicKey'] === 'string' && typeof record['catalogPrivateKey'] === 'string' &&
    typeof record['secretPublicKey'] === 'string' && typeof record['secretPrivateKey'] === 'string' &&
    typeof record['requestJson'] === 'string' && typeof record['requestCode'] === 'string' &&
    (record['masterFingerprint'] === null || typeof record['masterFingerprint'] === 'string');
}
