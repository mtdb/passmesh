// Commands from the extension's own popup and options page. Each message type
// has a fixed key set; anything else is ignored. Fill authorization stays in
// the broker and is limited to the popup.

import type { Catalog } from '../core/format.js';
import { hasStringFields, isRecord, isUuid } from '../shared/guards.js';
import { isIconDataUrl, isPassphrase } from '../shared/messages.js';
import type { ChangeView, PendingOperation } from '../shared/pending.js';
import { invalidatePendingAuthorization } from './broker.js';
import { type EnrollmentInput, pinMaster, publicEnrollment, startEnrollment } from './enrollment.js';
import { readPendingEnrollment, replaceRepositoryToken } from './enrollment-store.js';
import { removeStaleEntryIcons, storeEntryIcon } from './entry-icons.js';
import { isCurrent, isResetting, requestEpoch, runIfCurrent, runReset, runSerialized } from './lifecycle.js';
import type { OriginMappingStore } from './origin-mappings.js';
import type { PassmeshCredentialProvider } from './passmesh-provider.js';
import { parseChangeRequest } from './proposal-routes.js';
import { changePendingOrigin, currentPending, isPendingLoaded, loadPending, pendingViews } from './proposal-state.js';
import { resetLocalEnrollment } from './reset.js';
import { hasRouteKeys } from './route-keys.js';
import { downloadSiteIcon } from './site-icon.js';
import { discardChange, resendChange, submitChange } from './submission.js';
import {
  currentReadEpoch,
  lockVault,
  quiesceVault,
  readEntry,
  readFieldValue,
  readLocalChange,
  restoreVault,
  resumeVault,
  secretSessionState,
  setSessionTimeout,
  syncedCatalog,
  syncVault,
  unlockVault,
} from './sync.js';

type Message = Record<string, unknown>;
type Route = {
  keys: readonly string[];
  optionalKeys?: readonly string[];
  handle: (message: Message, epoch: number) => Promise<unknown>;
};

const TRUSTED_PAGES = new Set(['/popup.html', '/options.html']);
const ENROLLMENT_KEYS = [
  'repository',
  'token',
  'deviceName',
  'group',
  'access',
  'passphrase',
  'confirmPassphrase',
] as const;
const extensionOrigin = new URL(chrome.runtime.getURL('/')).origin;

/** The toolbar popup and the options page, identified by browser metadata. */
function isTrustedPageSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || sender.url === undefined) return false;
  try {
    const url = new URL(sender.url);
    return url.origin === extensionOrigin && TRUSTED_PAGES.has(url.pathname);
  } catch {
    return false;
  }
}

function knownEntry(entryId: unknown): entryId is string {
  return isUuid(entryId) && syncedCatalog()?.entries.some((entry) => entry.id === entryId) === true;
}

async function enrollmentState(): Promise<unknown> {
  const state = await readPendingEnrollment();
  return state === null ? null : publicEnrollment(state);
}

async function enroll(message: Message, epoch: number): Promise<unknown> {
  return hasStringFields(message, ENROLLMENT_KEYS) && (message.access === 'read' || message.access === 'write')
    ? startEnrollment(message as EnrollmentInput, epoch)
    : undefined;
}

async function pin(message: Message, epoch: number): Promise<unknown> {
  return typeof message.fingerprint === 'string' ? pinMaster(message.fingerprint, epoch) : undefined;
}

/** This browser's pending changes, or null if they cannot be read; the catalog stays usable then. */
async function listChanges(catalog: Catalog | null, epoch: number): Promise<ChangeView[] | null> {
  try {
    // Not queued when loaded, so that the popup can list them while a push is underway.
    if (!isPendingLoaded()) await runIfCurrent(epoch, loadPending);
    return pendingViews(catalog?.entries ?? null);
  } catch {
    return null;
  }
}

async function unlock(message: Message): Promise<unknown> {
  if (!isPassphrase(message.passphrase)) return { ok: false };
  invalidatePendingAuthorization();
  return unlockVault(message.passphrase);
}

/** The passphrase of a read, null while a timed unlock holds, or undefined if it is not valid. */
function readPassphrase(message: Message): string | null | undefined {
  const { passphrase } = message;
  return passphrase === null || isPassphrase(passphrase) ? passphrase : undefined;
}

