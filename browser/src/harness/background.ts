// TEST-ONLY harness background: adds a synthetic card and records capture events.

import { startBroker } from '../background/broker.js';
import { ALPHA, type FakeEntry, FakeProvider, LOGIN_ENTRIES } from '../background/fake-provider.js';
import { setupFixture } from '../background/fixture.js';
import { CARD_FIELDS, LOGIN_FIELDS } from '../shared/messages.js';

const CARD: FakeEntry = {
  id: 'alpha-card',
  label: 'spike/alpha-card',
  origins: [ALPHA],
  // A publicly documented test card number; never a real card.
  values: {
    cardName: 'Synthetic Holder',
    cardNumber: '4111111111111111',
    expirationMonth: '07',
    expirationYear: '2031',
    cardSecurityCode: '123',
  },
};

type Capture = { origin: string | undefined; trigger: string; shape: unknown };
const captures: Capture[] = [];

declare const __PASSMESH_FIXTURE__: boolean;

const provider = new FakeProvider([...LOGIN_ENTRIES, CARD]);
const fixtureReady =
  typeof __PASSMESH_FIXTURE__ === 'boolean' && __PASSMESH_FIXTURE__
    ? setupFixture({ setPort: (port) => provider.setPort(port) })
    : Promise.resolve();

const stats = startBroker({
  provider,
  fields: [...LOGIN_FIELDS, ...CARD_FIELDS],
  ready: fixtureReady,
  extra: async (message, sender) => {
    const m = message as { type?: unknown; trigger?: unknown; shape?: unknown };
    if (
      m.type === 'passmesh:session-state' &&
      sender.id === chrome.runtime.id &&
      sender.origin === new URL(chrome.runtime.getURL('/')).origin &&
      sender.url?.endsWith('/popup.html')
    ) {
      return { unlocked: false, timeoutMs: 300_000 };
    }
    if (m.type !== 'harness:store-form-data' || sender.id !== chrome.runtime.id) return undefined;
    captures.push({ origin: sender.origin, trigger: String(m.trigger), shape: m.shape });
    return true;
  },
});
(globalThis as { __passmeshStats?: unknown }).__passmeshStats = stats;
(globalThis as { __passmeshHarness?: unknown }).__passmeshHarness = { captures };
