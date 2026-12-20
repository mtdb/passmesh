import { hasExactKeys } from '../shared/guards.js';

/** Enforces an exact trusted message shape, allowing only declared optional fields. */
export function hasRouteKeys(
  message: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = ['type', ...required];
  if (hasExactKeys(message, keys)) return true;
  return optional.length > 0 && hasExactKeys(message, [...keys, ...optional]);
}