/** Each route reads one source: an approved entry by entry ID, or a local change by proposal ID. */
async function readField(
  source: { entryId: string } | { proposalId: string } | null,
  message: Message,
): Promise<unknown> {
  const { fieldName } = message;
  const passphrase = readPassphrase(message);
  if (source === null || typeof fieldName !== 'string' || passphrase === undefined) return null;
  const epoch = currentReadEpoch();
  const value = await readFieldValue(source, fieldName, passphrase);
  return value === null || epoch !== currentReadEpoch() ? null : { name: fieldName, value };
}

/** The approved entry for the editor, with the hash of this version as the base of a change to it. */
async function readEntryForEditor(message: Message): Promise<unknown> {
  const { entryId } = message;
  const passphrase = readPassphrase(message);
  const listed = syncedCatalog()?.entries.find((entry) => entry.id === entryId);
  if (listed === undefined || passphrase === undefined) return { ok: false };
  const entry = await readEntry(listed.id, passphrase);
  return entry === null ? { ok: false } : { ok: true, fields: entry.fields, baseSha256: listed.sha256 };
}

async function readLocalForEditor(message: Message): Promise<unknown> {
  const { proposalId } = message;
  const passphrase = readPassphrase(message);
  if (!isUuid(proposalId) || passphrase === undefined) return { ok: false };
  const entry = await readLocalChange(proposalId, passphrase);
  return entry === null ? { ok: false } : { ok: true, fields: entry.fields };
}

