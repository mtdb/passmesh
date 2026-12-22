// Typed calls from trusted extension pages to the background worker. Every
// response is parsed defensively; anything unexpected is treated as failure.

import { isRecord, isUuid } from '../shared/guards.js';
import {
  CARD_FIELDS,
  type Candidate,
  type Field,
  type FillResult,
  LOGIN_FIELDS,
  type PendingView,
  parseFillResult,
} from '../shared/messages.js';
import {
  type ApprovedEntry,
  type ChangeView,
  type EntryVersion,
  PENDING_STATES,
  type PendingOperation,
  type PendingState,
  shownVersions,
} from '../shared/pending.js';
import { exactHttpsOrigin } from './dom.js';

export { isRecord };

const MAX_ROWS = 10_000;
// Card fields appear only in the test-only harness build.
const FIELDS: readonly unknown[] = [...LOGIN_FIELDS, ...CARD_FIELDS];

/** An entry that sites and icons can be linked to. */
export type EntryRef = { id: string; path: string };
/** The approved entries, and this browser's pending changes or null if they could not be read. */
export type CatalogView = ApprovedEntry[] & { access: 'read' | 'write'; changes: ChangeView[] | null };
export type OriginMappingView = { origin: string; entryId: string; entryPath: string };
export type EnrollmentView = {
  repository: string;
  deviceId: string;
  deviceName: string;
  group: string;
  requestCode: string;
  requestText: string;
  masterFingerprint: string | null;
  approved: boolean;
};
export type SessionView = { unlocked: boolean; timeoutMs: number; expiresAt: number };
export type SyncOutcome = { ok: true } | { ok: false; message: string };

export async function send(message: Record<string, unknown>): Promise<unknown> {
  return chrome.runtime.sendMessage(message);
}

export async function sendOk(message: Record<string, unknown>): Promise<boolean> {
  try {
    const result = await send(message);
    return isRecord(result) && result.ok === true;
  } catch {
    return false;
  }
}

/** The version shown of every entry, and the pending new entries. */
export function visibleEntries(catalog: CatalogView): EntryVersion[] {
  return shownVersions(catalog, catalog.changes ?? []);
}

/** This browser's pending changes, or null if they could not be read. */
export async function loadChanges(): Promise<ChangeView[] | null> {
  const result = await send({ type: 'passmesh:proposal-state' }).catch(() => null);
  return isRecord(result) && result.ok === true ? parseChanges(result.changes) : null;
}

/** The pending fill request, if the worker has one for the popup. */
export async function pendingFill(): Promise<PendingView | null> {
  try {
    return parsePendingView(await send({ type: 'passmesh:get-pending' }));
  } catch {
    return null;
  }
}

/** Authorizes the pending fill with one entry; any unexpected reply counts as an expired request. */
export async function authorizeFill(
  requestId: string,
  entryId: string,
  passphrase: string | null,
): Promise<FillResult> {
  const message = { type: 'passmesh:authorize', requestId, entryId, ...(passphrase === null ? {} : { passphrase }) };
  const result = await send(message).catch(() => null);
  return parseFillResult(result) ?? { ok: false, reason: 'request-expired' };
}

function parseCandidates(value: unknown): Candidate[] | null {
  if (!Array.isArray(value) || value.length > MAX_ROWS) return null;
  const valid = value.every(
    (item) => isRecord(item) && typeof item.entryId === 'string' && typeof item.label === 'string',
  );
  if (!valid) return null;
  return value.map(({ entryId, label, pending }) => ({
    entryId,
    label,
    ...(isChangeState(pending) ? { pending: { op: pending.op, state: pending.state } } : {}),
  }));
}

function isChangeState(value: unknown): value is { op: PendingOperation; state: PendingState } {
  return (
    isRecord(value) &&
    ['create', 'update', 'delete'].includes(value.op as string) &&
    (PENDING_STATES as readonly unknown[]).includes(value.state)
  );
}

function parsePendingFields(value: unknown): Field[] | null {
  return Array.isArray(value) && value.every((field) => FIELDS.includes(field)) ? (value as Field[]) : null;
}

