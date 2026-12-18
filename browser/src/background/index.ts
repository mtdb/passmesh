// Production-shaped background service worker for the spike.

import { generateDeviceKeys } from '../core/crypto.js';
import { createEnrollmentRequest } from '../core/enrollment.js';
import { parseRepository } from '../core/github.js';
import { LOGIN_FIELDS } from '../shared/messages.js';
import { invalidatePendingAuthorization, startBroker } from './broker.js';
import {
  initializeEnrollmentStorage,
  type PendingEnrollment,
  readPendingEnrollment,
  replaceRepositoryToken,
  writePendingEnrollment,
} from './enrollment-store.js';
import { FakeProvider, LOGIN_ENTRIES } from './fake-provider.js';
import { OriginMappingStore } from './origin-mappings.js';
import { PassmeshCredentialProvider } from './passmesh-provider.js';
import { type ResetResult, resetLocalEnrollment } from './reset.js';
import { downloadSiteIcon, storeEntryIcon } from './site-icon.js';
import {
  currentReadEpoch,
  lockVault,
  quiesceVault,
  readEntry,
  readFieldValue,
  restoreCachedCatalog,
  runSerialized,
  secretSessionState,
  setSessionTimeout,
  syncedCatalog,
  syncVault,
  unlockVault,
} from './sync.js';

declare const __PASSMESH_TEST__: boolean;

