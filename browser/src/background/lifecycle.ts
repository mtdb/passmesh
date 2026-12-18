// Ordering of state-changing work in the service worker. Every write to
// enrollment, rollback, mapping or icon storage runs through one queue, and a
// local reset invalidates every request that arrived before it.

let serial: Promise<void> = Promise.resolve();
let resetting = false;
let resetEpoch = 0;

/** Runs `operation` after every earlier serialized operation has finished. */
export async function runSerialized<Result>(operation: () => Promise<Result>): Promise<Result> {
  let release!: () => void;
  const previous = serial;
  serial = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
}

export class StaleRequestError extends Error {
  constructor() {
    super('reset in progress');
    this.name = 'StaleRequestError';
  }
}

/** The epoch a request captures when it arrives. */
export function requestEpoch(): number {
  return resetEpoch;
}

export function isResetting(): boolean {
  return resetting;
}

/** True when no reset has started since the request captured `epoch`. */
export function isCurrent(epoch: number): boolean {
  return !resetting && epoch === resetEpoch;
}

/** Throws if a reset started since the request captured `epoch`. Check again after every await before a write. */
export function assertCurrent(epoch: number): void {
  if (!isCurrent(epoch)) throw new StaleRequestError();
}

/** Runs `operation` serialized, and only if no reset started since `epoch`. */
export async function runIfCurrent<Result>(epoch: number, operation: () => Promise<Result>): Promise<Result> {
  return runSerialized(async () => {
    assertCurrent(epoch);
    return operation();
  });
}

/**
 * Runs one reset at a time. A failed reset leaves `resetting` set, so the
 * worker refuses further work until it restarts (fail closed).
 */
export async function runReset<Result extends { ok: boolean }>(reset: () => Promise<Result>): Promise<Result | null> {
  if (resetting) return null;
  resetting = true;
  resetEpoch++;
  const result = await reset();
  if (result.ok) resetting = false;
  return result;
}
