import { parseAuthorize, parseLinkPending, parsePendingQuery } from '../shared/messages.js';

type Dispatch = { handled: true; value: unknown } | { handled: false };

export async function linkPendingRequest(
  current: { requestId: string; origin: string; epoch: number } | null,
  requestId: string,
  entryId: string,
  entries: ReadonlyArray<{ entryId: string }>,
  grantIsValid: (origin: string, epoch: number) => Promise<boolean>,
  link: ((origin: string, entryId: string) => Promise<boolean>) | undefined,
): Promise<{ ok: boolean }> {
  if (!current || current.requestId !== requestId || !entries.some((entry) => entry.entryId === entryId))
    return { ok: false };
  if (!(await grantIsValid(current.origin, current.epoch))) return { ok: false };
  return { ok: (await link?.(current.origin, entryId)) === true };
}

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
