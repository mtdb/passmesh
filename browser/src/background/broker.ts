// The privileged broker in the MV3 service worker. It derives every origin and
// document identity from browser metadata, never from message payloads, and
// releases values only for a one-use request the user picked in the popup.

import {
  type Availability,
  type Candidate,
  type Field,
  type FillRequest,
  type FillResult,
  type FillValues,
  newId,
  type PendingView,
  parseAuthorize,
  parseAvailabilityRequest,
  parseFillRequest,
  parseLinkPending,
  parsePendingQuery,
} from '../shared/messages.js';

const REQUEST_TTL_MS = 60_000;

type Sender = chrome.runtime.MessageSender;
type DocumentContext = { tabId: number; windowId: number; frameId: number; documentId: string; origin: string };
type Pending = DocumentContext & {
  requestId: string;
  targetId: string;
  fields: Field[];
  createdAt: number;
  popupOpened: boolean;
  epoch: number;
};

// Spike diagnostics, readable only from extension contexts. They contain
// message types and counters, never values. Removed in M1.
export type SpikeStats = { messages: Record<string, number>; rejected: Record<string, number>; resolved: number };

export type BrokerOptions = {
  provider: CredentialProvider;
  fields: readonly Field[];
  linkPending?: (origin: string, entryId: string) => Promise<boolean>;
  // Extra message handlers for the test-only harness build.
  extra?: (message: unknown, sender: Sender) => Promise<unknown> | undefined;
};

/** Narrow provider boundary shared by the fake M0 provider and the reader core. */
export type CredentialProvider = {
  availability(origin: string): Availability;
  candidates(origin: string): Candidate[];
  allEntries(): Candidate[];
  resolve(
    entryId: string,
    origin: string,
    fields: readonly Field[],
    passphrase?: string | null,
  ): Promise<FillValues | null>;
};

class Broker {
  readonly stats: SpikeStats = { messages: {}, rejected: {}, resolved: 0 };
  private readonly extensionOrigin = new URL(chrome.runtime.getURL('/')).origin;
  // At most one outstanding request: a newer click replaces it, which also
  // invalidates any popup still showing the old one.
  private pending: Pending | null = null;
  private authorizationEpoch = 0;

  constructor(private readonly options: BrokerOptions) {}

  async handle(message: unknown, sender: Sender): Promise<unknown> {
    if (parseAvailabilityRequest(message) !== null) return this.availability(sender);
    const request = parseFillRequest(message, this.options.fields);
    if (request !== null) return this.requestFill(request, sender);
    const trustedResult = await this.handleTrustedRequest(message, sender);
    if (trustedResult.handled) return trustedResult.value;
    return this.options.extra?.(message, sender) ?? this.reject('unknown-message');
  }

  private async handleTrustedRequest(
    message: unknown,
    sender: Sender,
  ): Promise<{ handled: true; value: unknown } | { handled: false }> {
    if (parsePendingQuery(message) !== null) return this.trustedValue(sender, () => this.pendingView());
    const link = parseLinkPending(message);
    if (link !== null) return this.trustedValue(sender, () => this.linkPending(link.requestId, link.entryId));
    const authorize = parseAuthorize(message);
    if (authorize !== null)
      return this.trustedValue(sender, () =>
        this.authorize(authorize.requestId, authorize.entryId, authorize.passphrase ?? null),
      );
    return { handled: false };
  }

  private trustedValue(sender: Sender, operation: () => unknown): { handled: true; value: unknown } {
    return { handled: true, value: this.trusted(sender) ? operation() : this.reject('untrusted-ui') };
  }

  private reject(reason: string): null {
    this.stats.rejected[reason] = (this.stats.rejected[reason] ?? 0) + 1;
    return null;
  }

