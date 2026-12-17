// Production-shaped background service worker for the spike.
import { LOGIN_FIELDS } from '../shared/messages.js';
import { startBroker } from './broker.js';
import { FakeProvider, LOGIN_ENTRIES } from './fake-provider.js';

const stats = startBroker({ provider: new FakeProvider(LOGIN_ENTRIES), fields: LOGIN_FIELDS });
(globalThis as { __passmeshSpike?: unknown }).__passmeshSpike = stats;
