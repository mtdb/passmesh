// Production-shaped background service worker for the spike.
import { LOGIN_FIELDS } from '../shared/messages.js';
import { invalidatePendingAuthorization, startBroker } from './broker.js';
import { FakeProvider, LOGIN_ENTRIES } from './fake-provider.js';
import { createEnrollmentRequest } from '../core/enrollment.js';
import { generateDeviceKeys } from '../core/crypto.js';
import { parseRepository } from '../core/github.js';
import { readPendingEnrollment, writePendingEnrollment, initializeEnrollmentStorage, replaceRepositoryToken } from './enrollment-store.js';
import { syncVault, syncedCatalog, unlockVault, lockVault, secretSessionState, readEntry, readFieldValue, setSessionTimeout, currentReadEpoch, runSerialized, quiesceVault } from './sync.js';
import { resetLocalEnrollment } from './reset.js';
import { OriginMappingStore } from './origin-mappings.js';
import { PassmeshCredentialProvider } from './passmesh-provider.js';

declare const __PASSMESH_TEST__: boolean;

void initializeEnrollmentStorage();
const mappings = new OriginMappingStore();
const readerProvider = new PassmeshCredentialProvider({ syncedCatalog, readEntry }, mappings);
const stats = startBroker({ provider: __PASSMESH_TEST__ ? new FakeProvider(LOGIN_ENTRIES) : readerProvider, fields: LOGIN_FIELDS, extra: handleExtensionMessage });
(globalThis as { __passmeshSpike?: unknown }).__passmeshSpike = stats;

const extensionOrigin = new URL(chrome.runtime.getURL('/')).origin;
let resetting = false;
let resetEpoch = 0;