  // A content script's document, from browser metadata. HTTPS only, and a
  // frame must have the same origin as its top-level document.
  private documentContext(sender: Sender): DocumentContext | null {
    const context = senderDocument(sender);
    if (context === null) return this.reject('no-document');
    if (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active') return this.reject('inactive');
    if (!context.origin.startsWith('https://')) return this.reject('insecure-origin');
    if (topOrigin(sender.tab?.url) !== context.origin) return this.reject('cross-origin-frame');
    return context;
  }

  private trusted(sender: Sender): boolean {
    if (sender.id !== chrome.runtime.id || sender.origin !== this.extensionOrigin || sender.url === undefined)
      return false;
    try {
      const url = new URL(sender.url);
      return url.origin === this.extensionOrigin && url.pathname === '/popup.html';
    } catch {
      return false;
    }
  }

  private async availability(sender: Sender): Promise<Availability> {
    const context = this.documentContext(sender);
    if (context === null || !(await this.hasSitePermission(context.origin))) return emptyAvailability();
    return this.options.provider.availability(context.origin);
  }

  private async requestFill(request: FillRequest, sender: Sender): Promise<unknown> {
    const context = this.documentContext(sender);
    if (context === null) return this.reject('no-candidates');
    // A newer page request invalidates a popup grant and any resolve already
    // underway, before the permission check yields to another message.
    this.invalidatePending();
    const epoch = this.authorizationEpoch;
    if (
      !(await this.hasSitePermission(context.origin)) ||
      epoch !== this.authorizationEpoch ||
      this.options.provider.allEntries().length === 0
    ) {
      return this.reject('no-candidates');
    }
    const created: Pending = {
      ...context,
      requestId: newId(),
      targetId: request.targetId,
      fields: request.fields,
      createdAt: Date.now(),
      popupOpened: false,
      epoch,
    };
    this.pending = created;
    created.popupOpened = await chrome.action.openPopup({ windowId: context.windowId }).then(
      () => true,
      () => false,
    );
    return { accepted: true };
  }

  private async hasSitePermission(origin: string): Promise<boolean> {
    const exactSite = await chrome.permissions.contains({ origins: [sitePattern(origin)] }).catch(() => false);
    if (exactSite) return true;
    // Test builds statically grant only the synthetic localhost fixtures.
    return (
      new URL(origin).hostname.endsWith('.localhost') &&
      chrome.permissions.contains({ origins: ['https://*.localhost/*'] }).catch(() => false)
    );
  }

  private live(): Pending | null {
    if (this.pending !== null && Date.now() - this.pending.createdAt > REQUEST_TTL_MS) this.pending = null;
    return this.pending;
  }

  private pendingView(): PendingView | null {
    const current = this.live();
    if (current === null) return null;
    return {
      requestId: current.requestId,
      origin: current.origin,
      inFrame: current.frameId !== 0,
      fields: current.fields,
      candidates: this.options.provider.candidates(current.origin),
      entries: this.options.provider.allEntries(),
      popupOpened: current.popupOpened,
    };
  }

  private async linkPending(requestId: string, entryId: string): Promise<{ ok: boolean }> {
    const current = this.live();
    if (
      !current ||
      current.requestId !== requestId ||
      !this.options.provider.allEntries().some((entry) => entry.entryId === entryId) ||
      !(await this.grantIsValid(current.origin, current.epoch))
    )
      return { ok: false };
    return { ok: (await this.options.linkPending?.(current.origin, entryId)) === true };
  }

  private async authorize(requestId: string, entryId: string, passphrase: string | null): Promise<FillResult> {
    const current = this.live();
    // One use: consumed before anything else can fail.
    this.pending = null;
    if (current === null || current.requestId !== requestId) return { ok: false, reason: 'request-expired' };
    const epoch = current.epoch;
    // Permission may have been revoked while the popup was open. Recheck after
    // consuming the grant and before resolving any values.
    if (!(await this.grantIsValid(current.origin, epoch))) return { ok: false, reason: 'request-expired' };
    const values = await this.options.provider.resolve(entryId, current.origin, current.fields, passphrase);
    if (epoch !== this.authorizationEpoch) return { ok: false, reason: 'request-expired' };
    if (values === null) return { ok: false, reason: 'entry-not-allowed' };
    if (!isRequestedFillValues(values, current.fields, this.options.fields))
      return { ok: false, reason: 'entry-not-allowed' };
    this.stats.resolved++;
    return this.deliverFill(current, values, epoch);
  }

  private async grantIsValid(origin: string, epoch: number): Promise<boolean> {
    const permitted = await this.hasSitePermission(origin);
    if (!permitted) return false;
    return epoch === this.authorizationEpoch;
  }

  private async deliverFill(current: Pending, values: FillValues, epoch: number): Promise<FillResult> {
    try {
      // documentId addressing: Chrome delivers only to that exact document,
      // so a navigated or replaced frame receives nothing.
      const reply = await chrome.tabs.sendMessage(
        current.tabId,
        { type: 'passmesh:fill', targetId: current.targetId, values },
        { frameId: current.frameId, documentId: current.documentId },
      );
      if (epoch !== this.authorizationEpoch) return { ok: false, reason: 'request-expired' };
      return isFillResult(reply) ? reply : { ok: false, reason: 'target-unavailable' };
    } catch {
      return { ok: false, reason: 'target-unavailable' };
    }
  }

  invalidatePending(): void {
    this.authorizationEpoch++;
    this.pending = null;
  }

  count(message: unknown): void {
    const type = (message as { type?: unknown } | null)?.type;
    const key = typeof type === 'string' ? type.slice(0, 40) : 'malformed';
    this.stats.messages[key] = (this.stats.messages[key] ?? 0) + 1;
  }
}

let activeBroker: Broker | null = null;

/** Invalidate pending and in-flight fills when sync, lock, or reset changes state. */
export function invalidatePendingAuthorization(): void {
  activeBroker?.invalidatePending();
}

function sitePattern(origin: string): string {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

function emptyAvailability(): Availability {
  return { username: false, password: false, totp: false };
}

export function startBroker(options: BrokerOptions): SpikeStats {
  const broker = new Broker(options);
  activeBroker = broker;
  // Registered synchronously at startup, as MV3 requires.
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    broker.count(message);
    broker.handle(message, sender).then(sendResponse, () => sendResponse(null));
    return true;
  });
  return broker.stats;
}

