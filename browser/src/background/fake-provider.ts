// TEST-ONLY synthetic provider. No GitHub and no OpenPGP: just enough to
// exercise the trust boundary. Every value is invented.

import { otpCode } from '../core/otp.js';
import type { Candidate, Field, FillValues } from '../shared/messages.js';

type FakeEntry = {
  id: string;
  label: string;
  // Exact origins (scheme, host and port), never suffix matches.
  origins: readonly string[];
  values: FillValues;
  totpSecret?: string;
};

const ALPHA = 'https://alpha.localhost:8443';
const BETA = 'https://beta.localhost:8443';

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
        if (entry.totpSecret !== undefined) values.totp = (await otpCode(entry.totpSecret, new Date())).code;
      } else if (entry.values[field] !== undefined) {
        values[field] = entry.values[field];
      }
    }
    this.resolved++;
    return Object.keys(values).length > 0 ? values : null;
  }
}
