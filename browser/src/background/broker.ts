// The privileged broker in the MV3 service worker. It derives every origin and
// document identity from browser metadata, never from message payloads, and
// releases values only for a one-use request the user picked in the popup.

import {
  newId,
  parseAuthorize,
  parseAvailabilityRequest,
  parseFillRequest,
  parsePendingQuery,
  type Availability,
  type Field,
  type FillRequest,
  type FillResult,
  type PendingView,
} from '../shared/messages.js';
import type { FakeProvider } from './fake-provider.js';

const REQUEST_TTL_MS = 60_000;

type Sender = chrome.runtime.MessageSender;
type DocumentContext = { tabId: number; windowId: number; frameId: number; documentId: string; origin: string };
type Pending = DocumentContext & {
  requestId: string;
  targetId: string;
  fields: Field[];
  createdAt: number;
  popupOpened: boolean;
};

// Spike diagnostics, readable only from extension contexts. They contain
// message types and counters, never values. Removed in M1.
export type SpikeStats = { messages: Record<string, number>; rejected: Record<string, number>; resolved: number };

export type BrokerOptions = {
  provider: FakeProvider;
  fields: readonly Field[];
  // Extra message handlers for the test-only harness build.
  extra?: (message: unknown, sender: Sender) => Promise<unknown> | undefined;
};

class Broker {
  readonly stats: SpikeStats = { messages: {}, rejected: {}, resolved: 0 };
  private readonly extensionOrigin = new URL(chrome.runtime.getURL('/')).origin;
  // At most one outstanding request: a newer click replaces it, which also
  // invalidates any popup still showing the old one.
  private pending: Pending | null = null;

  constructor(private readonly options: BrokerOptions) {}

  async handle(message: unknown, sender: Sender): Promise<unknown> {
    if (parseAvailabilityRequest(message) !== null) return this.availability(sender);
    const request = parseFillRequest(message, this.options.fields);
    if (request !== null) return this.requestFill(request, sender);
    if (parsePendingQuery(message) !== null) return this.trusted(sender) ? this.pendingView() : this.reject('untrusted-ui');
    const authorize = parseAuthorize(message);
    if (authorize !== null) {
      return this.trusted(sender) ? this.authorize(authorize.requestId, authorize.entryId) : this.reject('untrusted-ui');
    }
    return this.options.extra?.(message, sender) ?? this.reject('unknown-message');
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
    if (sender.id !== chrome.runtime.id || sender.origin !== this.extensionOrigin || sender.url === undefined) return false;
    return new URL(sender.url).pathname === '/popup.html';
  }

  private availability(sender: Sender): Availability {
    const context = this.documentContext(sender);
    return this.options.provider.availability(context === null ? '' : context.origin);
  }

  private async requestFill(request: FillRequest, sender: Sender): Promise<unknown> {
    const context = this.documentContext(sender);
    if (context === null || this.options.provider.candidates(context.origin).length === 0) {
      return this.reject('no-candidates');
    }
    const created: Pending = {
      ...context,
      requestId: newId(),
      targetId: request.targetId,
      fields: request.fields,
      createdAt: Date.now(),
      popupOpened: false,
    };
    this.pending = created;
    created.popupOpened = await chrome.action.openPopup({ windowId: context.windowId }).then(
      () => true,
      () => false,
    );
    return { accepted: true };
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
      popupOpened: current.popupOpened,
    };
  }

  private async authorize(requestId: string, entryId: string): Promise<FillResult> {
    const current = this.live();
    // One use: consumed before anything else can fail.
    this.pending = null;
    if (current === null || current.requestId !== requestId) return { ok: false, reason: 'request-expired' };
    const values = await this.options.provider.resolve(entryId, current.origin, current.fields);
    this.stats.resolved = this.options.provider.resolved;
    if (values === null) return { ok: false, reason: 'entry-not-allowed' };
    try {
      // documentId addressing: Chrome delivers only to that exact document,
      // so a navigated or replaced frame receives nothing.
      const reply = await chrome.tabs.sendMessage(
        current.tabId,
        { type: 'passmesh:fill', targetId: current.targetId, values },
        { frameId: current.frameId, documentId: current.documentId },
      );
      return isFillResult(reply) ? reply : { ok: false, reason: 'target-unavailable' };
    } catch {
      return { ok: false, reason: 'target-unavailable' };
    }
  }

  count(message: unknown): void {
    const type = (message as { type?: unknown } | null)?.type;
    const key = typeof type === 'string' ? type.slice(0, 40) : 'malformed';
    this.stats.messages[key] = (this.stats.messages[key] ?? 0) + 1;
  }
}

export function startBroker(options: BrokerOptions): SpikeStats {
  const broker = new Broker(options);
  // Registered synchronously at startup, as MV3 requires.
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    broker.count(message);
    broker.handle(message, sender).then(sendResponse, () => sendResponse(null));
    return true;
  });
  return broker.stats;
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
  return result['ok'] === true ? Array.isArray(result['filled']) : typeof result['reason'] === 'string';
}
