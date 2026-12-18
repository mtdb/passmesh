import { parseStrictJson } from './strict-json.js';

export const MAX_VAULT_BYTES = 64 * 1024;
export const MAX_CATALOG_BYTES = 10 * 1024 * 1024;
export const MAX_ENTRY_BYTES = 1024 * 1024;
export const CIPHER_OVERHEAD = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
// Match the RFC 3339 timestamps accepted by Go's time.Time JSON decoder.
// Date.parse alone is deliberately permissive (for example, it accepts a year
// or date-only string), which would make browser validation differ from Core.
const RFC3339 =
  /^(\d{4})-(0[1-9]|1[0-2])-([0-2]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const controls = /\p{Cc}/u;
const utf8 = new TextEncoder();
type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (): never => {
  throw new Error('invalid vault data');
};
const text = (v: unknown): v is string => typeof v === 'string';
const byteLength = (value: string): number => utf8.encode(value).length;

function validIssuedAt(value: string): boolean {
  const match = RFC3339.exec(value);
  if (!match) return false;
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0) && Number.isFinite(Date.parse(value));
}

function boundedName(v: unknown): v is string {
  if (!text(v)) return false;
  const size = byteLength(v);
  if (size === 0) return false;
  if (size > 128) return false;
  if (v.normalize('NFC') !== v) return false;
  return !controls.test(v);
}

export function validPath(v: unknown): v is string {
  if (!text(v)) return false;
  if (byteLength(v) > 1024) return false;
  if (v.normalize('NFC') !== v) return false;
  if (controls.test(v)) return false;
  return v.split('/').every(validPathSegment);
}

function validPathSegment(part: string): boolean {
  if (part === '') return false;
  if (part === '.') return false;
  return part !== '..';
}

function header(v: Obj, kind: string): void {
  if (v.schema !== 1) fail();
  if (v.kind !== kind) fail();
}

export type VaultInfo = { schema: 1; master_public_key: string };
export type CatalogEntry = { id: string; path: string; sha256: string; fields: string[] };
export type Catalog = {
  schema: 1;
  kind: 'catalog';
  device_id: string;
  generation: number;
  issued_at: string;
  entries: CatalogEntry[];
};
export type Entry = { schema: 1; kind: 'entry'; id: string; path: string; fields: { name: string; value: string }[] };

export function parseVault(data: Uint8Array): VaultInfo {
  const v = parseStrictJson(data, MAX_VAULT_BYTES);
  if (!object(v)) return fail();
  const o = v;
  if (o.schema !== 1) fail();
  if (!text(o.master_public_key)) return fail();
  if (!o.master_public_key.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')) fail();
  return o as unknown as VaultInfo;
}

function validCatalogIdentity(o: Obj, deviceId: string): boolean {
  if (o.device_id !== deviceId) return false;
  return UUID.test(deviceId);
}

function validGeneration(value: unknown): boolean {
  if (!Number.isSafeInteger(value)) return false;
  const generation = value as number;
  return generation >= 1 && generation <= Number.MAX_SAFE_INTEGER;
}

function validCatalogMeta(o: Obj): boolean {
  if (!validGeneration(o.generation)) return false;
  if (!text(o.issued_at)) return false;
  if (!validIssuedAt(o.issued_at)) return false;
  if (!Array.isArray(o.entries)) return false;
  return o.entries.length <= 10_000;
}

function validCatalogFields(fields: unknown): fields is string[] {
  if (!Array.isArray(fields)) return false;
  if (fields.length < 1) return false;
  if (fields.length > 256) return false;
  return fields.every(boundedName);
}

function validEntryDescriptor(e: Obj): boolean {
  if (!text(e.id)) return false;
  if (!UUID.test(e.id)) return false;
  if (!validPath(e.path)) return false;
  if (!text(e.sha256)) return false;
  if (!HASH.test(e.sha256)) return false;
  return validCatalogFields(e.fields);
}

function uniqueFields(fields: string[]): boolean {
  return new Set(fields).size === fields.length;
}

function parseCatalogEntry(item: unknown, ids: Set<string>, paths: Set<string>): CatalogEntry {
  if (!object(item)) fail();
  const e = item as Obj;
  if (!validEntryDescriptor(e)) fail();
  const fields = e.fields as string[];
  if (!uniqueFields(fields)) fail();
  if (ids.has(e.id as string) || paths.has(e.path as string)) fail();
  ids.add(e.id as string);
  paths.add(e.path as string);
  return { id: e.id as string, path: e.path as string, sha256: e.sha256 as string, fields: [...fields] };
}

export function parseCatalog(data: Uint8Array, deviceId: string): Catalog {
  const v = parseStrictJson(data, MAX_CATALOG_BYTES);
  if (!object(v)) fail();
  const o = v as Obj;
  header(o, 'catalog');
  if (!validCatalogIdentity(o, deviceId)) fail();
  if (!validCatalogMeta(o)) fail();
  const ids = new Set<string>(),
    paths = new Set<string>();
  const entries = (o.entries as unknown[]).map((item) => parseCatalogEntry(item, ids, paths));
  return {
    schema: 1,
    kind: 'catalog',
    device_id: deviceId,
    generation: o.generation as number,
    issued_at: o.issued_at as string,
    entries,
  };
}

function matchesEntryIdentity(o: Obj, expected: CatalogEntry): boolean {
  if (o.id !== expected.id) return false;
  return o.path === expected.path;
}

function hasExpectedFieldCount(fields: unknown, count: number): fields is unknown[] {
  if (!Array.isArray(fields)) return false;
  return fields.length === count;
}

function parseEntryField(field: unknown): { name: string; value: string } {
  if (!object(field)) fail();
  const f = field as Obj;
  if (!boundedName(f.name)) fail();
  if (!text(f.value)) fail();
  return { name: f.name as string, value: f.value as string };
}

function matchesExpectedFieldNames(fields: Array<{ name: string; value: string }>, expected: string[]): boolean {
  if (fields.length !== expected.length) return false;
  return fields.every((field, index) => field.name === expected[index]);
}

function uniqueFieldObjects(fields: Array<{ name: string; value: string }>): boolean {
  return new Set(fields.map((field) => field.name)).size === fields.length;
}

export function parseEntry(data: Uint8Array, expected: CatalogEntry): Entry {
  const v = parseStrictJson(data, MAX_ENTRY_BYTES);
  if (!object(v)) fail();
  const o = v as Obj;
  header(o, 'entry');
  if (!matchesEntryIdentity(o, expected)) fail();
  if (!hasExpectedFieldCount(o.fields, expected.fields.length)) fail();
  const fields = (o.fields as unknown[]).map(parseEntryField);
  if (!matchesExpectedFieldNames(fields, expected.fields)) fail();
  if (!uniqueFieldObjects(fields)) fail();
  return { schema: 1, kind: 'entry', id: expected.id, path: expected.path, fields };
}

export async function sha256(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy.buffer));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function rollbackRegressed(
  previous: { generation: number; catalogHash: string },
  next: { generation: number; catalogHash: string },
): boolean {
  if (next.generation < previous.generation) return true;
  if (next.generation > previous.generation) return false;
  return next.catalogHash !== previous.catalogHash;
}

export function checkRollback(
  previous: { generation: number; catalogHash: string } | null,
  next: { generation: number; catalogHash: string },
): void {
  if (!previous) return;
  if (rollbackRegressed(previous, next)) fail();
}
