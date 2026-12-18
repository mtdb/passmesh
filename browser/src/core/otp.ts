const INVALID = new Error('invalid otp field');

type OtpParams = { secret: Uint8Array<ArrayBuffer>; algorithm: 'SHA-1' | 'SHA-256' | 'SHA-512'; digits: number; period: number };

function parse(value: string): OtpParams {
  let seed = value;
  let algorithm: OtpParams['algorithm'] = 'SHA-1';
  let digits = 6;
  let period = 30;
  if (/^otpauth:\/\//i.test(value)) {
    let uri: URL;
    try { uri = new URL(value); } catch { throw INVALID; }
    if (uri.protocol !== 'otpauth:' || uri.hostname.toLowerCase() !== 'totp') throw INVALID;
    const params = uri.searchParams;
    const alg = params.get('algorithm')?.toUpperCase();
    if (alg !== undefined) {
      const supported = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' } as const;
      if (!(alg in supported)) throw INVALID;
      algorithm = supported[alg as keyof typeof supported];
    }
    const integer = (name: string, fallback: number, min: number, max: number): number => {
      const text = params.get(name);
      if (text === null) return fallback;
      if (!/^[0-9]+$/.test(text)) throw INVALID;
      const n = Number(text);
      if (!Number.isSafeInteger(n) || n < min || n > max) throw INVALID;
      return n;
    };
    digits = integer('digits', 6, 6, 8);
    period = integer('period', 30, 1, 3600);
    seed = params.get('secret') ?? '';
  }
  const compact = seed.replaceAll(' ', '').toUpperCase().replace(/=+$/, '');
  if (!/^[A-Z2-7]+$/.test(compact)) throw INVALID;
  let bits = 0, buffer = 0;
  const bytes: number[] = [];
  for (const char of compact) {
    buffer = (buffer << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >>> bits) & 255); }
  }
  if (bytes.length === 0 || (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0)) throw INVALID;
  return { secret: new Uint8Array(bytes), algorithm, digits, period };
}

export async function otpPeriod(value: string): Promise<number> { return parse(value).period; }

export async function otpCode(value: string, now: Date): Promise<string> {
  const p = parse(value);
  const counter = Math.floor(now.getTime() / 1000 / p.period);
  if (!Number.isSafeInteger(counter) || counter < 0) throw INVALID;
  const data = new ArrayBuffer(8);
  new DataView(data).setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey('raw', p.secret, { name: 'HMAC', hash: p.algorithm }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
  const offset = (mac[mac.length - 1] ?? 0) & 15;
  const number = (new DataView(mac.buffer).getUint32(offset) & 0x7fffffff) % (10 ** p.digits);
  return String(number).padStart(p.digits, '0');
}