async function handleExtensionMessage(message: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (!isPopupSender(sender)) return undefined;
  const requestEpoch = resetEpoch;
  if (isMessage(message, 'passmesh:reset') && exactKeys(message, ['type'])) {
    if (resetting) return { ok: false, reason: 'reset-in-progress' };
    resetting = true;
    resetEpoch++;
    const result = await resetLocalEnrollment(true, { quiesce: async () => {
      invalidatePendingAuthorization();
      readerProvider.invalidate();
      await quiesceVault();
    } });
    if (result.ok) resetting = false;
    return result;
  }
  if (resetting) return { ok: false, reason: 'reset-in-progress' };
  if (isMessage(message, 'passmesh:enrollment-state')) {
    const state = await readPendingEnrollment();
    return state === null ? null : publicEnrollment(state);
  }
  if (isMessage(message, 'passmesh:replace-token') && exactKeys(message, ['type', 'token'])) {
    const token = (message as { token: unknown }).token;
    if (typeof token !== 'string') return { ok: false };
    const replaced = await runSerialized(async () => requestEpoch === resetEpoch && await replaceRepositoryToken(token));
    if (!replaced) return { ok: false };
    invalidatePendingAuthorization();
    readerProvider.invalidate();
    return { ok: true };
  }
  if (isMessage(message, 'passmesh:sync') && exactKeys(message, ['type'])) {
    invalidatePendingAuthorization();
    readerProvider.invalidate();
    const result = await syncVault();
    await readerProvider.refresh();
    return result;
  }
  if (isMessage(message, 'passmesh:session-state') && exactKeys(message, ['type'])) return secretSessionState();
  if (isMessage(message, 'passmesh:set-timeout') && exactKeys(message, ['type', 'timeoutMs'])) return setSessionTimeout((message as { timeoutMs: number }).timeoutMs);
  if (isMessage(message, 'passmesh:read-field') && exactKeys(message, ['type', 'entryId', 'fieldName', 'passphrase'])) {
    const request = message as { entryId: unknown; fieldName: unknown; passphrase: unknown };
    if (typeof request.entryId !== 'string' || typeof request.fieldName !== 'string' || (request.passphrase !== null && typeof request.passphrase !== 'string')) return null;
    const epoch = currentReadEpoch();
    const value = await readFieldValue(request.entryId, request.fieldName, request.passphrase as string | null);
    return value !== null && epoch === currentReadEpoch() ? { name: request.fieldName, value } : null;
  }
  if (isMessage(message, 'passmesh:unlock') && exactKeys(message, ['type', 'passphrase'])) {
    const passphrase = (message as { passphrase?: unknown }).passphrase;
    if (typeof passphrase !== 'string' || passphrase.length > 4096) return { ok: false };
    invalidatePendingAuthorization();
    return unlockVault(passphrase);
  }
  if (isMessage(message, 'passmesh:lock') && exactKeys(message, ['type'])) {
    invalidatePendingAuthorization();
    readerProvider.invalidate();
    const result = lockVault();
    await readerProvider.refresh();
    return result;
  }
  if (isMessage(message, 'passmesh:origin-mappings') && exactKeys(message, ['type'])) {
    if (syncedCatalog() === null) return { ok: false };
    return { ok: true, mappings: await mappings.list() };
  }
  if ((isMessage(message, 'passmesh:set-origin-mapping') || isMessage(message, 'passmesh:remove-origin-mapping')) && exactKeys(message, ['type', 'origin', 'entryId'])) {
    const { type, origin, entryId } = message as { type: string; origin: unknown; entryId: unknown };
    if (typeof origin !== 'string' || typeof entryId !== 'string') return { ok: false };
    const catalog = syncedCatalog();
    const entry = catalog?.entries.find((item) => item.id === entryId);
    if (!catalog || !entry) return { ok: false };
    invalidatePendingAuthorization();
    readerProvider.invalidate();
    try {
      await runSerialized(async () => {
        if (resetting || requestEpoch !== resetEpoch) throw new Error('reset in progress');
        if (type === 'passmesh:set-origin-mapping') await mappings.set(origin, entryId, entry.path);
        else await mappings.remove(origin, entryId);
      });
      if (syncedCatalog() !== catalog) return { ok: false };
      return { ok: true };
    } finally {
      await readerProvider.refresh();
    }
  }
  if (isMessage(message, 'passmesh:catalog') && exactKeys(message, ['type'])) {
    const catalog = syncedCatalog();
    if (catalog === null) return { ok: false };
    return { ok: true, entries: catalog.entries.map(({ id, path, fields }) => ({ id, path, fields })) };
  }
  if (isEnrollmentMessage(message)) return startEnrollment(message, requestEpoch);
  if (isPinMessage(message)) return pinMaster(message.fingerprint, requestEpoch);
  if (!isAccessMessage(message)) return undefined;
  const origin = parseHttpsOrigin(message.origin);
  if (origin === null || !(await chrome.permissions.contains({ origins: [sitePattern(origin)] }))) return { ok: false };
  await registerOrigin(origin);
  return { ok: true };
}

async function startEnrollment(message: EnrollmentMessage, requestEpoch: number): Promise<unknown> {
  if (resetting) return { ok: false };
  const current = await readPendingEnrollment();
  if (current !== null) return { ok: true, request: publicEnrollment(current), alreadyPending: true };
  if (message.passphrase !== message.confirmPassphrase || message.passphrase.length === 0 || !message.token.trim()) {
    return { ok: false, error: 'invalid-input' };
  }
  const repository = parseRepository(message.repository);
  if (/[^\x20-\x7e]/.test(message.token) || message.token.length > 512) return { ok: false, error: 'invalid-input' };
  const deviceName = message.deviceName.trim();
  const group = message.group.trim();
  const keys = await generateDeviceKeys(message.passphrase);
  const request = await createEnrollmentRequest({
    deviceId: keys.deviceId,
    name: deviceName,
    ...(group ? { group } : {}),
    ck: keys.ckPublicKey,
    sk: keys.skPublicKey,
  });
  const state = {
    state: 'pending' as const,
    repository: `${repository.owner}/${repository.name}`,
    token: message.token,
    deviceId: keys.deviceId,
    deviceName,
    group,
    catalogPublicKey: keys.ckPublicKey,
    catalogPrivateKey: keys.ckPrivateKey,
    secretPublicKey: keys.skPublicKey,
    secretPrivateKey: keys.skPrivateKey,
    requestJson: request.json,
    requestCode: request.code,
    masterFingerprint: null,
  };
  await runSerialized(async () => {
    if (resetting || requestEpoch !== resetEpoch) throw new Error('reset in progress');
    await writePendingEnrollment(state);
  });
  return { ok: true, request: publicEnrollment(state), alreadyPending: false };
}

