// The extension's service worker: wires the fill broker, the trusted page
// commands and Chrome's lifecycle events. Listeners are registered
// synchronously, as Manifest V3 requires.

import { LOGIN_FIELDS } from '../shared/messages.js';
import { startBroker } from './broker.js';
import { initializeEnrollmentStorage } from './enrollment-store.js';
import { FakeProvider, LOGIN_ENTRIES } from './fake-provider.js';
import { setupFixture } from './fixture.js';
import { requestEpoch } from './lifecycle.js';
import { originMappings } from './origin-mappings.js';
import { PassmeshCredentialProvider } from './passmesh-provider.js';
import { currentPending, pendingViews } from './proposal-state.js';
import { SECRET_EXPIRY_ALARM } from './secret-key-store.js';
import { expireSecretSession, readEntry, readLocalChange, syncedCatalog } from './sync.js';
import { TrustedPages, trustedPageHandler } from './trusted-pages.js';

declare const __PASSMESH_TEST__: boolean;
declare const __PASSMESH_FIXTURE__: boolean;
declare const __PASSMESH_STATS_GLOBAL__: string;

void initializeEnrollmentStorage();
const readerProvider = new PassmeshCredentialProvider(
  { syncedCatalog, readEntry, currentPending, pendingViews, readLocalChange },
  originMappings,
);
const pages = new TrustedPages(readerProvider, originMappings);
const fixtureProvider = __PASSMESH_TEST__ ? new FakeProvider(LOGIN_ENTRIES) : null;
const fixtureReady =
  typeof __PASSMESH_FIXTURE__ === 'boolean' && __PASSMESH_FIXTURE__
    ? setupFixture({
        setPort: (port) => fixtureProvider?.setPort(port),
        setApiBase: (apiBase) => {
          (globalThis as Record<string, unknown>).__passmeshGithubApi = apiBase;
        },
      })
    : Promise.resolve();
// Chrome stops an idle worker; a new one restores the verified catalog cache
// and any timed unlock before it answers fill requests.
const ready = Promise.all([
  pages.restore(requestEpoch()).then(
    () => undefined,
    () => undefined,
  ),
  fixtureReady,
]).then(() => undefined);
const stats = startBroker({
  provider: fixtureProvider ?? readerProvider,
  fields: LOGIN_FIELDS,
  ready,
  linkPending: (origin, entryId) => pages.linkPending(origin, entryId),
  extra: trustedPageHandler(pages),
});
if (__PASSMESH_STATS_GLOBAL__) (globalThis as Record<string, unknown>)[__PASSMESH_STATS_GLOBAL__] = stats;

// MV3 has no persistent timer: sync on browser startup and installation.
chrome.runtime.onStartup.addListener(() => {
  void pages.syncInBackground();
});
chrome.runtime.onInstalled.addListener(() => {
  void pages.syncInBackground();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SECRET_EXPIRY_ALARM) void expireSecretSession();
});
