// Keeps a timed unlock across service worker restarts. Chrome stops an idle
// worker after about 30 seconds, which would otherwise end every unlock early.
// The unlocked secret key is kept in chrome.storage.session: memory only,
// trusted extension contexts only, and cleared when the browser or extension
// restarts. An alarm removes it at the deadline, and every restore checks the
// deadline again. This is not OS key storage.

import * as openpgp from 'openpgp';
import { isRecord } from '../shared/guards.js';
import { SESSION_KEYS } from '../shared/storage-keys.js';
import type { SessionPersistence } from './session.js';

export const SECRET_EXPIRY_ALARM = 'passmesh.secret-expiry';
const KEY = SESSION_KEYS.unlockedSecret;

type StoredUnlock = { deviceId: string; armoredKey: string; expiresAt: number };

function isStoredUnlock(value: unknown): value is StoredUnlock {
  return (
    isRecord(value) &&
    typeof value.deviceId === 'string' &&
    typeof value.armoredKey === 'string' &&
    Number.isSafeInteger(value.expiresAt)
  );
}

async function readStoredUnlock(): Promise<StoredUnlock | null> {
  const value = (await chrome.storage.session.get(KEY))[KEY];
  return isStoredUnlock(value) ? value : null;
}

/** Accepts only an unencrypted copy of this device's secret key. */
async function matchingKey(stored: StoredUnlock, lockedArmoredKey: string): Promise<openpgp.PrivateKey | null> {
  try {
    const [key, locked] = await Promise.all([
      openpgp.readPrivateKey({ armoredKey: stored.armoredKey }),
      openpgp.readPrivateKey({ armoredKey: lockedArmoredKey }),
    ]);
    return key.isDecrypted() && key.getFingerprint() === locked.getFingerprint() ? key : null;
  } catch {
    return null;
  }
}

/** Session persistence for one enrolled device's secret key. */
export function secretKeyStore(deviceId: string, lockedArmoredKey: string): SessionPersistence<openpgp.PrivateKey> {
  return {
    async save(key, expiresAt) {
      const record: StoredUnlock = { deviceId, armoredKey: key.armor(), expiresAt };
      await chrome.storage.session.set({ [KEY]: record });
      await chrome.alarms.create(SECRET_EXPIRY_ALARM, { when: expiresAt });
    },
    async load() {
      const stored = await readStoredUnlock();
      if (stored === null) return null;
      const key = stored.deviceId === deviceId ? await matchingKey(stored, lockedArmoredKey) : null;
      if (key === null) {
        await clearStoredSecretKey();
        return null;
      }
      return { key, expiresAt: stored.expiresAt };
    },
    clear: clearStoredSecretKey,
  };
}

export async function clearStoredSecretKey(): Promise<void> {
  await Promise.all([chrome.storage.session.remove(KEY), chrome.alarms.clear(SECRET_EXPIRY_ALARM)]);
}

/** Removes the stored key once its deadline has passed. A later unlock replaces both key and alarm. */
export async function removeExpiredSecretKey(now = Date.now()): Promise<void> {
  const stored = await readStoredUnlock();
  if (stored !== null && stored.expiresAt > now) return;
  await clearStoredSecretKey();
}
