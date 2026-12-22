// Checks the shape of a change that a trusted page asks for. The proposal's
// own rules, such as its field names, are checked when it is built.

import { isRecord, isUuid } from '../shared/guards.js';
import { isPassphrase } from '../shared/messages.js';
import type { PendingOperation } from '../shared/pending.js';
import type { TextField } from '../shared/stored-text.js';
import { isHttpsOrigin } from './origin-mappings.js';
import type { ChangeRequest } from './submission.js';

/** The change that a proposal message asks for, or null if it is malformed. */
export function parseChangeRequest(op: PendingOperation, message: Record<string, unknown>): ChangeRequest | null {
  const options = parseOptions(message);
  const target = op === 'create' ? parseNewEntry(message) : parseExistingEntry(message);
  if (options === null || target === null) return null;
  if (op === 'delete') return { op, ...target, fields: null, ...options };
  return isFieldList(message.fields) ? { op, ...target, fields: message.fields, ...options } : null;
}

type Target = Pick<ChangeRequest, 'entryId' | 'path' | 'baseSha256'>;

function parseNewEntry({ path }: Record<string, unknown>): Target | null {
  return typeof path === 'string' ? { entryId: null, path, baseSha256: null } : null;
}

function parseExistingEntry({ entryId, baseSha256 }: Record<string, unknown>): Target | null {
  return isUuid(entryId) && typeof baseSha256 === 'string' ? { entryId, path: '', baseSha256 } : null;
}

type Options = Pick<ChangeRequest, 'passphrase' | 'replaces' | 'origin'>;

function parseOptions(message: Record<string, unknown>): Options | null {
  const { passphrase = null, replaces = null, origin = null } = message;
  if (passphrase !== null && !isPassphrase(passphrase)) return null;
  if (replaces !== null && !isUuid(replaces)) return null;
  if (origin !== null && !isHttpsOrigin(origin)) return null;
  return { passphrase, replaces, origin };
}

function isFieldList(value: unknown): value is TextField[] {
  return (
    Array.isArray(value) &&
    value.every((field) => isRecord(field) && typeof field.name === 'string' && typeof field.value === 'string')
  );
}
