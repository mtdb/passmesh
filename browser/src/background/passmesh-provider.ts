import type { Availability, Candidate, Field, FillValues } from '../shared/messages.js';
import { otpCode } from '../core/otp.js';
import type { Catalog, Entry } from '../core/format.js';
import { canonicalHttpsOrigin, OriginMappingStore, type OriginMapping } from './origin-mappings.js';

export type ProviderReader = {
  syncedCatalog(): Catalog | null;
  readEntry(entryId: string, passphrase?: string | null): Promise<Pick<Entry, 'id' | 'path' | 'fields'> | null>;
};

const EMPTY: Availability = { username: false, password: false, totp: false };

/** Read-only provider: bindings are local, explicit, exact-origin grants. */
export class PassmeshCredentialProvider {
  private catalog: Catalog | null = null;
  private mappings: OriginMapping[] = [];
  private epoch = 0;

  constructor(private readonly reader: ProviderReader, private readonly store: OriginMappingStore) {}

  /** Refresh after worker startup and after every successful or failed sync. */
  async refresh(catalog = this.reader.syncedCatalog()): Promise<void> {
    const epoch = ++this.epoch;
    this.invalidateCache();
    this.mappings = [];
    if (catalog === null) return;
    const mappings = await this.store.removeStale(catalog.entries.map(({ id, path }) => ({ id, path })));
    if (epoch !== this.epoch) return;
    this.catalog = catalog;
    this.mappings = mappings;
  }

  /** Fail closed immediately when sync, lock, or reset invalidates provider state. */
  invalidate(): void {
    this.epoch++;
    this.invalidateCache();
  }

  private invalidateCache(): void {
    this.catalog = null;
    this.mappings = [];
  }

  availability(origin: string): Availability {
    const entries = this.entriesForOrigin(origin);
    return {
      username: entries.some(({ fields }) => fields.includes('username')),
      password: entries.some(({ fields }) => fields.includes('password')),
      totp: entries.some(({ fields }) => fields.includes('otp')),
    };
  }

  candidates(origin: string): Candidate[] {
    return this.entriesForOrigin(origin).map(({ id, path }) => ({ entryId: id, label: path }));
  }

  async resolve(entryId: string, origin: string, fields: readonly Field[], passphrase: string | null = null): Promise<FillValues | null> {
    let canonical: string;
    try { canonical = canonicalHttpsOrigin(origin); } catch { return null; }
    const catalog = this.catalog;
    if (catalog === null || !fields.length || fields.some((field) => !['username', 'password', 'totp'].includes(field))) return null;
    const epoch = this.epoch;
    const catalogBinding = catalogKey(catalog);

    // Re-read trusted storage at selection time so removal/revocation takes
    // effect even if a popup was open while the mapping changed.
    let mappings: OriginMapping[];
    try { mappings = await this.store.list(); } catch { return null; }
    if (!this.isCurrent(epoch, catalogBinding)) return null;
    const descriptor = catalog.entries.find((entry) => entry.id === entryId);
    const binding = mappings.find((item) => item.origin === canonical && item.entryId === entryId);
    if (!descriptor || !binding || binding.entryPath !== descriptor.path) return null;

    let entry: Pick<Entry, 'id' | 'path' | 'fields'> | null;
    try { entry = await this.reader.readEntry(entryId, passphrase); } catch { return null; }
    if (!this.isCurrent(epoch, catalogBinding)) return null;
    if (entry === null || entry.id !== descriptor.id || entry.path !== descriptor.path) return null;

    const byName = new Map(entry.fields.map(({ name, value }) => [name, value]));
    const values: FillValues = {};
    for (const field of fields) {
      if (field === 'username' || field === 'password') {
        const value = byName.get(field);
        if (value !== undefined) values[field] = value;
      } else if (field === 'totp') {
        const seed = byName.get('otp');
        if (seed !== undefined) {
          try { values.totp = await otpCode(seed, new Date()); } catch { return null; }
          if (!this.isCurrent(epoch, catalogBinding) || !(await this.bindingStillExists(canonical, entryId, descriptor.path))) return null;
        }
      }
    }
    if (!this.isCurrent(epoch, catalogBinding) || !(await this.bindingStillExists(canonical, entryId, descriptor.path))) return null;
    return Object.keys(values).length > 0 ? values : null;
  }

  private isCurrent(epoch: number, expectedCatalog: string): boolean {
    const liveCatalog = this.reader.syncedCatalog();
    return epoch === this.epoch && this.catalog !== null && catalogKey(this.catalog) === expectedCatalog &&
      liveCatalog !== null && catalogKey(liveCatalog) === expectedCatalog;
  }

  private async bindingStillExists(origin: string, entryId: string, entryPath: string): Promise<boolean> {
    try {
      return (await this.store.list()).some((item) => item.origin === origin && item.entryId === entryId && item.entryPath === entryPath);
    } catch { return false; }
  }

  private entriesForOrigin(origin: string): Array<{ id: string; path: string; fields: string[] }> {
    let canonical: string;
    try { canonical = canonicalHttpsOrigin(origin); } catch { return []; }
    const catalog = this.catalog;
    if (catalog === null) return [];
    const allowed = new Set(this.mappings.filter((item) => item.origin === canonical).map((item) => `${item.entryId}\n${item.entryPath}`));
    return catalog.entries
      .filter((entry) => allowed.has(`${entry.id}\n${entry.path}`))
      .map(({ id, path, fields }) => ({ id, path, fields }));
  }
}

function catalogKey(catalog: Catalog): string {
  return JSON.stringify({ device: catalog.device_id, generation: catalog.generation, entries: catalog.entries });
}
