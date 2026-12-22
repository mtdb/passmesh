import { validPath } from '../core/format.js';
import { hasExactKeys, hasStringFields, isRecord, isUuid } from '../shared/guards.js';
import { LOCAL_KEYS } from '../shared/storage-keys.js';

const STORAGE_KEY = LOCAL_KEYS.originMappings;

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
    if (!Array.isArray(raw)) invalidMappings();
    const result = raw.map(parseMapping);
    const keys = result.map(({ origin, entryId }) => `${origin}\n${entryId}`);
    if (new Set(keys).size !== keys.length) throw new Error('origin mappings are duplicated');
    return result;
  }

  async set(origin: string, entryId: string, entryPath: string): Promise<void> {
    const mapping = parseMapping({ origin, entryId, entryPath });
    await this.mutate(async (current) => {
      const next = current.filter((item) => item.origin !== mapping.origin || item.entryId !== mapping.entryId);
      return [...next, mapping];
    });
  }

  async remove(origin: string, entryId: string): Promise<void> {
    const canonical = canonicalHttpsOrigin(origin);
    if (!isUuid(entryId)) invalidMapping();
    await this.mutate(async (current) =>
      current.filter((item) => item.origin !== canonical || item.entryId !== entryId),
    );
  }

  /** Drops links whose entry left the catalog or changed path; returns the links that remain. */
  async removeStale(catalogEntries: ReadonlyArray<{ id: string; path: string }>): Promise<OriginMapping[]> {
    const currentEntries = new Map(catalogEntries.map(({ id, path }) => [id, path]));
    return this.mutate(async (current) =>
      current.filter((mapping) => currentEntries.get(mapping.entryId) === mapping.entryPath),
    );
  }

  /** Applies `update` to the stored list, one mutation at a time, writing only when it changed. */
  private async mutate(update: (current: OriginMapping[]) => Promise<OriginMapping[]>): Promise<OriginMapping[]> {
    let release!: () => void;
    const previous = this.serial;
    this.serial = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const current = await this.list();
      const next = await update(current);
      if (JSON.stringify(next) !== JSON.stringify(current)) await chrome.storage.local.set({ [STORAGE_KEY]: next });
      return next;
    } finally {
      release();
    }
  }
}

/** The one store of the worker; its queue orders every change to the stored list. */
export const originMappings = new OriginMappingStore();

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

export function isHttpsOrigin(value: unknown): value is string {
  try {
    return typeof value === 'string' && canonicalHttpsOrigin(value) === value;
  } catch {
    return false;
  }
}

function isMappingRecord(value: unknown): value is OriginMapping {
  return (
    isRecord(value) &&
    hasExactKeys(value, ['origin', 'entryId', 'entryPath']) &&
    hasStringFields(value, ['origin', 'entryId', 'entryPath'])
  );
}

function parseMapping(value: unknown): OriginMapping {
  if (!isMappingRecord(value)) return invalidMappings();
  const origin = canonicalHttpsOrigin(value.origin);
  const { entryId, entryPath } = value;
  if (!isUuid(entryId) || !validPath(entryPath)) invalidMappings();
  return { origin, entryId, entryPath };
}
