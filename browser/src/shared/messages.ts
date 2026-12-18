// Runtime message contracts. Every message is validated on receipt: content
// scripts run next to a hostile page, so their payloads are untrusted.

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

export type Candidate = { entryId: string; label: string };
export type PendingView = {
  requestId: string;
  origin: string;
  inFrame: boolean;
  fields: Field[];
  candidates: Candidate[];
  entries: Candidate[];
  popupOpened: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ENTRY_ID = /^[a-z0-9-]{1,64}$/;
const MAX_VALUE_BYTES = 4096;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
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
  if (type !== 'passmesh:request-fill' || typeof targetId !== 'string' || !UUID.test(targetId)) return null;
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
  if (message.type !== 'passmesh:link-pending' || !isUuidString(message.requestId) || !isEntryId(message.entryId))
    return null;
  return { type: 'passmesh:link-pending', requestId: message.requestId, entryId: message.entryId };
}

function hasAuthorizeKeys(message: Record<string, unknown>): boolean {
  if (hasExactKeys(message, ['type', 'requestId', 'entryId'])) return true;
  return hasExactKeys(message, ['type', 'requestId', 'entryId', 'passphrase']);
}

function isUuidString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return UUID.test(value);
}

function isEntryId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return ENTRY_ID.test(value);
}

function validPassphrase(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0) return false;
  return value.length <= 4096;
}

function parseAuthorizePassphrase(message: Record<string, unknown>): string | null | undefined {
  if (!Object.hasOwn(message, 'passphrase')) return undefined;
  const value = message.passphrase;
  if (!validPassphrase(value)) return null;
  return value;
}

export function parseAuthorize(message: unknown): Authorize | null {
  if (!isRecord(message)) return null;
  if (!hasAuthorizeKeys(message)) return null;
  if (message.type !== 'passmesh:authorize') return null;
  const requestId = message.requestId;
  if (!isUuidString(requestId)) return null;
  const entryId = message.entryId;
  if (!isEntryId(entryId)) return null;
  const passphrase = parseAuthorizePassphrase(message);
  if (passphrase === null) return null;
  const authorize: Authorize = { type: 'passmesh:authorize', requestId, entryId };
  if (passphrase !== undefined) authorize.passphrase = passphrase;
  return authorize;
}

export function parseFillCommand(message: unknown, allowed: readonly Field[]): FillCommand | null {
  if (!isRecord(message) || !hasExactKeys(message, ['type', 'targetId', 'values'])) return null;
  const { type, targetId, values } = message;
  if (type !== 'passmesh:fill' || typeof targetId !== 'string' || !UUID.test(targetId)) return null;
  const parsed = parseFillValues(values, allowed);
  return parsed === null ? null : { type, targetId, values: parsed };
}

function parseFillValues(values: unknown, allowed: readonly Field[]): FillValues | null {
  if (!isRecord(values)) return null;
  const entries = Object.entries(values);
  const valid =
    entries.length > 0 &&
    entries.every(([field, value]) => (allowed as readonly string[]).includes(field) && isFillValue(value));
  return valid ? (Object.fromEntries(entries) as FillValues) : null;
}

function isFillValue(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && new TextEncoder().encode(value).length <= MAX_VALUE_BYTES;
}

export function isAvailability(value: unknown): value is Availability {
  return (
    isRecord(value) &&
    hasExactKeys(value, LOGIN_FIELDS) &&
    LOGIN_FIELDS.every((field) => typeof value[field] === 'boolean')
  );
}
