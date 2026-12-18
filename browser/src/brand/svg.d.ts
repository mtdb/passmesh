// Bundles import brand SVGs as base64 strings (the '.svg' loader in scripts/build.mjs).
declare module '*.svg' {
  const base64: string;
  export default base64;
}
