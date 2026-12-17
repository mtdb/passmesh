// The privileged broker in the MV3 service worker. It derives every origin and
// document identity from browser metadata, never from message payloads, and
// releases values only for a one-use request the user picked in the popup.

import {
  newId,
  parseAuthorize,
  parseAvailabilityRequest,
  parseFillRequest,
  parsePendingQuery,
  type Field,
  type FillResult,
  type PendingView,
} from '../shared/messages.js';
import type { FakeProvider } from './fake-provider.js';

const REQUEST_TTL_MS = 60_000;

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
  extra?: (message: unknown, sender: chrome.runtime.MessageSender) => Promise<unknown> | undefined;
};

export function startBroker(options: BrokerOptions): SpikeStats {
  const { provider, fields } = options;
  const extensionOrigin = new URL(chrome.runtime.getURL('/')).origin;
  const stats: SpikeStats = { messages: {}, rejected: {}, resolved: 0 };
  // At most one outstanding request: a newer click replaces it, which also
  // invalidates any popup still showing the old one.
  let pending: Pending | null = null;

  const reject = (reason: string): null => {
    stats.rejected[reason] = (stats.rejected[reason] ?? 0) + 1;
    return null;
  };

  // A content script's document, from browser metadata. HTTPS only, and a
  // frame must have the same origin as its top-level document.
  function documentContext(sender: chrome.runtime.MessageSender): DocumentContext | null {
    if (sender.id !== chrome.runtime.id) return reject('foreign-sender');
    const { tab, frameId, documentId, origin } = sender;
    if (tab?.id === undefined || frameId === undefined || documentId === undefined) return reject('no-document');
    if (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active') return reject('inactive');
    if (origin === undefined || !origin.startsWith('https://')) return reject('insecure-origin');
    let topOrigin: string;
    try {
      topOrigin = new URL(tab.url ?? '').origin;
    } catch {
      return reject('no-top-origin');
    }
    if (topOrigin !== origin) return reject('cross-origin-frame');
    return { tabId: tab.id, windowId: tab.windowId, frameId, documentId, origin };
  }

  function isTrustedUi(sender: chrome.runtime.MessageSender): boolean {
    if (sender.id !== chrome.runtime.id || sender.origin !== extensionOrigin || sender.url === undefined) return false;
    return new URL(sender.url).pathname === '/popup.html';
  }

  function livePending(): Pending | null {
    if (pending !== null && Date.now() - pending.createdAt > REQUEST_TTL_MS) pending = null;
    return pending;
  }

  async function handle(message: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
    if (parseAvailabilityRequest(message) !== null) {
      const context = documentContext(sender);
      return provider.availability(context === null ? '' : context.origin);
    }

    const request = parseFillRequest(message, fields);
    if (request !== null) {
      const context = documentContext(sender);
      if (context === null || provider.candidates(context.origin).length === 0) return reject('no-candidates');
      const created: Pending = {
        ...context,
        requestId: newId(),
        targetId: request.targetId,
        fields: request.fields,
        createdAt: Date.now(),
        popupOpened: false,
      };
      pending = created;
      created.popupOpened = await chrome.action.openPopup({ windowId: context.windowId }).then(
        () => true,
        () => false,
      );
      return { accepted: true };
    }

    if (parsePendingQuery(message) !== null) {
      if (!isTrustedUi(sender)) return reject('untrusted-ui');
      const current = livePending();
      if (current === null) return null;
      const view: PendingView = {
        requestId: current.requestId,
        origin: current.origin,
        inFrame: current.frameId !== 0,
        fields: current.fields,
        candidates: provider.candidates(current.origin),
        popupOpened: current.popupOpened,
      };
      return view;
    }

    const authorize = parseAuthorize(message);
    if (authorize !== null) {
      if (!isTrustedUi(sender)) return reject('untrusted-ui');
      return authorizeFill(authorize.requestId, authorize.entryId);
    }

    const extra = options.extra?.(message, sender);
    if (extra !== undefined) return extra;
    return reject('unknown-message');
  }

  async function authorizeFill(requestId: string, entryId: string): Promise<FillResult> {
    const current = livePending();
    // One use: consumed before anything else can fail.
    pending = null;
    if (current === null || current.requestId !== requestId) return { ok: false, reason: 'request-expired' };
    const values = await provider.resolve(entryId, current.origin, current.fields);
    stats.resolved = provider.resolved;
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

  // Registered synchronously at startup, as MV3 requires.
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const type =
      typeof message === 'object' && message !== null && typeof (message as { type?: unknown }).type === 'string'
        ? (message as { type: string }).type.slice(0, 40)
        : 'malformed';
    stats.messages[type] = (stats.messages[type] ?? 0) + 1;
    handle(message, sender).then(sendResponse, () => sendResponse(null));
    return true;
  });

  return stats;
}

function isFillResult(value: unknown): value is FillResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  return result['ok'] === true ? Array.isArray(result['filled']) : typeof result['reason'] === 'string';
}
