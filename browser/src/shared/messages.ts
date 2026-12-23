// Runtime message contracts. Every message is validated on receipt: content
// scripts run next to a hostile page, so their payloads are untrusted.

import { hasExactKeys, isRecord, isUuid } from './guards.js';
import type { PendingOperation, PendingState } from './pending.js';

export const LOGIN_FIELDS = ['username', 'password', 'totp'] as const;
export type Field = (typeof LOGIN_FIELDS)[number];
export type FillValues = Partial<Record<Field, string>>;

// Content script -> background.
export type FillRequest = { type: 'passmesh:request-fill'; targetId: string; fields: Field[] };

// Background -> one content script document.
export type FillCommand = { type: 'passmesh:fill'; targetId: string; values: FillValues };

export type FillFailure =
  | 'unknown-target'
  | 'target-disconnected'
  | 'target-not-visible'
  | 'unsafe-form-action'
  | 'nothing-filled'
  | 'target-unavailable'
  | 'request-expired'
  | 'entry-not-allowed'
  | 'invalid-message';
// A fill result names fields, never values.
export type FillResult = { ok: true; filled: Field[]; skipped: number } | { ok: false; reason: FillFailure };

/** `pending` is the change that is on its way for the entry. Only the popup sees candidates. */
export type Candidate = {
  entryId: string;
  label: string;
  pending?: { op: PendingOperation; state: PendingState };
};
export type PendingView = {
  requestId: string;
  origin: string;
  inFrame: boolean;
  fields: Field[];
  candidates: Candidate[];
  entries: Candidate[];
  popupOpened: boolean;
};

const MAX_PASSPHRASE = 4096;

/** The largest value one fill may insert into a page field. */
export const MAX_FILL_VALUE_BYTES = 4096;

/** Secret key session lengths in milliseconds; 0 asks for the passphrase on every use. */
export const SESSION_TIMEOUTS_MS = [0, 60_000, 300_000, 900_000] as const;
export type SessionTimeout = (typeof SESSION_TIMEOUTS_MS)[number];
export const DEFAULT_SESSION_TIMEOUT_MS: SessionTimeout = 300_000;

export function isSessionTimeout(value: unknown): value is SessionTimeout {
  return (SESSION_TIMEOUTS_MS as readonly unknown[]).includes(value);
}

/** A secret key passphrase as accepted in a message. */
export function isPassphrase(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PASSPHRASE;
}

/** Entry icons are stored as small PNG data URLs, never as SVG or remote URLs. */
export const MAX_ICON_DATA_URL = 64 * 1024;
const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

export function isIconDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_ICON_DATA_URL && PNG_DATA_URL.test(value);
}

function isFieldList(value: unknown): value is Field[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    new Set(value).size === value.length &&
    value.every((field) => LOGIN_FIELDS.includes(field))
  );
}

export function parseFillRequest(message: unknown): FillRequest | null {
  if (!isRecord(message) || !hasExactKeys(message, ['type', 'targetId', 'fields'])) return null;
  const { type, targetId, fields } = message;
  if (type !== 'passmesh:request-fill' || !isUuid(targetId)) return null;
  if (!isFieldList(fields)) return null;
  return { type, targetId, fields };
}

export function parseFillCommand(message: unknown): FillCommand | null {
  if (!isRecord(message) || !hasExactKeys(message, ['type', 'targetId', 'values'])) return null;
  const { type, targetId, values } = message;
  if (type !== 'passmesh:fill' || !isUuid(targetId)) return null;
  if (!isRecord(values) || !isRequestedFillValues(values, LOGIN_FIELDS)) return null;
  return { type, targetId, values: { ...values } as FillValues };
}

function isFillValue(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && new TextEncoder().encode(value).length <= MAX_FILL_VALUE_BYTES
  );
}

/**
 * Non-empty values of at most MAX_FILL_VALUE_BYTES, each for a requested
 * field. The worker and the content script apply the
 * same rule, so a value the worker releases is never refused by the page.
 */
export function isRequestedFillValues(values: Record<string, unknown>, requested: readonly Field[]): boolean {
  const entries = Object.entries(values);
  return (
    entries.length > 0 &&
    entries.every(([field, value]) => (requested as readonly string[]).includes(field) && isFillValue(value))
  );
}

export function parseFillResult(value: unknown): FillResult | null {
  if (!isRecord(value)) return null;
  if (value.ok === true)
    return Array.isArray(value.filled) && typeof value.skipped === 'number' ? (value as FillResult) : null;
  return value.ok === false && typeof value.reason === 'string' ? (value as FillResult) : null;
}