function hasPendingScalars(value: Record<string, unknown>): boolean {
  const { requestId, origin, inFrame, popupOpened } = value;
  return (
    isUuid(requestId) && typeof origin === 'string' && typeof inFrame === 'boolean' && typeof popupOpened === 'boolean'
  );
}

export function parsePendingView(value: unknown): PendingView | null {
  if (!isRecord(value) || !hasPendingScalars(value)) return null;
  const fields = parsePendingFields(value.fields);
  const candidates = parseCandidates(value.candidates);
  const entries = parseCandidates(value.entries);
  if (!fields || !candidates || !entries) return null;
  const { requestId, origin, inFrame, popupOpened } = value as Pick<
    PendingView,
    'requestId' | 'origin' | 'inFrame' | 'popupOpened'
  >;
  return { requestId, origin, inFrame, fields, candidates, entries, popupOpened };
}

export async function enrollmentState(): Promise<EnrollmentView | null> {
  const value = await send({ type: 'passmesh:enrollment-state' });
  return parseEnrollment(value);
}

export function parseEnrollment(value: unknown): EnrollmentView | null {
  if (!isRecord(value)) return null;
  const strings = ['repository', 'deviceId', 'deviceName', 'group', 'requestCode', 'requestText'] as const;
  if (!strings.every((key) => typeof value[key] === 'string')) return null;
  const pin = value.masterFingerprint;
  if (pin !== null && typeof pin !== 'string') return null;
  return { ...(value as Omit<EnrollmentView, 'approved'>), masterFingerprint: pin, approved: value.approved === true };
}

export async function sessionState(): Promise<SessionView | null> {
  try {
    const value = await send({ type: 'passmesh:session-state' });
    if (!isRecord(value) || value.ok !== true || typeof value.timeoutMs !== 'number') return null;
    const expiresAt = typeof value.expiresAt === 'number' ? value.expiresAt : 0;
    return { unlocked: value.unlocked === true, timeoutMs: value.timeoutMs, expiresAt };
  } catch {
    return null;
  }
}

/** The verified catalog held in worker memory, without contacting GitHub. */
export async function loadCatalog(): Promise<CatalogView | null> {
  try {
    return parseCatalogView(await send({ type: 'passmesh:catalog' }));
  } catch {
    return null;
  }
}

export async function syncCatalog(): Promise<SyncOutcome> {
  try {
    const result = await send({ type: 'passmesh:sync' });
    if (isRecord(result) && result.ok === true && result.status === 'synced') return { ok: true };
    if (isRecord(result) && result.status === 'pending')
      return {
        ok: false,
        message: 'No catalog is published for this browser yet. Try again after the master approves it.',
      };
    return { ok: false, message: syncFailureMessage(isRecord(result) ? result.reason : undefined) };
  } catch {
    return { ok: false, message: syncFailureMessage('unknown') };
  }
}

export async function loadMappings(catalog: readonly EntryRef[]): Promise<OriginMappingView[] | null> {
  try {
    return parseOriginMappings(await send({ type: 'passmesh:origin-mappings' }), catalog);
  } catch {
    return null;
  }
}

const SYNC_FAILURES: Record<string, string> = {
  'github-auth': 'GitHub rejected the token. Replace it in settings with a valid token for this repository.',
  'github-permission': 'GitHub denied access. Check that the token has Contents: read permission.',
  'github-not-found': 'GitHub could not find the branch or a required vault file.',
  'github-rate-limit': 'GitHub rate limit reached. Wait before syncing again.',
  'github-network': 'Could not reach GitHub. Check your connection and try again.',
  'github-response': 'GitHub returned an unexpected response. Try again later.',
  master: 'The vault master key could not be verified. Check the pinned master fingerprint.',
  catalog: 'The catalog could not be decrypted or its signature could not be verified. Check the device enrollment.',
  'catalog-packet': 'The catalog is not a readable OpenPGP message. Check the published catalog file.',
  'catalog-decryption':
    'The catalog could not be decrypted or was not signed by the pinned master. Check that the master approved this browser device.',
  'catalog-signature': 'The catalog signature could not be verified with the pinned master key.',
  'catalog-format': 'The decrypted catalog has an unsupported or invalid format.',
  rollback: 'The catalog conflicts with saved rollback protection. Check the master vault state.',
  storage:
    'The verified catalog could not be saved in this browser profile. Extension storage is limited to 10 MB; a very large catalog or many custom entry icons can exceed it.',
  unknown: 'Catalog sync failed for an unexpected reason.',
};

