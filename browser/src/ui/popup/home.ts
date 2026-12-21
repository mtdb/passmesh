// Everyday popup view for an approved device: "This site" and "All entries"
// tabs over the verified catalog in worker memory, plus a manual sync.

import { type CatalogView, loadCatalog, sendOk, syncCatalog } from '../api.js';
import { createButton, element, httpsOrigin, paragraph, statusLine } from '../dom.js';
import { icon, setIcon } from '../icons.js';
import { announceSessionChange } from '../unlock.js';
import { clearRevealedValues, renderEntriesTab, renderSiteEntryEditor } from './entries.js';
import { renderSiteTab } from './site.js';

type Tab = 'site' | 'entries';
type Home = {
  root: HTMLElement;
  panel: HTMLElement;
  tabs: Record<Tab, HTMLButtonElement>;
  status: HTMLParagraphElement;
  catalog: CatalogView | null;
  origin: string | null;
  faviconPage: string | null;
  active: Tab;
};

export async function renderHome(app: HTMLElement, initial: Tab = 'site'): Promise<void> {
  const root = element('section', 'home');
  const panel = element('div', 'tab-panel');
  panel.id = 'tab-panel';
  panel.setAttribute('role', 'tabpanel');
  const tabs = { site: tabButton('This site'), entries: tabButton('All entries') };
  const tablist = element('div', 'tabs');
  tablist.setAttribute('role', 'tablist');
  tablist.append(tabs.site, tabs.entries);
  const site = await activeSite();
  const home: Home = {
    root,
    panel,
    tabs,
    status: statusLine('catalog-status'),
    catalog: await loadCatalog(),
    origin: site.origin,
    faviconPage: site.faviconPage,
    active: initial,
  };
  for (const tab of ['site', 'entries'] as const) tabs[tab].addEventListener('click', () => void showTab(home, tab));
  root.append(tablist, panel, catalogBar(home));
  app.replaceChildren(root);
  describeCatalog(home);
  await showTab(home, initial);
}

function tabButton(label: string): HTMLButtonElement {
  const tab = createButton(label, 'tab');
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', 'tab-panel');
  return tab;
}

async function activeSite(): Promise<{ origin: string | null; faviconPage: string | null }> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const origin = httpsOrigin(tab?.url);
  return { origin, faviconPage: origin && tab?.favIconUrl ? (tab.url ?? null) : null };
}

async function showTab(home: Home, tab: Tab): Promise<void> {
  home.active = tab;
  for (const name of ['site', 'entries'] as const) home.tabs[name].setAttribute('aria-selected', String(name === tab));
  if (tab === 'site')
    await renderSiteTab(home.panel, home.catalog, home.origin, home.faviconPage, '', () => {
      renderSiteEntryEditor(
        home.panel,
        () => void showTab(home, 'site'),
        async (entryId) => {
          if (!home.origin) return false;
          return sendOk({ type: 'passmesh:link-pending-create', origin: home.origin, entryId });
        },
      );
    });
  else renderEntriesTab(home.panel, home.catalog);
}

function catalogBar(home: Home): HTMLElement {
  const bar = element('div', 'catalog-bar');
  const sync = createButton('', 'secondary small');
  setIcon(sync, 'sync', 'Sync');
  sync.setAttribute('aria-label', 'Sync verified catalog');
  sync.addEventListener('click', () => {
    void synchronize(home, sync);
  });
  const shield = icon('shield');
  shield.classList.add('catalog-icon');
  bar.append(shield, home.status, sync);
  return bar;
}

function describeCatalog(home: Home): void {
  const count = home.catalog?.length ?? 0;
  home.status.textContent =
    home.catalog === null ? 'Catalog not loaded.' : `Catalog verified · ${count} ${count === 1 ? 'entry' : 'entries'}`;
}

async function synchronize(home: Home, sync: HTMLButtonElement): Promise<void> {
  clearRevealedValues(home.root);
  sync.disabled = true;
  home.catalog = null;
  home.panel.replaceChildren(paragraph('Checking the catalog…', 'hint'));
  home.status.textContent = 'Syncing…';
  const outcome = await syncCatalog();
  home.catalog = await loadCatalog();
  sync.disabled = false;
  // A sync always locks the secret key.
  announceSessionChange();
  describeCatalog(home);
  if (!outcome.ok)
    home.status.textContent =
      home.catalog === null ? outcome.message : `Using previously verified catalog. ${outcome.message}`;
  await showTab(home, home.active);
}
