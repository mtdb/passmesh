// Synthetic stand-in for the passmesh reader core (M2). No GitHub, no
// OpenPGP: just enough to exercise the trust boundary. Every value is invented.

import type { Availability, Candidate, Field, FillValues } from '../shared/messages.js';

export type FakeEntry = {
  id: string;
  label: string;
  // Exact origins (scheme, host and port), never suffix matches.
  origins: readonly string[];
  values: FillValues;
  totpSecret?: string;
};

export const ALPHA = 'https://alpha.localhost:8443';
export const BETA = 'https://beta.localhost:8443';

export const LOGIN_ENTRIES: readonly FakeEntry[] = [
  {
    id: 'alpha-primary',
    label: 'spike/alpha-primary',
    origins: [ALPHA],
    values: { username: 'alice@alpha.test', password: 'synthetic-alpha-1' },
  },
  {
    id: 'alpha-second',
    label: 'spike/alpha-second',
    origins: [ALPHA],
    values: { username: 'bob@alpha.test', password: 'synthetic-alpha-2' },
  },
  {
    id: 'beta-main',
    label: 'spike/beta-main',
    origins: [BETA],
    values: { username: 'carol@beta.test', password: 'synthetic-beta-1' },
    // RFC 6238 test secret "12345678901234567890".
    totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  },
];

export class FakeProvider {
  // How many times secret values were released. Tests assert that nothing is
  // resolved before the user selects an entry in the trusted popup.
  resolved = 0;
  private port = 8443;

  constructor(private readonly entries: readonly FakeEntry[]) {}

  setPort(port: number): void {
    this.port = port;
  }

  private forOrigin(origin: string): FakeEntry[] {
    let wanted: URL;
    try {
      wanted = new URL(origin);
    } catch {
      return [];
    }
    const wantedPort = wanted.port || (wanted.protocol === 'https:' ? '443' : '80');
    if (wantedPort !== String(this.port)) return [];
    return this.entries.filter((entry) =>
      entry.origins.some((entryOrigin) => {
        const parsed = new URL(entryOrigin);
        return parsed.protocol === wanted.protocol && parsed.hostname === wanted.hostname;
      }),
    );
  }

  availability(origin: string): Availability {
    const entries = this.forOrigin(origin);
    return {
      username: entries.some((entry) => entry.values.username !== undefined),
      password: entries.some((entry) => entry.values.password !== undefined),
      totp: entries.some((entry) => entry.totpSecret !== undefined),
    };
  }

  candidates(origin: string): Candidate[] {
    return this.forOrigin(origin).map((entry) => ({ entryId: entry.id, label: entry.label }));
  }

  allEntries(): Candidate[] {
    return this.entries.map((entry) => ({ entryId: entry.id, label: entry.label }));
  }

  // Releases only the requested fields of one entry, and only for its own origins.
  async resolve(entryId: string, origin: string, fields: readonly Field[]): Promise<FillValues | null> {
    const entry = this.forOrigin(origin).find((candidate) => candidate.id === entryId);
    if (entry === undefined) return null;
    const values: FillValues = {};
    for (const field of fields) {
      if (field === 'totp') {
        if (entry.totpSecret !== undefined) values.totp = await totp(entry.totpSecret, Date.now());
      } else if (entry.values[field] !== undefined) {
        values[field] = entry.values[field];
      }
    }
    this.resolved++;
    return Object.keys(values).length > 0 ? values : null;
  }
}

// RFC 6238 with SHA-1, 6 digits and 30 seconds, through Web Crypto HMAC.
// Spike only: M2 ports internal/otp and its shared vectors.
export async function totp(secretBase32: string, nowMs: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', base32(secretBase32), { name: 'HMAC', hash: 'SHA-1' }, false, [
    'sign',
  ]);
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(nowMs / 1000 / 30)));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter.buffer));
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const code = new DataView(mac.buffer).getUint32(offset) & 0x7fffffff;
  return String(code % 1_000_000).padStart(6, '0');
}

function base32(text: string): Uint8Array<ArrayBuffer> {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error('invalid base32');
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}