async function setIcon(message: Message, epoch: number): Promise<unknown> {
  const { entryId, image } = message;
  if (!knownEntry(entryId) || (image !== null && !isIconDataUrl(image))) return { ok: false };
  try {
    await runIfCurrent(epoch, async () => {
      if (!knownEntry(entryId)) throw new Error('entry unavailable');
      await storeEntryIcon(entryId, image);
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/** The route for a well-formed command from a trusted page, if any. */
function routeFor(
  routes: Readonly<Record<string, Route>>,
  message: unknown,
  sender: chrome.runtime.MessageSender,
): { message: Message; route: Route } | null {
  if (!isTrustedPageSender(sender) || !isRecord(message) || typeof message.type !== 'string') return null;
  const route = Object.hasOwn(routes, message.type) ? routes[message.type] : undefined;
  if (route === undefined) return null;
  return hasRouteKeys(message, route.keys, route.optionalKeys) ? { message, route } : null;
}

/** Reader actions behind the trusted page commands; see trustedPageHandler. */
export class TrustedPages {
  constructor(
    private readonly provider: PassmeshCredentialProvider,
    private readonly mappings: OriginMappingStore,
  ) {}

  /** Restores the reader after a worker restart and makes the fill provider serve its catalog. */
  async restore(epoch: number): Promise<Catalog | null> {
    const catalog = await restoreVault().catch(() => null);
    if (catalog !== null && !this.provider.serves(catalog)) await this.refreshProvider(epoch);
    return isCurrent(epoch) ? catalog : null;
  }

  /** Startup and install sync. Its result is not shown; the next sync or popup reports state. */
  async syncInBackground(): Promise<void> {
    await this.sync(requestEpoch()).catch(() => undefined);
  }

  /** Links the pending fill's origin from the popup; false if the catalog changed meanwhile. */
  async linkPending(origin: string, entryId: string): Promise<boolean> {
    const catalog = syncedCatalog();
    const pending = currentPending();
    if (!catalog) return false;
    return runIfCurrent(requestEpoch(), async () => {
      if (syncedCatalog() !== catalog || currentPending() !== pending) return false;
      if (!(await this.changeLink('set', origin, entryId, catalog))) return false;
      await this.provider.refresh(catalog);
      return true;
    }).catch(() => false);
  }

  /** Links an entry of the catalog, or a pending new entry, whose links are kept in its own record. */
  private async changeLink(
    change: 'set' | 'remove',
    origin: string,
    entryId: string,
    catalog: Catalog,
  ): Promise<boolean> {
    const entry = catalog.entries.find((item) => item.id === entryId);
    if (entry === undefined) return changePendingOrigin(entryId, origin, change);
    if (change === 'set') await this.mappings.set(origin, entry.id, entry.path);
    else await this.mappings.remove(origin, entry.id);
    return true;
  }

  /** Pending fills and in-flight resolves stop at once when state changes. */
  private invalidateFills(): void {
    invalidatePendingAuthorization();
    this.provider.invalidate();
  }

  /**
   * Refreshing writes mapping and icon storage, so it is serialized and skipped
   * for requests that a reset made stale; a reset cleanup is never undone.
   */
  private async refreshProvider(epoch: number): Promise<void> {
    await runSerialized(async () => {
      if (!isCurrent(epoch)) return;
      const catalog = syncedCatalog();
      await this.provider.refresh(catalog);
      if (catalog !== null) await removeStaleEntryIcons(new Set(catalog.entries.map((entry) => entry.id)));
    });
  }

  async reset(): Promise<unknown> {
    const result = await runReset(() =>
      resetLocalEnrollment(true, {
        quiesce: async () => {
          this.invalidateFills();
          await quiesceVault();
        },
      }),
    );
    if (result === null) return { ok: false, reason: 'reset-in-progress' };
    if (result.ok) resumeVault();
    return result;
  }

  async replaceToken(message: Message, epoch: number): Promise<unknown> {
    const token = message.token;
    if (typeof token !== 'string') return { ok: false };
    const replaced = await runIfCurrent(epoch, () => replaceRepositoryToken(token)).catch(() => false);
    if (!replaced) return { ok: false };
    this.invalidateFills();
    return { ok: true };
  }

  async sync(epoch: number): Promise<unknown> {
    this.invalidateFills();
    const result = await syncVault();
    if (!isCurrent(epoch)) return { ok: false, status: 'error' };
    await this.refreshProvider(epoch);
    return result;
  }

  /**
   * Runs one operation on the pending changes. A fill requested before it ends as soon as a change is
   * saved, because the provider compares the pending changes, and the request itself ends here.
   */
  private async changePending<Result>(epoch: number, operation: () => Promise<Result>): Promise<Result> {
    try {
      return await operation();
    } finally {
      this.invalidateFills();
      await this.refreshProvider(epoch);
    }
  }

  async propose(op: PendingOperation, message: Message, epoch: number): Promise<unknown> {
    const request = parseChangeRequest(op, message);
    if (request === null) return { ok: false, reason: 'invalid' };
    return this.changePending(epoch, () => submitChange(request, epoch));
  }

  async resend(message: Message, epoch: number): Promise<unknown> {
    const { proposalId } = message;
    return isUuid(proposalId) ? this.changePending(epoch, () => resendChange(proposalId, epoch)) : { ok: false };
  }

  async discard(message: Message, epoch: number): Promise<unknown> {
    const { proposalId } = message;
    return isUuid(proposalId) ? this.changePending(epoch, () => discardChange(proposalId, epoch)) : { ok: false };
  }

  async catalog(epoch: number): Promise<unknown> {
    const catalog = syncedCatalog() ?? (await this.restore(epoch));
    if (catalog === null) return { ok: false };
    return {
      ok: true,
      access: catalog.access,
      entries: catalog.entries.map(({ id, path, sha256, fields }) => ({ id, path, sha256, fields })),
      changes: await listChanges(catalog, epoch),
    };
  }

  async lock(epoch: number): Promise<unknown> {
    this.invalidateFills();
    const result = await lockVault();
    await this.refreshProvider(epoch);
    return result;
  }

  async originMappings(): Promise<unknown> {
    if (syncedCatalog() === null) return { ok: false };
    const pending = currentPending().flatMap(({ entryId, path, origins }) =>
      origins.map((origin) => ({ origin, entryId, entryPath: path })),
    );
    return { ok: true, mappings: [...(await this.mappings.list()), ...pending] };
  }

  async changeMapping(change: 'set' | 'remove', message: Message, epoch: number): Promise<unknown> {
    const { origin, entryId } = message;
    const catalog = syncedCatalog();
    if (typeof origin !== 'string' || !isUuid(entryId) || !catalog) return { ok: false };
    this.invalidateFills();
    try {
      const changed = await runIfCurrent(epoch, () => this.changeLink(change, origin, entryId, catalog));
      return { ok: changed && isCurrent(epoch) && syncedCatalog() === catalog };
    } catch {
      return { ok: false };
    } finally {
      await this.refreshProvider(epoch);
    }
  }

  /** Downloads /favicon.ico only for an origin the user linked to this entry. */
  async fetchSiteIcon(message: Message, epoch: number): Promise<unknown> {
    const { origin, entryId } = message;
    if (typeof origin !== 'string' || !knownEntry(entryId)) return { ok: false };
    try {
      const linked = (await this.mappings.list()).some((row) => row.origin === origin && row.entryId === entryId);
      if (!linked || !isCurrent(epoch)) return { ok: false };
      const icon = await downloadSiteIcon(origin);
      return isCurrent(epoch) ? icon : { ok: false };
    } catch {
      return { ok: false };
    }
  }
}

/** Answers commands from the popup and options page; undefined for anything else. */
export function trustedPageHandler(
  pages: TrustedPages,
): (message: unknown, sender: chrome.runtime.MessageSender) => Promise<unknown> {
  const routes = createRoutes(pages);
  return async (message, sender) => {
    const command = routeFor(routes, message, sender);
    if (command === null) return undefined;
    const epoch = requestEpoch();
    if (command.message.type !== 'passmesh:reset' && isResetting()) return { ok: false, reason: 'reset-in-progress' };
    return command.route.handle(command.message, epoch);
  };
}

function createRoutes(pages: TrustedPages): Readonly<Record<string, Route>> {
  return {
    'passmesh:reset': { keys: [], handle: () => pages.reset() },
    'passmesh:enrollment-state': { keys: [], handle: () => enrollmentState() },
    'passmesh:enroll': { keys: ENROLLMENT_KEYS, handle: (message, epoch) => enroll(message, epoch) },
    'passmesh:pin-master': { keys: ['fingerprint'], handle: (message, epoch) => pin(message, epoch) },
    'passmesh:replace-token': { keys: ['token'], handle: (message, epoch) => pages.replaceToken(message, epoch) },
    'passmesh:sync': { keys: [], handle: (_message, epoch) => pages.sync(epoch) },
    'passmesh:catalog': { keys: [], handle: (_message, epoch) => pages.catalog(epoch) },
    'passmesh:session-state': { keys: [], handle: () => secretSessionState() },
    'passmesh:set-timeout': { keys: ['timeoutMs'], handle: (message) => setSessionTimeout(message.timeoutMs) },
    'passmesh:unlock': { keys: ['passphrase'], handle: (message) => unlock(message) },
    'passmesh:lock': { keys: [], handle: (_message, epoch) => pages.lock(epoch) },
    'passmesh:read-field': {
      keys: ['entryId', 'fieldName', 'passphrase'],
      handle: (message) =>
        readField(typeof message.entryId === 'string' ? { entryId: message.entryId } : null, message),
    },
    'passmesh:read-local-field': {
      keys: ['proposalId', 'fieldName', 'passphrase'],
      handle: (message) => readField(isUuid(message.proposalId) ? { proposalId: message.proposalId } : null, message),
    },
    'passmesh:read-entry-for-edit': {
      keys: ['entryId', 'passphrase'],
      handle: (message) => readEntryForEditor(message),
    },
    'passmesh:read-local-for-edit': {
      keys: ['proposalId', 'passphrase'],
      handle: (message) => readLocalForEditor(message),
    },
    'passmesh:origin-mappings': { keys: [], handle: () => pages.originMappings() },
    'passmesh:set-origin-mapping': {
      keys: ['origin', 'entryId'],
      handle: (message, epoch) => pages.changeMapping('set', message, epoch),
    },
    'passmesh:remove-origin-mapping': {
      keys: ['origin', 'entryId'],
      handle: (message, epoch) => pages.changeMapping('remove', message, epoch),
    },
    'passmesh:set-entry-icon': { keys: ['entryId', 'image'], handle: (message, epoch) => setIcon(message, epoch) },
    'passmesh:fetch-site-icon': {
      keys: ['origin', 'entryId'],
      handle: (message, epoch) => pages.fetchSiteIcon(message, epoch),
    },
    ...createChangeRoutes(pages),
  };
}

/** The routes that list, send, resend and discard this browser's own changes. */
function createChangeRoutes(pages: TrustedPages): Readonly<Record<string, Route>> {
  return {
    'passmesh:proposal-state': {
      keys: [],
      handle: async (_message, epoch) => {
        const changes = await listChanges(syncedCatalog(), epoch);
        return { ok: changes !== null, changes };
      },
    },
    'passmesh:propose-create': {
      keys: ['path', 'fields'],
      optionalKeys: ['passphrase', 'replaces', 'origin'],
      handle: (message, epoch) => pages.propose('create', message, epoch),
    },
    'passmesh:propose-update': {
      keys: ['entryId', 'baseSha256', 'fields'],
      optionalKeys: ['passphrase', 'replaces'],
      handle: (message, epoch) => pages.propose('update', message, epoch),
    },
    'passmesh:propose-delete': {
      keys: ['entryId', 'baseSha256'],
      optionalKeys: ['passphrase'],
      handle: (message, epoch) => pages.propose('delete', message, epoch),
    },
    'passmesh:resend-change': { keys: ['proposalId'], handle: (message, epoch) => pages.resend(message, epoch) },
    'passmesh:discard-change': { keys: ['proposalId'], handle: (message, epoch) => pages.discard(message, epoch) },
  };
}
