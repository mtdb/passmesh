// Name and path rules from Core section 5, shared by the worker's format
// checks and the trusted pages' editor.

const controls = /\p{Cc}/u;
const utf8 = new TextEncoder();
const byteLength = (value: string): number => utf8.encode(value).length;

/** A field, device or group name: NFC, 1-128 bytes, no control characters. */
export function validName(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const size = byteLength(v);
  if (size === 0) return false;
  if (size > 128) return false;
  if (v.normalize('NFC') !== v) return false;
  return !controls.test(v);
}

export function validPath(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  if (byteLength(v) > 1024) return false;
  if (v.normalize('NFC') !== v) return false;
  if (controls.test(v)) return false;
  return v.split('/').every(validPathSegment);
}

function validPathSegment(part: string): boolean {
  if (part === '') return false;
  if (part === '.') return false;
  return part !== '..';
}
