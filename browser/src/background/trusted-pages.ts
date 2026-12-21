// Commands from the extension's own popup and options page. Each message type
// has a fixed key set; anything else is ignored. Fill authorization stays in
// the broker and is limited to the popup.

import { type Catalog, type Proposal, parseProposal } from '../core/format.js';
import { hasStringFields, isRecord, isUuid } from '../shared/guards.js';
import { isIconDataUrl, isPassphrase } from '../shared/messages.js';
import { invalidatePendingAuthorization } from './broker.js';
import { type EnrollmentInput, pinMaster, publicEnrollment, startEnrollment } from './enrollment.js';
import { readPendingEnrollment, replaceRepositoryToken } from './enrollment-store.js';
import { removeStaleEntryIcons, storeEntryIcon } from './entry-icons.js';
import { isCurrent, isResetting, requestEpoch, runIfCurrent, runReset, runSerialized } from './lifecycle.js';
import type { OriginMappingStore } from './origin-mappings.js';
import type { PassmeshCredentialProvider } from './passmesh-provider.js';
import type { PendingProposal } from './proposal-state.js';
import {
  addPendingProposal,
  canAddProposal,
  linkPendingCreate as linkPendingProposalOrigin,
  pendingProposals,
  proposalResolution,
  reserveProposalSequence,
  resolvePendingProposals,
  setProposalNotice,
  takeProposalNotice,
} from './proposal-state.js';
import { resetLocalEnrollment } from './reset.js';
import { hasRouteKeys } from './route-keys.js';
import { downloadSiteIcon } from './site-icon.js';
import {
  currentReadEpoch,
  lockVault,
  pushProposal,
  quiesceVault,
  readEntry,
  readFieldValue,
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

async function propose(message: Message, op: Proposal['op']): Promise<unknown> {
  const writer = await writerContext(message);
  if (writer === null) return { ok: false };
  const { catalog, enrollment } = writer;
  const entry = proposalEntryFor(catalog, message, op);
  if (entry === null) return { ok: false };
  if (!(await canAddProposal(catalog.proposals_through))) return { ok: false, reason: 'too-many-pending' };
  const seq = await reserveProposalSequence();
  const proposal = makeProposal(enrollment.deviceId, entry, op, seq, message);
  if (proposal === null) return { ok: false };
  return sendProposal(proposal, op, entry.id, message.passphrase);
}

/** The verified catalog and enrollment of a writer, or null if this device may not propose now. */
async function writerContext(
  message: Message,
): Promise<{ catalog: Catalog; enrollment: NonNullable<Awaited<ReturnType<typeof readPendingEnrollment>>> } | null> {
  const catalog = syncedCatalog();
  const enrollment = await readPendingEnrollment();
  if (catalog?.access !== 'write' || !enrollment) return null;
  const passphrase = message.passphrase;
  if (passphrase !== undefined && passphrase !== null && !isPassphrase(passphrase)) return null;
  return { catalog, enrollment };
}

type ProposalEntry = { id: string; path: string; baseSha?: string };

function proposalEntryFor(catalog: Catalog, message: Message, op: Proposal['op']): ProposalEntry | null {
  if (op === 'create') return { id: crypto.randomUUID(), path: typeof message.path === 'string' ? message.path : '' };
  if (!isUuid(message.entryId)) return null;
  const current = catalog.entries.find((entry) => entry.id === message.entryId);
  return current ? { id: current.id, path: current.path, baseSha: current.sha256 } : null;
}

function makeProposal(
  deviceId: string,
  entry: ProposalEntry,
  op: Proposal['op'],
  seq: number,
  message: Message,
): Proposal | null {
  const raw = {
    schema: 1,
    kind: 'proposal',
    id: crypto.randomUUID(),
    device_id: deviceId,
    seq,
    op,
    entry: { id: entry.id, path: entry.path, ...(op === 'delete' ? {} : { fields: message.fields }) },
    ...(entry.baseSha === undefined ? {} : { base_sha256: entry.baseSha }),
  };
  try {
    return parseProposal(new TextEncoder().encode(JSON.stringify(raw)));
  } catch {
    return null;
  }
}

async function sendProposal(
  proposal: Proposal,
  op: Proposal['op'],
  entryId: string,
  passphrase: unknown,
): Promise<unknown> {
  const pushed = await pushProposal(proposal, typeof passphrase === 'string' ? passphrase : null).catch(() => false);
  if (!pushed) return { ok: false, reason: 'proposal-push-failed' };
  const pending = { proposalId: proposal.id, op, entryId, path: proposal.entry.path, seq: proposal.seq };
  await addPendingProposal(pending);
  return { ok: true, ...pending };
}

async function unlock(message: Message): Promise<unknown> {
  if (!isPassphrase(message.passphrase)) return { ok: false };
  invalidatePendingAuthorization();
  return unlockVault(message.passphrase);
}

async function readField(message: Message): Promise<unknown> {
  const { entryId, fieldName, passphrase } = message;
  if (typeof entryId !== 'string' || typeof fieldName !== 'string') return null;
  if (passphrase !== null && !isPassphrase(passphrase)) return null;
  const epoch = currentReadEpoch();
  const value = await readFieldValue(entryId, fieldName, passphrase);
  return value === null || epoch !== currentReadEpoch() ? null : { name: fieldName, value };
}

async function readEntryForEditor(message: Message): Promise<unknown> {
  if (!isUuid(message.entryId)) return { ok: false };
  const passphrase = message.passphrase === null ? null : isPassphrase(message.passphrase) ? message.passphrase : null;
  const entry = await readEntry(message.entryId, passphrase);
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
    const entry = catalog?.entries.find((item) => item.id === entryId);
    if (!catalog || !entry) return false;
    return runIfCurrent(requestEpoch(), async () => {
      if (syncedCatalog() !== catalog) return false;
      await this.mappings.set(origin, entryId, entry.path);
      await this.provider.refresh(catalog);
      return true;
    }).catch(() => false);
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
    const catalog = syncedCatalog();
    if (catalog) await this.resolveProposals(catalog, epoch);
    return result;
  }

  private async resolveProposals(catalog: Catalog, epoch: number): Promise<void> {
    const resolved = await resolvePendingProposals(catalog.proposals_through);
    const linked = resolved.filter((item) => item.op === 'create' && this.appliedCreateMatches(item, catalog));
    const notice = proposalNotice(resolved, catalog);
    for (const item of linked) {
      if (item.linkedOrigin) await this.mappings.set(item.linkedOrigin, item.entryId, item.path);
    }
    if (notice !== null) await setProposalNotice(notice);
    if (linked.length > 0) await this.refreshProvider(epoch);
  }

  private appliedCreateMatches(item: PendingProposal, catalog: Catalog): boolean {
    const applied = proposalResolution(item.seq, catalog.proposals_through, catalog.proposal_outcomes) === 'applied';
    return applied && catalog.entries.some((entry) => entry.id === item.entryId && entry.path === item.path);
  }

  async catalog(epoch: number): Promise<unknown> {
    const catalog = syncedCatalog() ?? (await this.restore(epoch));
    if (catalog === null) return { ok: false };
    return {
      ok: true,
      access: catalog.access,
      proposalsThrough: catalog.proposals_through,
      entries: catalog.entries.map(({ id, path, fields }) => ({ id, path, fields })),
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
    return { ok: true, mappings: await this.mappings.list() };
  }

  /** Saves a site's local link on the encrypted pending-create record until the master publishes it. */
  async linkPendingCreate(message: Message): Promise<unknown> {
    if (!isUuid(message.entryId) || typeof message.origin !== 'string') return { ok: false };
    try {
      return { ok: await linkPendingProposalOrigin(message.entryId, message.origin) };
    } catch {
      return { ok: false };
    }
  }

  async changeMapping(change: 'set' | 'remove', message: Message, epoch: number): Promise<unknown> {
    const { origin, entryId } = message;
    const catalog = syncedCatalog();
    const entry = catalog?.entries.find((item) => item.id === entryId);
    if (typeof origin !== 'string' || !catalog || !entry) return { ok: false };
    this.invalidateFills();
    try {
      await runIfCurrent(epoch, () =>
        change === 'set' ? this.mappings.set(origin, entry.id, entry.path) : this.mappings.remove(origin, entry.id),
      );
      return isCurrent(epoch) && syncedCatalog() === catalog ? { ok: true } : { ok: false };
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
    'passmesh:proposal-state': {
      keys: [],
      handle: async () => {
        const pending = await pendingProposals();
        const notice = await takeProposalNotice();
        return {
          ok: true,
          pending,
          notApplied: notice === 'not-applied',
          outcomeUnknown: notice === 'unknown',
        };
      },
    },
    'passmesh:session-state': { keys: [], handle: () => secretSessionState() },
    'passmesh:set-timeout': { keys: ['timeoutMs'], handle: (message) => setSessionTimeout(message.timeoutMs) },
    'passmesh:unlock': { keys: ['passphrase'], handle: (message) => unlock(message) },
    'passmesh:lock': { keys: [], handle: (_message, epoch) => pages.lock(epoch) },
    'passmesh:read-field': {
      keys: ['entryId', 'fieldName', 'passphrase'],
      handle: (message) => readField(message),
    },
    'passmesh:read-entry-for-edit': {
      keys: ['entryId', 'passphrase'],
      handle: (message) => readEntryForEditor(message),
    },
    'passmesh:origin-mappings': { keys: [], handle: () => pages.originMappings() },
    'passmesh:link-pending-create': {
      keys: ['origin', 'entryId'],
      handle: (message) => pages.linkPendingCreate(message),
    },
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
    'passmesh:propose-create': {
      keys: ['path', 'fields'],
      optionalKeys: ['passphrase'],
      handle: (message) => propose(message, 'create'),
    },
    'passmesh:propose-update': {
      keys: ['entryId', 'fields'],
      optionalKeys: ['passphrase'],
      handle: (message) => propose(message, 'update'),
    },
    'passmesh:propose-delete': {
      keys: ['entryId'],
      optionalKeys: ['passphrase'],
      handle: (message) => propose(message, 'delete'),
    },
  };
}

function proposalNotice(resolved: PendingProposal[], catalog: Catalog): 'not-applied' | 'unknown' | null {
  let notice: 'not-applied' | 'unknown' | null = null;
  for (const item of resolved) {
    const result = proposalResolution(item.seq, catalog.proposals_through, catalog.proposal_outcomes);
    if (result === 'unknown') return 'unknown';
    if (result === 'not-applied') notice = 'not-applied';
  }
  return notice;
}