function isRequestedFillValues(values: FillValues, requested: readonly Field[], allowed: readonly Field[]): boolean {
  if (values === null) return false;
  if (typeof values !== 'object' || Array.isArray(values)) return false;
  const entries = Object.entries(values);
  if (entries.length === 0) return false;
  const requestedSet = new Set(requested);
  const allowedSet = new Set(allowed);
  return entries.every(([field, value]) => isValidFillEntry(field, value, allowedSet, requestedSet));
}

function isValidFillEntry(
  field: string,
  value: unknown,
  allowed: ReadonlySet<Field>,
  requested: ReadonlySet<Field>,
): boolean {
  if (!allowed.has(field as Field)) return false;
  if (!requested.has(field as Field)) return false;
  if (typeof value !== 'string') return false;
  if (value.length === 0) return false;
  return new TextEncoder().encode(value).byteLength <= 1024 * 1024;
}

// The document identity Chrome attaches to a content script message.
function senderDocument(sender: Sender): DocumentContext | null {
  const { tab, frameId, documentId, origin } = sender;
  if (sender.id !== chrome.runtime.id || tab?.id === undefined) return null;
  if (frameId === undefined || documentId === undefined || origin === undefined) return null;
  return { tabId: tab.id, windowId: tab.windowId, frameId, documentId, origin };
}

function topOrigin(url: string | undefined): string | null {
  try {
    return new URL(url ?? '').origin;
  } catch {
    return null;
  }
}

function isFillResult(value: unknown): value is FillResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  return result.ok === true ? Array.isArray(result.filled) : typeof result.reason === 'string';
}