async function pinMaster(fingerprint: string, requestEpoch: number): Promise<unknown> {
  if (resetting) return { ok: false };
  const state = await readPendingEnrollment();
  const normalized = fingerprint.trim().replace(/\s+/g, '').toLowerCase();
  if (state === null || !/^[0-9a-f]{40}$/.test(normalized)) return { ok: false, error: 'invalid-fingerprint' };
  if (state.masterFingerprint !== null && state.masterFingerprint !== normalized) return { ok: false, error: 'master-mismatch' };
  await runSerialized(async () => {
    if (resetting || requestEpoch !== resetEpoch) throw new Error('reset in progress');
    await writePendingEnrollment({ ...state, masterFingerprint: normalized });
  });
  return { ok: true, fingerprint: normalized, state: 'pending-master-approval' };
}

function publicEnrollment(state: Awaited<ReturnType<typeof readPendingEnrollment>> & {}): Record<string, unknown> {
  return {
    state: state.state,
    repository: state.repository,
    deviceId: state.deviceId,
    deviceName: state.deviceName,
    group: state.group,
    requestCode: state.requestCode,
    requestText: `passmesh-request:${base64url(new TextEncoder().encode(state.requestJson))}`,
    masterFingerprint: state.masterFingerprint,
  };
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

type EnrollmentMessage = { type: 'passmesh:enroll'; repository: string; token: string; deviceName: string; group: string; passphrase: string; confirmPassphrase: string };
function isEnrollmentMessage(value: unknown): value is EnrollmentMessage {
  return isMessage(value, 'passmesh:enroll') && exactKeys(value, ['type', 'repository', 'token', 'deviceName', 'group', 'passphrase', 'confirmPassphrase']) && ['repository', 'token', 'deviceName', 'group', 'passphrase', 'confirmPassphrase'].every((key) => typeof (value as Record<string, unknown>)[key] === 'string');
}
function isPinMessage(value: unknown): value is { type: 'passmesh:pin-master'; fingerprint: string } {
  return isMessage(value, 'passmesh:pin-master') && exactKeys(value, ['type', 'fingerprint']) && typeof (value as Record<string, unknown>)['fingerprint'] === 'string';
}
function isMessage(value: unknown, type: string): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && (value as Record<string, unknown>)['type'] === type;
}
function exactKeys(value: unknown, keys: readonly string[]): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

chrome.permissions.onRemoved.addListener(({ origins = [] }) => {
  for (const pattern of origins) {
    const origin = originFromPattern(pattern);
    if (origin !== null) void unregisterOrigin(origin);
  }
});

function isAccessMessage(value: unknown): value is { type: 'passmesh:site-access'; origin: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 2 && record['type'] === 'passmesh:site-access' && typeof record['origin'] === 'string';
}

function isPopupSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || sender.url === undefined) return false;
  try {
    const url = new URL(sender.url);
    return url.origin === extensionOrigin && url.pathname === '/popup.html';
  } catch {
    return false;
  }
}

function parseHttpsOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value ? url.origin : null;
  } catch {
    return null;
  }
}

function originFromPattern(pattern: string): string | null {
  if (!pattern.endsWith('/*')) return null;
  return parseHttpsOrigin(pattern.slice(0, -2));
}

function sitePattern(origin: string): string {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

function scriptId(origin: string): string {
  return `passmesh-${Array.from(new TextEncoder().encode(sitePattern(origin)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

async function registerOrigin(origin: string): Promise<void> {
  const id = scriptId(origin);
  await chrome.scripting.unregisterContentScripts({ ids: [id] }).catch(() => undefined);
  await chrome.scripting.registerContentScripts([{
    id,
    matches: [sitePattern(origin)],
    js: ['content.js'],
    allFrames: true,
    runAt: 'document_idle',
    persistAcrossSessions: true,
  }]);
}

async function unregisterOrigin(origin: string): Promise<void> {
  await chrome.scripting.unregisterContentScripts({ ids: [scriptId(origin)] }).catch(() => undefined);
}
