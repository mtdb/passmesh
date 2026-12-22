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
