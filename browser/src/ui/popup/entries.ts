// "All entries" tab: searchable entry names with the state of pending changes,
// and the way to an entry, to the unapplied changes and to the editor.

import { type ChangeView, changeOf, type EntryVersion } from '../../shared/pending.js';
import { type CatalogView, loadCatalog, visibleEntries } from '../api.js';
import { stateLabel } from '../change-text.js';
import { createButton, element, paragraph } from '../dom.js';
import { loadEntryIcons } from '../entry-icons.js';
import { entryIcon, icon } from '../icons.js';
import { changeNotice, renderChanges } from './changes.js';
import { renderEntryEditor } from './editor.js';
import { type Hosts, loadText, renderEntryDetail } from './entry-detail.js';

export function renderEntriesTab(panel: HTMLElement, catalog: CatalogView | null): void {
  panel.replaceChildren();
  if (!canRenderCatalog(panel, catalog)) return;
  if (catalog === null) return;
  const notice = changeNotice(catalog, () => openChanges(panel, catalog));
  if (notice !== null) panel.append(notice);
  const search = element('input');
  search.type = 'search';
  search.placeholder = 'Search entries';
  search.setAttribute('aria-label', 'Search entries by name');
  const list = makeEntryList(panel, catalog);
  if (catalog.access === 'write') {
    const toolbar = element('div', 'entry-toolbar');
    toolbar.append(search, createEntryButton(panel));
    panel.append(toolbar, list);
  } else panel.append(search, list);
  search.addEventListener('input', () => filterEntryList(search, list));
  void showEntryIcons(panel, list);
  search.focus();
}

function canRenderCatalog(panel: HTMLElement, catalog: CatalogView | null): boolean {
  if (catalog === null) {
    panel.append(paragraph('Sync to load your entries.', 'hint'));
    return false;
  }
  if (catalog.length === 0 && catalog.access !== 'write') {
    panel.append(paragraph('No entries are available to this device.', 'hint'));
    return false;
  }
  return true;
}

function createEntryButton(panel: HTMLElement): HTMLButtonElement {
  const create = createButton('+ New entry', 'primary');
  create.addEventListener('click', () =>
    renderEntryEditor(panel, {
      existing: null,
      text: '',
      onClose: () => void reloadThen(panel, (latest) => renderEntriesTab(panel, latest)),
    }),
  );
  return create;
}

function makeEntryList(panel: HTMLElement, catalog: CatalogView): HTMLUListElement {
  const list = element('ul', 'rows entry-list');
  for (const version of visibleEntries(catalog)) list.append(entryItem(panel, catalog, version));
  return list;
}

function filterEntryList(search: HTMLInputElement, list: HTMLUListElement): void {
  const query = search.value.trim().toLowerCase();
  for (const item of list.querySelectorAll<HTMLLIElement>('li')) item.hidden = !item.dataset.entryPath?.includes(query);
}

async function showEntryIcons(panel: HTMLElement, list: HTMLUListElement): Promise<void> {
  try {
    const images = await loadEntryIcons();
    for (const tile of list.querySelectorAll<HTMLElement>('[data-icon-entry]')) {
      const image = images[tile.dataset.iconEntry ?? ''];
      if (image) tile.replaceWith(entryIcon(tile.dataset.iconPath ?? '', image));
    }
  } catch {
    panel.append(paragraph('Could not load saved entry icons.', 'error'));
  }
}

/** The editor for a new entry that is linked to the active site when it is saved. */
export function renderSiteEntryEditor(panel: HTMLElement, origin: string | null, onClose: () => void): void {
  renderEntryEditor(panel, { existing: null, text: '', origin, onClose });
}

/** Loads the catalog and the changes again, then shows them unless the user left this view. */
async function reloadThen(panel: HTMLElement, show: (catalog: CatalogView | null) => void): Promise<void> {
  const shown = panel.firstElementChild;
  const catalog = await loadCatalog();
  if (panel.firstElementChild === shown) show(catalog);
}

function openEntry(panel: HTMLElement, catalog: CatalogView, version: EntryVersion, message = ''): void {
  renderEntryDetail(
    {
      panel,
      catalog,
      version,
      back: { label: 'All entries', open: () => renderEntriesTab(panel, catalog) },
      reload: (text) => void reloadThen(panel, (latest) => reopenEntry(panel, latest, version.id, text)),
    },
    message,
  );
}

function reopenEntry(panel: HTMLElement, catalog: CatalogView | null, entryId: string, message: string): void {
  const version = catalog === null ? undefined : visibleEntries(catalog).find((entry) => entry.id === entryId);
  if (catalog === null || version === undefined) renderEntriesTab(panel, catalog);
  else openEntry(panel, catalog, version, message);
}

function openChanges(panel: HTMLElement, catalog: CatalogView): void {
  const reload = (): void =>
    void reloadThen(panel, (latest) => {
      if (latest === null) renderEntriesTab(panel, latest);
      else openChanges(panel, latest);
    });
  renderChanges(panel, catalog, {
    view: (version) =>
      renderEntryDetail({
        panel,
        catalog,
        version,
        back: { label: 'Unapplied changes', open: () => openChanges(panel, catalog) },
        reload,
      }),
    editAgain: (change, hosts) => editAgain(panel, catalog, change, hosts, reload),
    reload,
    back: () => renderEntriesTab(panel, catalog),
  });
}

/** Opens the text of a change that was not applied. It becomes a new entry if there is no approved one to update. */
async function editAgain(
  panel: HTMLElement,
  catalog: CatalogView,
  change: ChangeView,
  hosts: Hosts,
  onClose: () => void,
): Promise<void> {
  const loaded = await loadText({ proposalId: change.proposalId }, hosts);
  if (loaded === null) return;
  const approved = catalog.find((entry) => entry.id === change.entryId);
  renderEntryEditor(panel, {
    existing: approved === undefined ? null : { id: approved.id, path: approved.path, baseSha256: approved.sha256 },
    path: change.path,
    text: loaded.text,
    replaces: change.proposalId,
    onClose,
  });
}

function entryItem(panel: HTMLElement, catalog: CatalogView, entry: EntryVersion): HTMLLIElement {
  const item = element('li');
  item.dataset.entryPath = entry.path.toLowerCase();
  const open = createButton('', 'choice entry-choice');
  open.setAttribute('aria-label', entry.path);
  const parts = entry.path.split('/');
  const name = parts.pop() ?? entry.path;
  const tile = entryIcon(entry.path);
  tile.dataset.iconEntry = entry.id;
  tile.dataset.iconPath = entry.path;
  const label = element('span', 'entry-label');
  if (parts.length) label.append(element('span', 'entry-path', `${parts.join('/')}/`));
  label.append(element('strong', undefined, name));
  const chevron = icon('right');
  chevron.classList.add('entry-chevron');
  open.append(tile, label, chevron);
  open.addEventListener('click', () => openEntry(panel, catalog, entry));
  item.append(open);
  const change = changeOf(entry, catalog.changes ?? []);
  if (change !== null) {
    const state = paragraph(stateLabel(change), 'hint entry-state');
    state.id = `state-${change.proposalId}`;
    open.setAttribute('aria-describedby', state.id);
    item.append(state);
  }
  return item;
}
