const INVALID = new Error('invalid otp field');
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ALGORITHMS = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' } as const;

type OtpParams = {
  secret: Uint8Array<ArrayBuffer>;
  algorithm: 'SHA-1' | 'SHA-256' | 'SHA-512';
  digits: number;
  period: number;
};

// As in Go, an empty parameter counts as absent.
function parseAlgorithm(value: string | null): OtpParams['algorithm'] {
  if (!value) return 'SHA-1';
  const algorithm = value.toUpperCase();
  if (!Object.hasOwn(ALGORITHMS, algorithm)) throw INVALID;
  return ALGORITHMS[algorithm as keyof typeof ALGORITHMS];
}

function integerParam(
  params: URLSearchParams,
  name: string,
  fallback: number,
  bounds: readonly [number, number],
): number {
  const text = params.get(name);
  if (!text) return fallback;
  if (!/^[0-9]+$/.test(text)) throw INVALID;
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw INVALID;
  if (value < bounds[0] || value > bounds[1]) throw INVALID;
  return value;
}

function decodeBase32(seed: string): Uint8Array<ArrayBuffer> {
  const compact = seed
    .replace(/[ \r\n]/g, '')
    .toUpperCase()
    .replace(/=+$/, '');
  if (!/^[A-Z2-7]+$/.test(compact)) throw INVALID;
  let bits = 0,
    buffer = 0;
  const bytes: number[] = [];
  for (const char of compact) {
    buffer = (buffer << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 255);
    }
  }
  // Trailing bits that fill no byte are ignored, as in Go: real seeds have them.
  if (bytes.length === 0) throw INVALID;
  return new Uint8Array(bytes);
}

function decodeSecret(seed: string, algorithm: OtpParams['algorithm'], digits: number, period: number): OtpParams {
  return { secret: decodeBase32(seed), algorithm, digits, period };
}

// Matched as text rather than with URL: Chrome before 130 did not parse the
// host of non-special schemes such as otpauth:, so URL.hostname was empty.
const TOTP_URI = /^otpauth:\/\/totp(?:\/[^?#]*)?\?([^#]*)(?:#.*)?$/i;

function parseOtpUri(value: string): OtpParams {
  const query = TOTP_URI.exec(value)?.[1];
  if (query === undefined) throw INVALID;
  const params = new URLSearchParams(query);
  const algorithm = parseAlgorithm(params.get('algorithm'));
  const digits = integerParam(params, 'digits', 6, [6, 8]);
  const period = integerParam(params, 'period', 30, [1, 3600]);
  return decodeSecret(params.get('secret') ?? '', algorithm, digits, period);
}

function parse(value: string): OtpParams {
  if (/^otpauth:/i.test(value)) return parseOtpUri(value);
  return decodeSecret(value, 'SHA-1', 6, 30);
}

/** The code at `now`, and the time in milliseconds when the next one replaces it. */
export async function otpCode(value: string, now: Date): Promise<{ code: string; expiresAt: number }> {
  const p = parse(value);
  const counter = Math.floor(now.getTime() / 1000 / p.period);
  if (!Number.isSafeInteger(counter) || counter < 0) throw INVALID;
  const data = new ArrayBuffer(8);
  new DataView(data).setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey('raw', p.secret, { name: 'HMAC', hash: p.algorithm }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
  const offset = (mac[mac.length - 1] ?? 0) & 15;
  const number = (new DataView(mac.buffer).getUint32(offset) & 0x7fffffff) % 10 ** p.digits;
  return { code: String(number).padStart(p.digits, '0'), expiresAt: (counter + 1) * p.period * 1000 };
}
