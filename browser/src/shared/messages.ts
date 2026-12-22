// Runtime message contracts. Every message is validated on receipt: content
// scripts run next to a hostile page, so their payloads are untrusted.

import { hasExactKeys, isRecord, isUuid } from './guards.js';
import type { PendingOperation, PendingState } from './pending.js';

export const LOGIN_FIELDS = ['username', 'password', 'totp'] as const;
export type LoginField = (typeof LOGIN_FIELDS)[number];

// Card fields exist only for the test-only harness probe (docs/autofill-spike.md, task 8).
export const CARD_FIELDS = ['cardName', 'cardNumber', 'expirationMonth', 'expirationYear', 'cardSecurityCode'] as const;
export type CardField = (typeof CARD_FIELDS)[number];

export type Field = LoginField | CardField;
export type FillValues = Partial<Record<Field, string>>;
export type Availability = Record<LoginField, boolean>;

// Content script -> background.
export type AvailabilityRequest = { type: 'passmesh:availability' };
export type FillRequest = { type: 'passmesh:request-fill'; targetId: string; fields: Field[] };

// Trusted popup -> background.
export type PendingQuery = { type: 'passmesh:get-pending' };
export type Authorize = { type: 'passmesh:authorize'; requestId: string; entryId: string; passphrase?: string };
export type LinkPending = { type: 'passmesh:link-pending'; requestId: string; entryId: string };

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

const ENTRY_ID = /^[a-z0-9-]{1,64}$/;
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

function isFieldList(value: unknown, allowed: readonly Field[]): value is Field[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= allowed.length &&
    new Set(value).size === value.length &&
    value.every((field) => typeof field === 'string' && (allowed as readonly string[]).includes(field))
  );
}

function isEntryId(value: unknown): value is string {
  return typeof value === 'string' && ENTRY_ID.test(value);
}

export function newId(): string {
  return crypto.randomUUID();
}

export function parseAvailabilityRequest(message: unknown): AvailabilityRequest | null {
  return isRecord(message) && hasExactKeys(message, ['type']) && message.type === 'passmesh:availability'
    ? { type: 'passmesh:availability' }
    : null;
}

export function parseFillRequest(message: unknown, allowed: readonly Field[]): FillRequest | null {
  if (!isRecord(message) || !hasExactKeys(message, ['type', 'targetId', 'fields'])) return null;
  const { type, targetId, fields } = message;
  if (type !== 'passmesh:request-fill' || !isUuid(targetId)) return null;
  if (!isFieldList(fields, allowed)) return null;
  return { type, targetId, fields };
}

export function parsePendingQuery(message: unknown): PendingQuery | null {
  return isRecord(message) && hasExactKeys(message, ['type']) && message.type === 'passmesh:get-pending'
    ? { type: 'passmesh:get-pending' }
    : null;
}

export function parseLinkPending(message: unknown): LinkPending | null {
  if (!isRecord(message) || !hasExactKeys(message, ['type', 'requestId', 'entryId'])) return null;
  if (message.type !== 'passmesh:link-pending' || !isUuid(message.requestId) || !isEntryId(message.entryId))
    return null;
  return { type: 'passmesh:link-pending', requestId: message.requestId, entryId: message.entryId };
}

const AUTHORIZE_KEYS = ['type', 'requestId', 'entryId'] as const;

/** The passphrase is optional: absent while a timed unlock holds, required otherwise. */
function authorizePassphrase(message: Record<string, unknown>): { passphrase?: string } | null {
  if (hasExactKeys(message, AUTHORIZE_KEYS)) return {};
  if (!hasExactKeys(message, [...AUTHORIZE_KEYS, 'passphrase'])) return null;
  return isPassphrase(message.passphrase) ? { passphrase: message.passphrase } : null;
}

export function parseAuthorize(message: unknown): Authorize | null {
  if (!isRecord(message) || message.type !== 'passmesh:authorize') return null;
  const { requestId, entryId } = message;
  const passphrase = authorizePassphrase(message);
  if (passphrase === null || !isUuid(requestId) || !isEntryId(entryId)) return null;
  return { type: 'passmesh:authorize', requestId, entryId, ...passphrase };
}

export function parseFillCommand(message: unknown, allowed: readonly Field[]): FillCommand | null {
  if (!isRecord(message) || !hasExactKeys(message, ['type', 'targetId', 'values'])) return null;
  const { type, targetId, values } = message;
  if (type !== 'passmesh:fill' || !isUuid(targetId)) return null;
  if (!isRecord(values) || !isRequestedFillValues(values, allowed, allowed)) return null;
  return { type, targetId, values: { ...values } as FillValues };
}

function isFillValue(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && new TextEncoder().encode(value).length <= MAX_FILL_VALUE_BYTES
  );
}

/**
 * Non-empty values of at most MAX_FILL_VALUE_BYTES, each for a field that is
 * both allowed and requested. The worker and the content script apply the
 * same rule, so a value the worker releases is never refused by the page.
 */
export function isRequestedFillValues(
  values: Record<string, unknown>,
  requested: readonly Field[],
  allowed: readonly Field[],
): boolean {
  const entries = Object.entries(values);
  return (
    entries.length > 0 &&
    entries.every(
      ([field, value]) =>
        (allowed as readonly string[]).includes(field) &&
        (requested as readonly string[]).includes(field) &&
        isFillValue(value),
    )
  );
}

export function parseFillResult(value: unknown): FillResult | null {
  if (!isRecord(value)) return null;
  if (value.ok === true)
    return Array.isArray(value.filled) && typeof value.skipped === 'number' ? (value as FillResult) : null;
  return value.ok === false && typeof value.reason === 'string' ? (value as FillResult) : null;
}

export function isAvailability(value: unknown): value is Availability {
  return (
    isRecord(value) &&
    hasExactKeys(value, LOGIN_FIELDS) &&
    LOGIN_FIELDS.every((field) => typeof value[field] === 'boolean')
  );
}
