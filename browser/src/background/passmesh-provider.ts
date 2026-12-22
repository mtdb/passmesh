import type { Catalog, Entry } from '../core/format.js';
import { otpCode } from '../core/otp.js';
import { type Availability, type Candidate, type Field, type FillValues, LOGIN_FIELDS } from '../shared/messages.js';
import { type ChangeView, changeOf, type EntryVersion, shownVersions } from '../shared/pending.js';
import { canonicalHttpsOrigin, type OriginMapping, type OriginMappingStore } from './origin-mappings.js';

export type ProviderReader = {
  syncedCatalog(): Catalog | null;
  readEntry(entryId: string, passphrase?: string | null): Promise<VerifiedEntry | null>;
  /** This device's pending changes. Its identity changes with every change to them. */
  currentPending(): readonly unknown[];
  pendingViews(entries: Catalog['entries']): ChangeView[];
  /** The device's own copy of a pending change; it is a separate source from readEntry. */
  readLocalChange(proposalId: string, passphrase?: string | null): Promise<VerifiedEntry | null>;
};

type VerifiedEntry = Pick<Entry, 'id' | 'path' | 'fields'>;
type FieldResult = { ok: true; value?: string } | { ok: false };
/** One version that may be filled. A pending new entry has its own links; other entries use the stored ones. */
type Offer = EntryVersion & { change: ChangeView | null; origins: readonly string[] | null };
/** Catalogs and pending changes are replaced, never modified, so identity tells whether they are current. */
type Served = { catalog: Catalog; pending: readonly unknown[]; offers: readonly Offer[] };
type LookupContext = { canonical: string; entryId: string; epoch: number; served: Served };
type ResolveContext = LookupContext & { offer: Offer };
const FILLABLE = new Set<string>(LOGIN_FIELDS);

function parseOrigin(origin: string): string | null {
  try {
    return canonicalHttpsOrigin(origin);
  } catch {
    return null;
  }
}

function validRequestedFields(fields: readonly Field[]): boolean {
  if (fields.length === 0) return false;
  return fields.every((field) => FILLABLE.has(field));
}

function matchesOffer(entry: VerifiedEntry | null, offer: Offer): boolean {
  if (entry === null) return false;
  if (entry.id !== offer.id) return false;
  return entry.path === offer.path;
}

/** The shown versions with content to fill. A change that was not applied or will conflict is not one of them. */
function fillOffers(catalog: Catalog, changes: readonly ChangeView[]): Offer[] {
  return shownVersions(catalog.entries, changes)
    .map((version) => {
      const change = changeOf(version, changes);
      return { ...version, change, origins: change?.op === 'create' ? change.origins : null };
    })
    .filter((offer) => offer.local === null || offer.change?.hasLocal === true);
}

/**
 * Read-only provider: bindings are local, explicit, exact-origin grants. It offers one version of each
 * entry, so that an authorized entry ID names one source, and any change to the pending changes makes
 * a lookup stale.
 */
export class PassmeshCredentialProvider {
  private served: Served | null = null;
  private mappings: OriginMapping[] = [];
  private epoch = 0;

  constructor(
    private readonly reader: ProviderReader,
    private readonly store: OriginMappingStore,
  ) {}

  /** Refresh after worker startup, every sync and every change to the pending changes. */
  async refresh(catalog = this.reader.syncedCatalog()): Promise<void> {
    const epoch = ++this.epoch;
    this.invalidateCache();
    if (catalog === null) return;
    const mappings = await this.store.removeStale(catalog.entries.map(({ id, path }) => ({ id, path })));
    if (epoch !== this.epoch) return;
    const pending = this.reader.currentPending();
    this.served = { catalog, pending, offers: fillOffers(catalog, this.reader.pendingViews(catalog.entries)) };
    this.mappings = mappings;
  }

  /** True when the provider already serves exactly this verified catalog and the current changes. */
  serves(catalog: Catalog): boolean {
    return this.served?.catalog === catalog && this.served.pending === this.reader.currentPending();
  }

  /** Fail closed immediately when sync, lock, or reset invalidates provider state. */
  invalidate(): void {
    this.epoch++;
    this.invalidateCache();
  }

  private invalidateCache(): void {
    this.served = null;
    this.mappings = [];
  }

  availability(origin: string): Availability {
    const entries = this.offersForOrigin(origin);
    return {
      username: entries.some(({ fields }) => fields.includes('username')),
      password: entries.some(({ fields }) => fields.includes('password')),
      totp: entries.some(({ fields }) => fields.includes('otp')),
    };
  }

  candidates(origin: string): Candidate[] {
    return this.offersForOrigin(origin).map(candidate);
  }

  allEntries(): Candidate[] {
    return (this.served?.offers ?? []).map(candidate);
  }

  async resolve(
    entryId: string,
    origin: string,
    fields: readonly Field[],
    passphrase: string | null = null,
  ): Promise<FillValues | null> {
    const canonical = parseOrigin(origin);
    const served = this.served;
    if (canonical === null) return null;
    if (served === null) return null;
    if (!validRequestedFields(fields)) return null;
    const context: LookupContext = { canonical, entryId, epoch: this.epoch, served };
    const offer = served.offers.find((item) => item.id === entryId);
    if (offer === undefined || !(await this.stillBound({ ...context, offer }))) return null;
    const entry = await this.verifiedEntry(context, offer, passphrase);
    if (entry === null) return null;
    const byName = new Map(entry.fields.map(({ name, value }) => [name, value]));
    return this.collectValues(byName, fields, { ...context, offer });
  }

  private async verifiedEntry(
    context: LookupContext,
    offer: Offer,
    passphrase: string | null,
  ): Promise<VerifiedEntry | null> {
    let entry: VerifiedEntry | null;
    try {
      // One source only: if it cannot be read, the other version is never filled in its place.
      entry = await (offer.local === null
        ? this.reader.readEntry(context.entryId, passphrase)
        : this.reader.readLocalChange(offer.local, passphrase));
    } catch {
      return null;
    }
    if (!this.isCurrent(context)) return null;
    return matchesOffer(entry, offer) ? entry : null;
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

  /**
   * Re-reads trusted storage, so that removing a link takes effect even if a popup was open while it
   * changed. The links of a pending new entry are part of the pending changes, which isCurrent covers.
   */
  private async stillBound(context: ResolveContext): Promise<boolean> {
    const { offer, canonical } = context;
    if (!this.isCurrent(context)) return false;
    if (offer.origins !== null) return offer.origins.includes(canonical);
    try {
      const links = await this.store.list();
      return this.isCurrent(context) && links.some((link) => link.origin === canonical && isLinkTo(link, offer));
    } catch {
      return false;
    }
  }

  private isCurrent(context: LookupContext): boolean {
    return (
      context.epoch === this.epoch &&
      this.served === context.served &&
      this.reader.syncedCatalog() === context.served.catalog &&
      this.reader.currentPending() === context.served.pending
    );
  }

  private offersForOrigin(origin: string): Offer[] {
    const canonical = parseOrigin(origin);
    if (canonical === null) return [];
    const links = this.mappings.filter((link) => link.origin === canonical);
    return (this.served?.offers ?? []).filter(
      (offer) => offer.origins?.includes(canonical) ?? links.some((link) => isLinkTo(link, offer)),
    );
  }
}

function isLinkTo(link: OriginMapping, offer: Offer): boolean {
  return link.entryId === offer.id && link.entryPath === offer.path;
}

function candidate({ id, path, change }: Offer): Candidate {
  const label = { entryId: id, label: path };
  return change === null ? label : { ...label, pending: { op: change.op, state: change.state } };
}
