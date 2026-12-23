// Checks shared by the routes for the extension's own pages.

/** Enforces a trusted message shape: every required field, and no field that is not declared. */
export function hasRouteKeys(
  message: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const allowed = new Set(['type', ...required, ...optional]);
  return (
    ['type', ...required].every((key) => Object.hasOwn(message, key)) &&
    Object.keys(message).every((key) => allowed.has(key))
  );
}

/** Whether browser metadata, not the message, says that one of these extension pages sent it. */
export function isExtensionPage(sender: chrome.runtime.MessageSender, pages: readonly string[]): boolean {
  if (sender.id !== chrome.runtime.id || sender.url === undefined) return false;
  try {
    const url = new URL(sender.url);
    return url.origin === new URL(chrome.runtime.getURL('/')).origin && pages.includes(url.pathname);
  } catch {
    return false;
  }
}
