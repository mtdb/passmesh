import { validPath } from '../core/format.js';

const STORAGE_KEY = 'passmesh.origin-mappings.v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type OriginMapping = { origin: string; entryId: string; entryPath: string };

function invalidMapping(): never {
  throw new Error('invalid origin mapping');
}

function invalidMappings(): never {
  throw new Error('origin mappings are invalid');
}

/** Trusted extension-profile storage for explicit per-entry HTTPS bindings. */
export class OriginMappingStore {
  private serial: Promise<void> = Promise.resolve();

  async list(): Promise<OriginMapping[]> {
    const raw = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw new Error('origin mappings are invalid');
    const result = raw.map(parseMapping);
    const keys = result.map(({ origin, entryId }) => `${origin}\n${entryId}`);
    if (new Set(keys).size !== keys.length) throw new Error('origin mappings are duplicated');
    return result;
  }

  async set(origin: string, entryId: string, entryPath: string): Promise<void> {
    const mapping = parseMapping({ origin, entryId, entryPath });
    await this.mutate(async (current) => {
      const next = current.filter((item) => item.origin !== mapping.origin || item.entryId !== mapping.entryId);
      next.push(mapping);
      return next;
    });
  }

  async remove(origin: string, entryId: string): Promise<void> {
    const canonical = canonicalHttpsOrigin(origin);
    if (!UUID.test(entryId)) throw new Error('invalid origin mapping');
    await this.mutate(async (current) =>
      current.filter((item) => item.origin !== canonical || item.entryId !== entryId),
    );
  }

  async removeStale(catalogEntries: ReadonlyArray<{ id: string; path: string }>): Promise<OriginMapping[]> {
    const currentEntries = new Map(catalogEntries.map(({ id, path }) => [id, path]));
    let remaining: OriginMapping[] = [];
    await this.mutate(async (current) => {
      remaining = current.filter((mapping) => currentEntries.get(mapping.entryId) === mapping.entryPath);
      return remaining;
    });
    return remaining;
  }

  private async mutate(update: (current: OriginMapping[]) => Promise<OriginMapping[]>): Promise<void> {
    let release!: () => void;
    const previous = this.serial;
    this.serial = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const next = await update(await this.list());
      await chrome.storage.local.set({ [STORAGE_KEY]: next });
    } finally {
      release();
    }
  }
}

function isCanonicalHttpsUrl(url: URL, value: string): boolean {
  if (url.protocol !== 'https:') return false;
  if (url.origin !== value) return false;
  if (url.username) return false;
  if (url.password) return false;
  if (url.pathname !== '/') return false;
  if (url.search) return false;
  return url.hash === '';
}

export function canonicalHttpsOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalidMapping();
  }
  if (!isCanonicalHttpsUrl(url, value)) invalidMapping();
  return url.origin;
}

function hasStringKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof record[key] === 'string');
}

type MappingRecord = { origin: string; entryId: string; entryPath: string };

function isMappingRecord(value: unknown): value is MappingRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 3) return false;
  return hasStringKeys(record, ['origin', 'entryId', 'entryPath']);
}

function parseMapping(value: unknown): OriginMapping {
  if (!isMappingRecord(value)) return invalidMappings();
  const origin = canonicalHttpsOrigin(value.origin);
  const { entryId, entryPath } = value;
  if (!UUID.test(entryId)) invalidMappings();
  if (!validPath(entryPath)) invalidMappings();
  return { origin, entryId, entryPath };
}
