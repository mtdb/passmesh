import { isRecord, isUuid } from '../shared/guards.js';
import { validName, validPath } from '../shared/names.js';
import { parseStrictJson } from './strict-json.js';

export { validName, validPath };

export const MAX_VAULT_BYTES = 64 * 1024;
export const MAX_CATALOG_BYTES = 10 * 1024 * 1024;
export const MAX_ENTRY_BYTES = 1024 * 1024;
/** Allowance for OpenPGP packet overhead when bounding an encrypted file. */
export const CIPHER_OVERHEAD = 256 * 1024;
const HASH = /^[0-9a-f]{64}$/;
// Match the RFC 3339 timestamps accepted by Go's time.Time JSON decoder.
// Date.parse alone is deliberately permissive (for example, it accepts a year
// or date-only string), which would make browser validation differ from Core.
const RFC3339 =
  /^(\d{4})-(0[1-9]|1[0-2])-([0-2]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function fail(): never {
  throw new Error('invalid vault data');
}

function validIssuedAt(value: unknown): value is string {
  const match = typeof value === 'string' ? RFC3339.exec(value) : null;
  if (!match) return false;
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0) && Number.isFinite(Date.parse(match[0]));
}

function isHash(value: unknown): value is string {
  return typeof value === 'string' && HASH.test(value);
}

function isWholeNumber(value: unknown, min: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min;
}

function isUnique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

/** The decoded object of one file, with the schema and kind that every file but vault.json names. */
function parseFile(data: Uint8Array, limit: number, kind: string): Record<string, unknown> {
  const value = parseStrictJson(data, limit);
  if (!isRecord(value) || value.schema !== 1 || value.kind !== kind) fail();
  return value;
}

export type VaultInfo = { schema: 1; master_public_key: string };
export type CatalogEntry = { id: string; path: string; sha256: string; fields: string[] };
export type ProposalOutcome = { seq: number; status: 'applied' | 'conflict' | 'rejected' };
export type Catalog = {
  schema: 1;
  kind: 'catalog';
  device_id: string;
  generation: number;
  issued_at: string;
  entries: CatalogEntry[];
  access: 'read' | 'write';
  proposals_through: number;
  proposal_outcomes: ProposalOutcome[];
};
type Field = { name: string; value: string };
export type Entry = { schema: 1; kind: 'entry'; id: string; path: string; fields: Field[] };
export type Proposal = {
  schema: 1;
  kind: 'proposal';
  id: string;
  device_id: string;
  seq: number;
  op: 'create' | 'update' | 'delete';
  entry: { id: string; path: string; fields?: Field[] };
  base_sha256?: string;
};

export function parseProposal(data: Uint8Array): Proposal {
  const file = parseFile(data, MAX_ENTRY_BYTES, 'proposal');
  const { id, device_id, seq } = file;
  if (!isUuid(id) || !isUuid(device_id) || !isWholeNumber(seq, 1)) fail();
  return { schema: 1, kind: 'proposal', id, device_id, seq, ...parseChange(file) };
}

/** A create has no base, and a delete has no fields. */
function parseChange(file: Record<string, unknown>): Pick<Proposal, 'op' | 'entry' | 'base_sha256'> {
  const { op, base_sha256 } = file;
  const { fields, ...entry } = parseTarget(file.entry);
  if (op === 'create' && base_sha256 === undefined) return { op, entry: { ...entry, fields: parseFields(fields) } };
  if (!isHash(base_sha256)) fail();
  if (op === 'update') return { op, entry: { ...entry, fields: parseFields(fields) }, base_sha256 };
  if (op !== 'delete' || fields !== undefined) fail();
  return { op, entry, base_sha256 };
}

function parseTarget(entry: unknown): { id: string; path: string; fields: unknown } {
  if (!isRecord(entry) || !isUuid(entry.id) || !validPath(entry.path)) fail();
  return { id: entry.id, path: entry.path, fields: entry.fields };
}

function parseFields(value: unknown): Field[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 256) fail();
  const fields = value.map(parseField);
  if (!isUnique(fields.map((field) => field.name))) fail();
  return fields;
}

function parseField(field: unknown): Field {
  if (!isRecord(field) || !validName(field.name) || typeof field.value !== 'string') fail();
  return { name: field.name, value: field.value };
}

export function parseVault(data: Uint8Array): VaultInfo {
  const value = parseStrictJson(data, MAX_VAULT_BYTES);
  if (!isRecord(value) || value.schema !== 1) fail();
  const { master_public_key } = value;
  if (typeof master_public_key !== 'string' || !master_public_key.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----'))
    fail();
  return { schema: 1, master_public_key };
}

function parseCatalogEntry(item: unknown): CatalogEntry {
  if (!isRecord(item) || !isHash(item.sha256)) fail();
  const { id, path, fields } = parseTarget(item);
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 256) fail();
  if (!fields.every(validName) || !isUnique(fields)) fail();
  return { id, path, sha256: item.sha256, fields };
}

function parseCatalogEntries(value: unknown): CatalogEntry[] {
  if (!Array.isArray(value) || value.length > 10_000) fail();
  const entries = value.map(parseCatalogEntry);
  if (!isUnique(entries.map((entry) => entry.id)) || !isUnique(entries.map((entry) => entry.path))) fail();
  return entries;
}

export function parseCatalog(data: Uint8Array, deviceId: string): Catalog {
  const file = parseFile(data, MAX_CATALOG_BYTES, 'catalog');
  const { generation, issued_at, access = 'read', proposals_through = 0, proposal_outcomes = [] } = file;
  if (!isUuid(deviceId) || file.device_id !== deviceId) fail();
  if (!isWholeNumber(generation, 1) || !validIssuedAt(issued_at)) fail();
  if (access !== 'read' && access !== 'write') fail();
  if (!isWholeNumber(proposals_through, 0)) fail();
  return {
    schema: 1,
    kind: 'catalog',
    device_id: deviceId,
    generation,
    issued_at,
    entries: parseCatalogEntries(file.entries),
    access,
    proposals_through,
    proposal_outcomes: parseProposalOutcomes(proposal_outcomes, proposals_through),
  };
}

/** At most 100 outcomes, in increasing sequence order. */
function parseProposalOutcomes(value: unknown, through: number): ProposalOutcome[] {
  if (!Array.isArray(value) || value.length > 100) fail();
  let last = 0;
  return value.map((item) => {
    const outcome = parseProposalOutcome(item);
    if (outcome.seq <= last || outcome.seq > through) fail();
    last = outcome.seq;
    return outcome;
  });
}

function parseProposalOutcome(item: unknown): ProposalOutcome {
  if (!isRecord(item) || !isWholeNumber(item.seq, 1)) fail();
  const { seq, status } = item;
  if (status !== 'applied' && status !== 'conflict' && status !== 'rejected') fail();
  return { seq, status };
}

export function parseEntry(data: Uint8Array, expected: CatalogEntry): Entry {
  const file = parseFile(data, MAX_ENTRY_BYTES, 'entry');
  if (file.id !== expected.id || file.path !== expected.path) fail();
  const fields = parseFields(file.fields);
  if (fields.length !== expected.fields.length) fail();
  if (fields.some((field, index) => field.name !== expected.fields[index])) fail();
  return { schema: 1, kind: 'entry', id: expected.id, path: expected.path, fields };
}

export async function sha256(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy.buffer));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

type CatalogVersion = { generation: number; catalogHash: string };

export function checkRollback(previous: CatalogVersion | null, next: CatalogVersion): void {
  if (!previous || next.generation > previous.generation) return;
  if (next.generation < previous.generation || next.catalogHash !== previous.catalogHash) fail();
}
