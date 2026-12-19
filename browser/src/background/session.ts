import { DEFAULT_SESSION_TIMEOUT_MS, isSessionTimeout } from '../shared/messages.js';

export type SessionErrorCode = 'locked' | 'invalid-passphrase' | 'invalidated' | 'invalid-timeout';

export class SessionError extends Error {
  constructor(readonly code: SessionErrorCode) {
    super(code);
    this.name = 'SessionError';
  }
}

/** Keeps an unlocked key across worker restarts; see secret-key-store.ts. */
export type SessionPersistence<Key> = {
  save(key: Key, expiresAt: number): Promise<void>;
  load(): Promise<{ key: Key; expiresAt: number } | null>;
  clear(): Promise<void>;
};

/**
 * Holds an unlocked key in worker memory and, when persistence is given, in
 * memory-only session storage so a worker restart keeps it. Deadlines are
 * absolute; activity never extends them. Callers must discard operation
 * results if this class reports invalidation.
 */
export class SecretSession<Key> {
  private key: Key | null = null;
  private expiresAt = 0;
  private epoch = 0;

  constructor(
    private readonly unlockKey: (passphrase: string) => Promise<Key>,
    private readonly timeoutMs: number = DEFAULT_SESSION_TIMEOUT_MS,
    private readonly now: () => number = Date.now,
    private readonly wipe: (key: Key) => void = () => {},
    private readonly persistence: SessionPersistence<Key> | null = null,
  ) {
    if (!isSessionTimeout(timeoutMs)) throw new SessionError('invalid-timeout');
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

  /** Adopts a key saved before a worker restart if its deadline has not passed. */
  async restore(): Promise<void> {
    if (this.timeoutMs === 0 || this.persistence === null) return;
    const epoch = this.epoch;
    const saved = await this.persistence.load();
    if (saved === null) return;
    const idle = epoch === this.epoch && this.key === null;
    if (idle && this.withinTimeout(saved.expiresAt)) {
      this.key = saved.key;
      this.expiresAt = saved.expiresAt;
      return;
    }
    this.wipe(saved.key);
    if (idle) await this.persistence.clear();
  }

  /** A saved deadline is valid only if it is in the future and no later than one timeout from now. */
  private withinTimeout(expiresAt: number): boolean {
    const remaining = expiresAt - this.now();
    return remaining > 0 && remaining <= this.timeoutMs;
  }

  async unlock(passphrase: string): Promise<void> {
    if (this.timeoutMs === 0) throw new SessionError('invalid-timeout');
    if (passphrase.length === 0) throw new SessionError('invalid-passphrase');
    this.lock();
    const epoch = this.epoch;
    const key = await this.unlockKey(passphrase);
    if (epoch !== this.epoch) {
      this.wipe(key);
      throw new SessionError('invalidated');
    }
    this.key = key;
    this.expiresAt = this.now() + this.timeoutMs;
    await this.persist(key, epoch);
  }

  private async persist(key: Key, epoch: number): Promise<void> {
    if (this.persistence === null) return;
    try {
      await this.persistence.save(key, this.expiresAt);
    } catch {
      // The unlock still holds in worker memory; it just ends if the worker stops.
      return;
    }
    // A lock while saving issued its clear first; clear again so the save cannot outlive it.
    if (epoch !== this.epoch) await this.persistence.clear();
  }

  async withKey<Result>(passphrase: string | null, operation: (key: Key) => Promise<Result>): Promise<Result> {
    if (this.timeoutMs === 0) return this.withOneUseKey(passphrase, operation);
    return this.withTimedKey(passphrase, operation);
  }

  private async withOneUseKey<Result>(
    passphrase: string | null,
    operation: (key: Key) => Promise<Result>,
  ): Promise<Result> {
    if (passphrase === null || passphrase.length === 0) throw new SessionError('locked');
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
    const result = await operation(this.key);
    if (epoch !== this.epoch || !this.unlocked) throw new SessionError('invalidated');
    return result;
  }

  lock(): void {
    this.epoch++;
    if (this.key !== null) this.wipe(this.key);
    this.key = null;
    this.expiresAt = 0;
    // If this clear fails, the expiry alarm and the deadline check on restore still remove the copy.
    this.persistence?.clear().catch(() => undefined);
  }
}