export function syncFailureMessage(reason: unknown): string {
  if (typeof reason === 'string' && Object.hasOwn(SYNC_FAILURES, reason)) return SYNC_FAILURES[reason] as string;
  return SYNC_FAILURES.unknown as string;
}

export function parseCatalogView(value: unknown): CatalogView | null {
  if (!hasCatalogViewHeader(value)) return null;
  const candidates = responseRows(value, 'entries');
  if (candidates === null) return null;
  const entries = parseCatalogViewEntries(candidates);
  if (entries === null) return null;
  return Object.assign(entries, {
    access: value.access as 'read' | 'write',
    changes: parseChanges(value.changes),
  });
}

function hasCatalogViewHeader(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && (value.access === 'read' || value.access === 'write');
}

function parseCatalogViewEntries(candidates: unknown[]): ApprovedEntry[] | null {
  const entries: ApprovedEntry[] = [];
  const ids = new Set<string>();
  for (const candidate of candidates) {
    const entry = parseCatalogEntry(candidate);
    if (!entry || ids.has(entry.id)) return null;
    ids.add(entry.id);
    entries.push(entry);
  }
  return entries;
}

function parseCatalogEntry(candidate: unknown): ApprovedEntry | null {
  if (!isRecord(candidate)) return null;
  const { id, path, sha256 } = candidate;
  if (!isUuid(id) || !isEntryPath(path) || typeof sha256 !== 'string') return null;
  const fields = parseFields(candidate.fields);
  return fields === null ? null : { id, path, sha256, fields };
}

function isEntryPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024;
}

const NOTES: readonly unknown[] = ['collision', 'base-changed', 'missing', null];

export function parseChanges(value: unknown): ChangeView[] | null {
  return Array.isArray(value) && value.length <= MAX_ROWS && value.every(isChangeView) ? value : null;
}

function isChangeView(value: unknown): value is ChangeView {
  if (!isRecord(value) || !isChangeState(value)) return false;
  const { proposalId, entryId, path, fields, hasLocal, note, origins }: Record<string, unknown> = value;
  return (
    [proposalId, entryId].every(isUuid) &&
    isEntryPath(path) &&
    parseFields(fields) !== null &&
    typeof hasLocal === 'boolean' &&
    NOTES.includes(note) &&
    Array.isArray(origins)
  );
}

function parseFields(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 256) return null;
  const valid = value.every((field) => typeof field === 'string' && field.length > 0 && field.length <= 128);
  return valid ? (value as string[]) : null;
}

/** The bounded row array of a successful list response, or null. */
function responseRows(value: unknown, key: string): unknown[] | null {
  if (!isRecord(value) || value.ok !== true) return null;
  const rows = value[key];
  return Array.isArray(rows) && rows.length <= MAX_ROWS ? rows : null;
}

/** Mappings whose entry is no longer in the verified catalog are hidden. */
export function parseOriginMappings(value: unknown, catalog: readonly EntryRef[]): OriginMappingView[] | null {
  const candidates = responseRows(value, 'mappings');
  if (candidates === null) return null;
  const rows = candidates.map(parseMappingRow);
  if (rows.some((row) => row === null)) return null;
  const known = new Set(catalog.map((entry) => `${entry.id}\n${entry.path}`));
  return (rows as OriginMappingView[]).filter((row) => known.has(`${row.entryId}\n${row.entryPath}`));
}

function parseMappingRow(candidate: unknown): OriginMappingView | null {
  if (!isRecord(candidate)) return null;
  const { origin, entryId, entryPath } = candidate;
  if (typeof origin !== 'string' || exactHttpsOrigin(origin) !== origin) return null;
  if (typeof entryId !== 'string' || typeof entryPath !== 'string') return null;
  return { origin, entryId, entryPath };
}
