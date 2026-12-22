// Base64 for bytes kept in extension storage or sent to the GitHub API.

export function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  // Chunks keep the argument list short enough for large files.
  for (let start = 0; start < bytes.length; start += 0x8000)
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + 0x8000)));
  return btoa(chunks.join(''));
}

/** Throws for text that is not base64. */
export function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
