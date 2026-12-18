import { parseAuthorize, parseLinkPending, parsePendingQuery } from '../shared/messages.js';

type Dispatch = { handled: true; value: unknown } | { handled: false };

/** Route trusted-popup commands only after authenticating the extension page. */
export function dispatchTrustedRequest<Sender>(
  message: unknown,
  sender: Sender,
  trusted: (sender: Sender) => boolean,
  operations: {
    pending: () => unknown;
    link: (requestId: string, entryId: string) => unknown;
    authorize: (requestId: string, entryId: string, passphrase: string | null) => unknown;
    reject: () => unknown;
  },
): Dispatch {
  const pending = parsePendingQuery(message);
  if (pending !== null) return trusted(sender) ? { handled: true, value: operations.pending() } : denied(operations);
  const link = parseLinkPending(message);
  if (link !== null)
    return trusted(sender)
      ? { handled: true, value: operations.link(link.requestId, link.entryId) }
      : denied(operations);
  const authorize = parseAuthorize(message);
  if (authorize !== null)
    return trusted(sender)
      ? {
          handled: true,
          value: operations.authorize(authorize.requestId, authorize.entryId, authorize.passphrase ?? null),
        }
      : denied(operations);
  return { handled: false };
}

function denied(operations: { reject: () => unknown }): Dispatch {
  return { handled: true, value: operations.reject() };
}
