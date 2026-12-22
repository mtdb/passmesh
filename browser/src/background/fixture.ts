// TEST-ONLY fixture configuration. It lets parallel E2E shards choose their
// own localhost ports and keeps the choice across service worker restarts in
// storage.sync, which a local enrollment reset does not clear.

type FixtureHandlers = {
  setPort?: (port: number) => void;
  setApiBase?: (apiBase: string) => void;
};

type FixtureConfig = {
  port?: number;
  apiBase?: string;
};

const KEY = 'passmesh.fixture.v1';

function parseConfig(value: unknown): FixtureConfig {
  if (value === null || typeof value !== 'object') return {};
  const raw = value as Record<string, unknown>;
  const config: FixtureConfig = {};
  if (raw.port !== undefined) {
    if (typeof raw.port !== 'number' || !Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) {
      throw new Error('invalid fixture port');
    }
    config.port = raw.port;
  }
  if (raw.apiBase !== undefined) {
    if (typeof raw.apiBase !== 'string' || !/^https:\/\/api\.localhost:\d+$/.test(raw.apiBase)) {
      throw new Error('invalid fixture API base');
    }
    config.apiBase = raw.apiBase;
  }
  return config;
}

export function setupFixture(handlers: FixtureHandlers): Promise<void> {
  let current: FixtureConfig = {};
  const apply = () => {
    if (current.port !== undefined) handlers.setPort?.(current.port);
    if (current.apiBase !== undefined) handlers.setApiBase?.(current.apiBase);
  };
  const ready = (async () => {
    const stored = (await chrome.storage.sync.get(KEY))[KEY];
    current = parseConfig(stored);
    apply();
  })();
  let queue = ready;
  (globalThis as Record<string, unknown>).__passmeshFixture = {
    configure(patch: unknown) {
      const next = parseConfig(patch);
      queue = queue.then(async () => {
        current = { ...current, ...next };
        await chrome.storage.sync.set({ [KEY]: current });
        apply();
      });
      return queue;
    },
  };
  return ready;
}
