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
const RFC3339 = /^(\d{4})-(0[1-9]|1[0-2])-([0-2]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
function validIssuedAt(value: string): boolean {
  const match = RFC3339.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1]! && Number.isFinite(Date.parse(value));
}
const controls = /\p{Cc}/u;
type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (): never => { throw new Error('invalid vault data'); };
const text = (v: unknown): v is string => typeof v === 'string';
const boundedName = (v: unknown): v is string => text(v) && new TextEncoder().encode(v).length > 0 && new TextEncoder().encode(v).length <= 128 && v.normalize('NFC') === v && !controls.test(v);
export function validPath(v: unknown): v is string {
  if (!text(v) || new TextEncoder().encode(v).length > 1024 || v.normalize('NFC') !== v || controls.test(v)) return false;
  return v.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}
function header(v: Obj, kind: string): void { if (v.schema !== 1 || v.kind !== kind) fail(); }

export type VaultInfo = { schema: 1; master_public_key: string };
export type CatalogEntry = { id: string; path: string; sha256: string; fields: string[] };
export type Catalog = { schema: 1; kind: 'catalog'; device_id: string; generation: number; issued_at: string; entries: CatalogEntry[] };
export type Entry = { schema: 1; kind: 'entry'; id: string; path: string; fields: { name: string; value: string }[] };

export function parseVault(data: Uint8Array): VaultInfo {
  const v = parseStrictJson(data, MAX_VAULT_BYTES);
  if (!object(v) || v.schema !== 1 || !text(v.master_public_key) || !v.master_public_key.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')) fail();
  return v as unknown as VaultInfo;
}

export function parseCatalog(data: Uint8Array, deviceId: string): Catalog {
  const v = parseStrictJson(data, MAX_CATALOG_BYTES);
  if (!object(v)) fail(); const o = v as Obj; header(o, 'catalog');
  if (o.device_id !== deviceId || !UUID.test(deviceId) || !Number.isSafeInteger(o.generation) || (o.generation as number) < 1 || (o.generation as number) > Number.MAX_SAFE_INTEGER || !text(o.issued_at) || !validIssuedAt(o.issued_at) || !Array.isArray(o.entries) || o.entries.length > 10_000) fail();
  const ids = new Set<string>(), paths = new Set<string>();
  const entries = (o.entries as unknown[]).map((item): CatalogEntry => {
    if (!object(item)) fail(); const e = item as Obj;
    if (!text(e.id) || !UUID.test(e.id) || !validPath(e.path) || !text(e.sha256) || !HASH.test(e.sha256) || !Array.isArray(e.fields) || e.fields.length < 1 || e.fields.length > 256 || !e.fields.every(boundedName)) fail();
    const fields = e.fields as string[];
    if (new Set(fields).size !== fields.length || ids.has(e.id as string) || paths.has(e.path as string)) fail();
    ids.add(e.id as string); paths.add(e.path as string);
    return { id: e.id as string, path: e.path as string, sha256: e.sha256 as string, fields: [...fields] };
  });
  return { schema: 1, kind: 'catalog', device_id: deviceId, generation: o.generation as number, issued_at: o.issued_at as string, entries };
}

export function parseEntry(data: Uint8Array, expected: CatalogEntry): Entry {
  const v = parseStrictJson(data, MAX_ENTRY_BYTES);
  if (!object(v)) fail(); const o = v as Obj; header(o, 'entry');
  if (o.id !== expected.id || o.path !== expected.path || !Array.isArray(o.fields) || o.fields.length !== expected.fields.length) fail();
  const fields = (o.fields as unknown[]).map((field): {name: string; value: string} => {
    if (!object(field)) fail(); const f = field as Obj;
    if (!boundedName(f.name) || !text(f.value)) fail();
    return { name: f.name as string, value: f.value as string };
  });
  if (fields.some((field, i) => field.name !== expected.fields[i]) || new Set(fields.map((f) => f.name)).size !== fields.length) fail();
  return { schema: 1, kind: 'entry', id: expected.id, path: expected.path, fields };
}

export async function sha256(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength); copy.set(data);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy.buffer));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function checkRollback(previous: { generation: number; catalogHash: string } | null, next: { generation: number; catalogHash: string }): void {
  if (previous && (next.generation < previous.generation || (next.generation === previous.generation && next.catalogHash !== previous.catalogHash))) fail();
}
