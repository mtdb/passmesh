// Stands in for the immutable-json-patch and urlpattern-polyfill packages
// (scripts/build.mjs redirects both imports here). Only Content Scope Scripts'
// config-feature.js imports them, to apply DuckDuckGo's remote site fixes.
// passmesh sends no remote configuration (contentScope: null), so upstream
// never constructs that feature; pnpm overrides remove both packages.

// Native since Chrome 95; the manifest requires 127.
export const URLPattern = globalThis.URLPattern;

// Remote patches are unsupported. Upstream catches and logs this error.
export function immutableJSONPatch(): never {
  throw new Error('passmesh: remote configuration patches are not supported');
}
