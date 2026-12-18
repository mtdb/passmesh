// Typed calls from trusted extension pages to the background worker. Every
// response is parsed defensively; anything unexpected is treated as failure.

import { exactHttpsOrigin } from './dom.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_ROWS = 10_000;

export type CatalogEntryView = { id: string; path: string; fields: string[] };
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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
export async function loadCatalog(): Promise<CatalogEntryView[] | null> {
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

export async function loadMappings(catalog: CatalogEntryView[]): Promise<OriginMappingView[] | null> {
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
  storage: 'The verified catalog could not be saved in this browser profile.',
  unknown: 'Catalog sync failed for an unexpected reason.',
};

export function syncFailureMessage(reason: unknown): string {
  if (typeof reason === 'string' && Object.hasOwn(SYNC_FAILURES, reason)) return SYNC_FAILURES[reason] as string;
  return SYNC_FAILURES.unknown as string;
}

export function parseCatalogView(value: unknown): CatalogEntryView[] | null {
  const candidates = responseRows(value, 'entries');
  if (candidates === null) return null;
  const entries: CatalogEntryView[] = [];
  const ids = new Set<string>();
  for (const candidate of candidates) {
    const entry = parseCatalogEntry(candidate);
    if (entry === null || ids.has(entry.id)) return null;
    ids.add(entry.id);
    entries.push(entry);
  }
  return entries;
}

function parseCatalogEntry(candidate: unknown): CatalogEntryView | null {
  if (!isRecord(candidate)) return null;
  const { id, path } = candidate;
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024) return null;
  const fields = parseFields(candidate.fields);
  return fields === null ? null : { id, path, fields };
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
export function parseOriginMappings(value: unknown, catalog: CatalogEntryView[]): OriginMappingView[] | null {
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