void initializeEnrollmentStorage();
const mappings = new OriginMappingStore();
const readerProvider = new PassmeshCredentialProvider({ syncedCatalog, readEntry }, mappings);
const stats = startBroker({
  provider: __PASSMESH_TEST__ ? new FakeProvider(LOGIN_ENTRIES) : readerProvider,
  fields: LOGIN_FIELDS,
  linkPending: linkPendingOrigin,
  extra: handleExtensionMessage,
});
(globalThis as { __passmeshSpike?: unknown }).__passmeshSpike = stats;
// MV3 has no persistent timer here: sync on browser startup/install, and restore
// the encrypted cache on demand when a trusted UI asks for catalog state.
chrome.runtime.onStartup.addListener(() => {
  void syncVault()
    .then(async () => readerProvider.refresh())
    .catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => {
  void syncVault()
    .then(async () => readerProvider.refresh())
    .catch(() => {});
});

const extensionOrigin = new URL(chrome.runtime.getURL('/')).origin;
let resetting = false;
let resetEpoch = 0;

async function linkPendingOrigin(origin: string, entryId: string): Promise<boolean> {
  const catalog = syncedCatalog();
  const entry = catalog?.entries.find((item) => item.id === entryId);
  if (!catalog || !entry || resetting) return false;
  await runSerialized(async () => {
    if (resetting || syncedCatalog() !== catalog) throw new Error('catalog changed');
    await mappings.set(origin, entryId, entry.path);
    await readerProvider.refresh(catalog);
  });
  return true;
}

async function handleExtensionMessage(message: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (!isTrustedPageSender(sender)) return undefined;
  const requestEpoch = resetEpoch;
  if (isExactMessage(message, 'passmesh:reset', ['type'])) return handleReset();
  if (resetting) return { ok: false, reason: 'reset-in-progress' };
  if (!isRecord(message)) return undefined;
  return routeExtensionMessage(message, requestEpoch);
}

async function handleReset(): Promise<ResetResult | { ok: false; reason: 'reset-in-progress' }> {
  if (resetting) return { ok: false, reason: 'reset-in-progress' };
  resetting = true;
  resetEpoch++;
  const result = await resetLocalEnrollment(true, {
    quiesce: async () => {
      invalidatePendingAuthorization();
      readerProvider.invalidate();
      await quiesceVault();
    },
  });
  if (result.ok) resetting = false;
  return result;
}

async function routeExtensionMessage(message: Record<string, unknown>, requestEpoch: number): Promise<unknown> {
  switch (message.type) {
    case 'passmesh:enrollment-state':
      return handleEnrollmentState();
    case 'passmesh:replace-token':
      return handleReplaceToken(message, requestEpoch);
    case 'passmesh:sync':
      return handleSync(message, requestEpoch);
    case 'passmesh:session-state':
      return handleSessionState(message);
    case 'passmesh:set-timeout':
      return handleSetTimeout(message);
    case 'passmesh:read-field':
      return handleReadField(message);
    case 'passmesh:unlock':
      return handleUnlock(message);
    case 'passmesh:lock':
      return handleLock(message, requestEpoch);
    case 'passmesh:origin-mappings':
      return handleOriginMappings(message);
    case 'passmesh:set-origin-mapping':
      return handleOriginMappingChange('set', message, requestEpoch);
    case 'passmesh:remove-origin-mapping':
      return handleOriginMappingChange('remove', message, requestEpoch);
    case 'passmesh:set-entry-icon':
      return handleSetEntryIcon(message, requestEpoch);
    case 'passmesh:fetch-site-icon':
      return handleSiteIcon(message, requestEpoch);
    case 'passmesh:catalog':
      return handleCatalog(message);
    case 'passmesh:enroll':
      return isEnrollmentMessage(message) ? startEnrollment(message, requestEpoch) : undefined;
    case 'passmesh:pin-master':
      return isPinMessage(message) ? pinMaster(message.fingerprint, requestEpoch) : undefined;
    default:
      return undefined;
  }
}

async function handleEnrollmentState(): Promise<unknown> {
  const state = await readPendingEnrollment();
  return state === null ? null : publicEnrollment(state);
}

async function handleReplaceToken(message: Record<string, unknown>, requestEpoch: number): Promise<unknown> {
  if (!exactKeys(message, ['type', 'token'])) return undefined;
  const token = message.token;
  if (typeof token !== 'string') return { ok: false };
  const replaced = await runSerialized(
    async () => requestEpoch === resetEpoch && (await replaceRepositoryToken(token)),
  );
  if (!replaced) return { ok: false };
  invalidatePendingAuthorization();
  readerProvider.invalidate();
  return { ok: true };
}

async function handleSync(message: Record<string, unknown>, requestEpoch: number): Promise<unknown> {
  if (!exactKeys(message, ['type'])) return undefined;
  invalidatePendingAuthorization();
  readerProvider.invalidate();
  const result = await syncVault();
  if (resetting || requestEpoch !== resetEpoch) return { ok: false, status: 'error' };
  await refreshProviderIfCurrent(requestEpoch);
  return result;
}

/**
 * Provider refresh mutates local mapping storage. Serialize it with vault
 * quiescing and skip stale requests so a reset cleanup cannot be undone.
 */
async function refreshProviderIfCurrent(requestEpoch: number): Promise<void> {
  await runSerialized(async () => {
    if (resetting || requestEpoch !== resetEpoch) return;
    await readerProvider.refresh();
  });
}

async function handleSessionState(message: Record<string, unknown>): Promise<unknown> {
  if (!exactKeys(message, ['type'])) return undefined;
  return secretSessionState();
}

async function handleSetTimeout(message: Record<string, unknown>): Promise<unknown> {
  if (!exactKeys(message, ['type', 'timeoutMs'])) return undefined;
  return setSessionTimeout(message.timeoutMs as number);
}

function parseReadFieldMessage(
  message: Record<string, unknown>,
): { entryId: string; fieldName: string; passphrase: string | null } | null {
  if (typeof message.entryId !== 'string') return null;
  if (typeof message.fieldName !== 'string') return null;
  const passphrase = message.passphrase;
  if (passphrase !== null && typeof passphrase !== 'string') return null;
  return { entryId: message.entryId, fieldName: message.fieldName, passphrase };
}

async function handleReadField(message: Record<string, unknown>): Promise<unknown> {
  if (!exactKeys(message, ['type', 'entryId', 'fieldName', 'passphrase'])) return undefined;
  const request = parseReadFieldMessage(message);
  if (request === null) return null;
  const epoch = currentReadEpoch();
  const value = await readFieldValue(request.entryId, request.fieldName, request.passphrase);
  if (value === null) return null;
  if (epoch !== currentReadEpoch()) return null;
  return { name: request.fieldName, value };
}

async function handleUnlock(message: Record<string, unknown>): Promise<unknown> {
  if (!exactKeys(message, ['type', 'passphrase'])) return undefined;
  const passphrase = message.passphrase;
  if (typeof passphrase !== 'string' || passphrase.length > 4096) return { ok: false };
  invalidatePendingAuthorization();
  return unlockVault(passphrase);
}

async function handleLock(message: Record<string, unknown>, requestEpoch: number): Promise<unknown> {
  if (!exactKeys(message, ['type'])) return undefined;
  invalidatePendingAuthorization();
  readerProvider.invalidate();
  const result = lockVault();
  await refreshProviderIfCurrent(requestEpoch);
  return result;
}

async function handleOriginMappings(message: Record<string, unknown>): Promise<unknown> {
  if (!exactKeys(message, ['type'])) return undefined;
  if (syncedCatalog() === null) return { ok: false };
  return { ok: true, mappings: await mappings.list() };
}

type MappingChange = 'set' | 'remove';
type MappingRequest = { origin: string; entryId: string };

function parseMappingRequest(message: Record<string, unknown>): MappingRequest | null {
  const origin = message.origin;
  const entryId = message.entryId;
  if (typeof origin !== 'string') return null;
  if (typeof entryId !== 'string') return null;
  return { origin, entryId };
}

async function applyMappingChange(
  change: MappingChange,
  request: MappingRequest,
  entryPath: string,
  requestEpoch: number,
): Promise<void> {
  await runSerialized(async () => {
    if (resetting) throw new Error('reset in progress');
    if (requestEpoch !== resetEpoch) throw new Error('reset in progress');
    if (change === 'set') await mappings.set(request.origin, request.entryId, entryPath);
    else await mappings.remove(request.origin, request.entryId);
  });
}

async function handleOriginMappingChange(
  change: MappingChange,
  message: Record<string, unknown>,
  requestEpoch: number,
): Promise<unknown> {
  if (!exactKeys(message, ['type', 'origin', 'entryId'])) return undefined;
  const request = parseMappingRequest(message);
  if (request === null) return { ok: false };
  const catalog = syncedCatalog();
  const entry = catalog?.entries.find((item) => item.id === request.entryId);
  if (!catalog || !entry) return { ok: false };
  invalidatePendingAuthorization();
  readerProvider.invalidate();
  try {
    await applyMappingChange(change, request, entry.path, requestEpoch);
    if (resetting || requestEpoch !== resetEpoch || syncedCatalog() !== catalog) return { ok: false };
    return { ok: true };
  } finally {
    await refreshProviderIfCurrent(requestEpoch);
  }
}

function knownEntry(entryId: string): boolean {
  return syncedCatalog()?.entries.some((entry) => entry.id === entryId) === true;
}

function validIconImage(image: unknown): image is string | null {
  return (
    image === null ||
    (typeof image === 'string' && image.length <= 65536 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(image))
  );
}

async function writeEntryIcon(entryId: string, image: string | null, requestEpoch: number): Promise<void> {
  await runSerialized(async () => {
    if (resetting || requestEpoch !== resetEpoch) throw new Error('reset in progress');
    if (!knownEntry(entryId)) throw new Error('entry unavailable');
    await storeEntryIcon(entryId, image);
  });
}

async function handleSetEntryIcon(message: Record<string, unknown>, requestEpoch: number): Promise<unknown> {
  if (!exactKeys(message, ['type', 'entryId', 'image'])) return undefined;
  const { entryId, image } = message;
  if (typeof entryId !== 'string' || !knownEntry(entryId) || !validIconImage(image)) return { ok: false };
  try {
    await writeEntryIcon(entryId, image, requestEpoch);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

async function linkedEntry(origin: string, entryId: string): Promise<boolean> {
  return (await mappings.list()).some((row) => row.origin === origin && row.entryId === entryId);
}

function currentIconRequest(requestEpoch: number): boolean {
  return !resetting && requestEpoch === resetEpoch;
}

async function handleSiteIcon(message: Record<string, unknown>, requestEpoch: number): Promise<unknown> {
  if (!exactKeys(message, ['type', 'origin', 'entryId'])) return undefined;
  const request = parseMappingRequest(message);
  if (!request || !knownEntry(request.entryId)) return { ok: false };
  try {
    if (!(await linkedEntry(request.origin, request.entryId))) return { ok: false };
    if (!currentIconRequest(requestEpoch)) return { ok: false };
    const result = await downloadSiteIcon(request.origin);
    if (!currentIconRequest(requestEpoch)) return { ok: false };
    return result;
  } catch {
    return { ok: false };
  }
}

async function handleCatalog(message: Record<string, unknown>): Promise<unknown> {
  if (!exactKeys(message, ['type'])) return undefined;
  const catalog = syncedCatalog() ?? (await restoreCachedCatalog().catch(() => null));
  if (catalog === null) return { ok: false };
  return { ok: true, entries: catalog.entries.map(({ id, path, fields }) => ({ id, path, fields })) };
}

function validEnrollmentPasswords(message: EnrollmentMessage): boolean {
  if (message.passphrase !== message.confirmPassphrase) return false;
  if (message.passphrase.length === 0) return false;
  return message.token.trim().length > 0;
}

function validToken(token: string): boolean {
  if (/[^\x20-\x7e]/.test(token)) return false;
  return token.length <= 512;
}

async function buildEnrollmentState(
  message: EnrollmentMessage,
  repository: { owner: string; name: string },
): Promise<PendingEnrollment> {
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
  return {
    state: 'pending',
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
}

async function saveEnrollmentState(state: PendingEnrollment, requestEpoch: number): Promise<void> {
  await runSerialized(async () => {
    if (resetting) throw new Error('reset in progress');
    if (requestEpoch !== resetEpoch) throw new Error('reset in progress');
    await writePendingEnrollment(state);
  });
}

async function startEnrollment(message: EnrollmentMessage, requestEpoch: number): Promise<unknown> {
  if (resetting) return { ok: false };
  const current = await readPendingEnrollment();
  if (current !== null) return { ok: true, request: publicEnrollment(current), alreadyPending: true };
  if (!validEnrollmentPasswords(message)) return { ok: false, error: 'invalid-input' };
  const repository = parseRepository(message.repository);
  if (!validToken(message.token)) return { ok: false, error: 'invalid-input' };
  const state = await buildEnrollmentState(message, repository);
  await saveEnrollmentState(state, requestEpoch);
  return { ok: true, request: publicEnrollment(state), alreadyPending: false };
}

async function pinMaster(fingerprint: string, requestEpoch: number): Promise<unknown> {
  if (resetting) return { ok: false };
  const state = await readPendingEnrollment();
  const normalized = fingerprint.trim().replace(/\s+/g, '').toLowerCase();
  if (state === null || !/^[0-9a-f]{40}$/.test(normalized)) return { ok: false, error: 'invalid-fingerprint' };
  if (state.masterFingerprint !== null && state.masterFingerprint !== normalized)
    return { ok: false, error: 'master-mismatch' };
  await runSerialized(async () => {
    if (resetting) throw new Error('reset in progress');
    if (requestEpoch !== resetEpoch) throw new Error('reset in progress');
    await writePendingEnrollment({ ...state, masterFingerprint: normalized });
  });
  return { ok: true, fingerprint: normalized, state: 'pending-master-approval' };
}

function publicEnrollment(state: PendingEnrollment): Record<string, unknown> {
  return {
    state: state.state,
    repository: state.repository,
    deviceId: state.deviceId,
    deviceName: state.deviceName,
    group: state.group,
    requestCode: state.requestCode,
    requestText: `passmesh-request:${base64url(new TextEncoder().encode(state.requestJson))}`,
    masterFingerprint: state.masterFingerprint,
    approved: state.syncInitialized === true,
  };
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

type EnrollmentMessage = {
  type: 'passmesh:enroll';
  repository: string;
  token: string;
  deviceName: string;
  group: string;
  passphrase: string;
  confirmPassphrase: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  return !Array.isArray(value);
}

function isEnrollmentMessage(value: unknown): value is EnrollmentMessage {
  if (
    !isExactMessage(value, 'passmesh:enroll', [
      'type',
      'repository',
      'token',
      'deviceName',
      'group',
      'passphrase',
      'confirmPassphrase',
    ])
  )
    return false;
  return isEnrollmentStringFields(value as Record<string, unknown>);
}

function isEnrollmentStringFields(value: Record<string, unknown>): boolean {
  const keys = ['repository', 'token', 'deviceName', 'group', 'passphrase', 'confirmPassphrase'];
  return keys.every((key) => typeof value[key] === 'string');
}

function isPinMessage(value: unknown): value is { type: 'passmesh:pin-master'; fingerprint: string } {
  if (!isExactMessage(value, 'passmesh:pin-master', ['type', 'fingerprint'])) return false;
  return typeof (value as Record<string, unknown>).fingerprint === 'string';
}

function isExactMessage(value: unknown, type: string, keys: readonly string[]): boolean {
  if (!isRecord(value)) return false;
  return value.type === type && exactKeys(value, keys);
}

function exactKeys(value: unknown, keys: readonly string[]): boolean {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value);
  if (actual.length !== keys.length) return false;
  return keys.every((key) => Object.hasOwn(value, key));
}

const TRUSTED_PAGES = new Set(['/popup.html', '/options.html']);

/** The toolbar popup and the options page; fill authorization stays popup-only in the broker. */
function isTrustedPageSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || sender.url === undefined) return false;
  try {
    const url = new URL(sender.url);
    return url.origin === extensionOrigin && TRUSTED_PAGES.has(url.pathname);
  } catch {
    return false;
  }
}
