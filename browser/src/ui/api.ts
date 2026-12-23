// Typed calls from trusted extension pages to the background worker. The
// worker is part of the same build and checks everything it reads, so a
// successful reply has the declared type; anything else counts as a failure.

import { isRecord } from '../shared/guards.js';
import { type FillResult, type PendingView, parseFillResult } from '../shared/messages.js';
import { type ApprovedEntry, type ChangeView, type EntryVersion, shownVersions } from '../shared/pending.js';

export { isRecord };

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

/** The worker's reply if it reports success, or null. */
async function request<Reply>(message: Record<string, unknown>): Promise<Reply | null> {
  const reply = await send(message).catch(() => null);
  return isRecord(reply) && reply.ok === true ? (reply as Reply) : null;
}

export async function sendOk(message: Record<string, unknown>): Promise<boolean> {
  return (await request(message)) !== null;
}

/** The version shown of every entry, and the pending new entries. */
export function visibleEntries(catalog: CatalogView): EntryVersion[] {
  return shownVersions(catalog, catalog.changes ?? []);
}

/** This browser's pending changes, or null if they could not be read. */
export async function loadChanges(): Promise<ChangeView[] | null> {
  return (await request<{ changes: ChangeView[] }>({ type: 'passmesh:proposal-state' }))?.changes ?? null;
}

/** The pending fill request, if the worker has one for the popup. */
export async function pendingFill(): Promise<PendingView | null> {
  const view = await send({ type: 'passmesh:get-pending' }).catch(() => null);
  return isRecord(view) ? (view as PendingView) : null;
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

export async function enrollmentState(): Promise<EnrollmentView | null> {
  const state = await send({ type: 'passmesh:enrollment-state' });
  // A reply with `ok` is a refusal while a reset is underway.
  return isRecord(state) && !('ok' in state) ? (state as EnrollmentView) : null;
}

export async function sessionState(): Promise<SessionView | null> {
  return request<SessionView>({ type: 'passmesh:session-state' });
}

/** The verified catalog held in worker memory, without contacting GitHub. */
export async function loadCatalog(): Promise<CatalogView | null> {
  type Reply = Pick<CatalogView, 'access' | 'changes'> & { entries: ApprovedEntry[] };
  const reply = await request<Reply>({ type: 'passmesh:catalog' });
  return reply && Object.assign(reply.entries, { access: reply.access, changes: reply.changes });
}

export async function syncCatalog(): Promise<SyncOutcome> {
  const result = await send({ type: 'passmesh:sync' }).catch(() => null);
  if (!isRecord(result)) return { ok: false, message: syncFailureMessage('unknown') };
  if (result.ok === true) return { ok: true };
  if (result.status === 'pending')
    return {
      ok: false,
      message: 'No catalog is published for this browser yet. Try again after the master approves it.',
    };
  return { ok: false, message: syncFailureMessage(result.reason) };
}

/** The linked sites, without those whose entry is no longer in `catalog`. */
export async function loadMappings(catalog: readonly EntryRef[]): Promise<OriginMappingView[] | null> {
  const reply = await request<{ mappings: OriginMappingView[] }>({ type: 'passmesh:origin-mappings' });
  const known = new Set(catalog.map((entry) => `${entry.id}\n${entry.path}`));
  return reply?.mappings.filter((row) => known.has(`${row.entryId}\n${row.entryPath}`)) ?? null;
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

function syncFailureMessage(reason: unknown): string {
  if (typeof reason === 'string' && Object.hasOwn(SYNC_FAILURES, reason)) return SYNC_FAILURES[reason] as string;
  return SYNC_FAILURES.unknown as string;
}
