import type { Catalog, CatalogEntry, Entry } from '../core/format.js';
import { otpCode } from '../core/otp.js';
import type { Availability, Candidate, Field, FillValues } from '../shared/messages.js';
import { canonicalHttpsOrigin, type OriginMapping, type OriginMappingStore } from './origin-mappings.js';

export type ProviderReader = {
  syncedCatalog(): Catalog | null;
  readEntry(entryId: string, passphrase?: string | null): Promise<Pick<Entry, 'id' | 'path' | 'fields'> | null>;
};

type VerifiedEntry = Pick<Entry, 'id' | 'path' | 'fields'>;
type FieldResult = { ok: true; value?: string } | { ok: false };
type LookupContext = { canonical: string; entryId: string; epoch: number; catalogBinding: string };
type ResolveContext = LookupContext & { entryPath: string };
const LOGIN_FIELDS = new Set<string>(['username', 'password', 'totp']);

function parseOrigin(origin: string): string | null {
  try {
    return canonicalHttpsOrigin(origin);
  } catch {
    return null;
  }
}

function validRequestedFields(fields: readonly Field[]): boolean {
  if (fields.length === 0) return false;
  return fields.every((field) => LOGIN_FIELDS.has(field));
}

function matchesDescriptor(entry: VerifiedEntry | null, descriptor: CatalogEntry): boolean {
  if (entry === null) return false;
  if (entry.id !== descriptor.id) return false;
  return entry.path === descriptor.path;
}

/** Read-only provider: bindings are local, explicit, exact-origin grants. */
export class PassmeshCredentialProvider {
  private catalog: Catalog | null = null;
  private mappings: OriginMapping[] = [];
  private epoch = 0;

  constructor(
    private readonly reader: ProviderReader,
    private readonly store: OriginMappingStore,
  ) {}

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

  allEntries(): Candidate[] {
    return (this.catalog?.entries ?? []).map(({ id, path }) => ({ entryId: id, label: path }));
  }

  async resolve(
    entryId: string,
    origin: string,
    fields: readonly Field[],
    passphrase: string | null = null,
  ): Promise<FillValues | null> {
    const canonical = parseOrigin(origin);
    const catalog = this.catalog;
    if (canonical === null) return null;
    if (catalog === null) return null;
    if (!validRequestedFields(fields)) return null;
    const context: LookupContext = { canonical, entryId, epoch: this.epoch, catalogBinding: catalogKey(catalog) };
    const descriptor = await this.boundDescriptor(context, catalog);
    if (descriptor === null) return null;
    const entry = await this.verifiedEntry(context, descriptor, passphrase);
    if (entry === null) return null;
    const byName = new Map(entry.fields.map(({ name, value }) => [name, value]));
    return this.collectValues(byName, fields, { ...context, entryPath: descriptor.path });
  }

  private async boundDescriptor(context: LookupContext, catalog: Catalog): Promise<CatalogEntry | null> {
    // Re-read trusted storage at selection time so removal/revocation takes
    // effect even if a popup was open while the mapping changed.
    let mappings: OriginMapping[];
    try {
      mappings = await this.store.list();
    } catch {
      return null;
    }
    if (!this.isCurrent(context)) return null;
    const descriptor = catalog.entries.find((entry) => entry.id === context.entryId);
    if (!descriptor) return null;
    const binding = mappings.find((item) => item.origin === context.canonical && item.entryId === context.entryId);
    if (!binding) return null;
    if (binding.entryPath !== descriptor.path) return null;
    return descriptor;
  }

  private async verifiedEntry(
    context: LookupContext,
    descriptor: CatalogEntry,
    passphrase: string | null,
  ): Promise<VerifiedEntry | null> {
    let entry: VerifiedEntry | null;
    try {
      entry = await this.reader.readEntry(context.entryId, passphrase);
    } catch {
      return null;
    }
    if (!this.isCurrent(context)) return null;
    return matchesDescriptor(entry, descriptor) ? entry : null;
  }

  private async collectValues(
    byName: ReadonlyMap<string, string>,
    fields: readonly Field[],
    context: ResolveContext,
  ): Promise<FillValues | null> {
    const values: FillValues = {};
    for (const field of fields) {
      if (field === 'totp') {
        const result = await this.totpValue(byName, context);
        if (!result.ok) return null;
        if (result.value !== undefined) values.totp = result.value;
        continue;
      }
      const value = byName.get(field);
      if (value !== undefined) values[field] = value;
    }
    if (!(await this.stillBound(context))) return null;
    return Object.keys(values).length > 0 ? values : null;
  }

  private async totpValue(byName: ReadonlyMap<string, string>, context: ResolveContext): Promise<FieldResult> {
    const seed = byName.get('otp');
    if (seed === undefined) return { ok: true };
    let code: string;
    try {
      code = await otpCode(seed, new Date());
    } catch {
      return { ok: false };
    }
    if (!(await this.stillBound(context))) return { ok: false };
    return { ok: true, value: code };
  }

  private async stillBound(context: ResolveContext): Promise<boolean> {
    if (!this.isCurrent(context)) return false;
    return this.bindingStillExists(context);
  }

  private isCurrent(context: LookupContext): boolean {
    const liveCatalog = this.reader.syncedCatalog();
    return (
      context.epoch === this.epoch &&
      this.catalog !== null &&
      catalogKey(this.catalog) === context.catalogBinding &&
      liveCatalog !== null &&
      catalogKey(liveCatalog) === context.catalogBinding
    );
  }

  private async bindingStillExists(context: ResolveContext): Promise<boolean> {
    try {
      return (await this.store.list()).some(
        (item) =>
          item.origin === context.canonical && item.entryId === context.entryId && item.entryPath === context.entryPath,
      );
    } catch {
      return false;
    }
  }

  private entriesForOrigin(origin: string): Array<{ id: string; path: string; fields: string[] }> {
    const canonical = parseOrigin(origin);
    if (canonical === null) return [];
    const catalog = this.catalog;
    if (catalog === null) return [];
    const allowed = new Set(
      this.mappings.filter((item) => item.origin === canonical).map((item) => `${item.entryId}\n${item.entryPath}`),
    );
    return catalog.entries
      .filter((entry) => allowed.has(`${entry.id}\n${entry.path}`))
      .map(({ id, path, fields }) => ({ id, path, fields }));
  }
}

function catalogKey(catalog: Catalog): string {
  return JSON.stringify({ device: catalog.device_id, generation: catalog.generation, entries: catalog.entries });
}
