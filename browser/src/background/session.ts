export type SessionErrorCode = 'locked' | 'invalid-passphrase' | 'invalidated' | 'invalid-timeout';

export class SessionError extends Error {
  constructor(readonly code: SessionErrorCode) {
    super(code);
    this.name = 'SessionError';
  }
}

const ALLOWED_TIMEOUTS = new Set([0, 60_000, 300_000, 900_000]);

/**
 * Holds an unlocked key only in service-worker memory. Deadlines are absolute;
 * activity never extends them. Callers must discard operation results if this
 * class reports invalidation.
 */
export class SecretSession<Key> {
  private key: Key | null = null;
  private expiresAt = 0;
  private epoch = 0;

  constructor(
    private readonly unlockKey: (passphrase: string) => Promise<Key>,
    private readonly timeoutMs = 300_000,
    private readonly now: () => number = Date.now,
    private readonly wipe: (key: Key) => void = () => {},
  ) {
    if (!ALLOWED_TIMEOUTS.has(timeoutMs)) throw new SessionError('invalid-timeout');
  }

  get unlocked(): boolean {
    return this.timeoutMs > 0 && this.key !== null && this.now() < this.expiresAt;
  }

  get remainingMs(): number {
    return this.key === null ? 0 : Math.max(0, this.expiresAt - this.now());
  }

  get deadline(): number {
    return this.key === null ? 0 : this.expiresAt;
  }

  async unlock(passphrase: string): Promise<void> {
    if (this.timeoutMs === 0) throw new SessionError('invalid-timeout');
    if (passphrase.length === 0) throw new SessionError('invalid-passphrase');
    const epoch = ++this.epoch;
    this.clearKey();
    const key = await this.unlockKey(passphrase);
    if (epoch !== this.epoch) {
      this.wipe(key);
      throw new SessionError('invalidated');
    }
    this.key = key;
    this.expiresAt = this.now() + this.timeoutMs;
  }

  async withKey<Result>(passphrase: string | null, operation: (key: Key) => Promise<Result>): Promise<Result> {
    if (this.timeoutMs === 0) return this.withOneUseKey(passphrase, operation);
    return this.withTimedKey(passphrase, operation);
  }

  private async withOneUseKey<Result>(
    passphrase: string | null,
    operation: (key: Key) => Promise<Result>,
  ): Promise<Result> {
    if (passphrase === null) throw new SessionError('locked');
    if (passphrase.length === 0) throw new SessionError('locked');
    const epoch = ++this.epoch;
    const key = await this.unlockKey(passphrase);
    try {
      if (epoch !== this.epoch) throw new SessionError('invalidated');
      const result = await operation(key);
      if (epoch !== this.epoch) throw new SessionError('invalidated');
      return result;
    } finally {
      this.wipe(key);
    }
  }

  private async withTimedKey<Result>(
    passphrase: string | null,
    operation: (key: Key) => Promise<Result>,
  ): Promise<Result> {
    if (passphrase !== null) await this.unlock(passphrase);
    if (!this.unlocked || this.key === null) {
      this.lock();
      throw new SessionError('locked');
    }
    const epoch = this.epoch;
    const key = this.key;
    const result = await operation(key);
    if (epoch !== this.epoch || !this.unlocked) throw new SessionError('invalidated');
    return result;
  }

  lock(): void {
    this.epoch++;
    this.clearKey();
  }

  private clearKey(): void {
    if (this.key !== null) this.wipe(this.key);
    this.key = null;
    this.expiresAt = 0;
  }
}
