// "This site" tab: the entries linked to the active tab's exact HTTPS origin.
// A link is required before the site can request a fill.

import { changeOf } from '../../shared/pending.js';
import { type CatalogView, loadMappings, type OriginMappingView, sendOk, visibleEntries } from '../api.js';
import { stateLabel } from '../change-text.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { type EntryIcons, loadEntryIcons, saveEntryIcon } from '../entry-icons.js';
import { setIcon } from '../icons.js';
import { cachedFavicon, preferredIcon, siteIcon } from './site-icon.js';

type SiteContext = {
  panel: HTMLElement;
  catalog: CatalogView;
  origin: string;
  faviconPage: string | null;
  images: EntryIcons;
  status: HTMLParagraphElement;
  createEntry?: () => void;
};

export async function renderSiteTab(
  panel: HTMLElement,
  catalog: CatalogView | null,
  origin: string | null,
  faviconPage: string | null = null,
  notice = '',
  createEntry?: () => void,
): Promise<void> {
  panel.replaceChildren();
  if (origin === null) return showNoActiveSite(panel);
  const site = element('section', 'site-card');
  const hostname = new URL(origin).hostname;
  const tile = siteIcon(hostname, faviconPage);
  site.append(tile, paragraph(hostname, 'heading-sm'), paragraph(origin, 'hint'));
  if (catalog === null) return showUnsyncedSite(panel, site);
  const mappings = await loadMappings(visibleEntries(catalog));
  if (mappings === null) return showMappingFailure(panel);
  await renderLinkedSite({
    panel,
    catalog,
    origin,
    faviconPage,
    mappings,
    site,
    hostname,
    tile,
    notice,
    ...(createEntry === undefined ? {} : { createEntry }),
  });
}

function showNoActiveSite(panel: HTMLElement): void {
  panel.append(paragraph('passmesh fills logins only on HTTPS sites.', 'hint'));
}

function showUnsyncedSite(panel: HTMLElement, site: HTMLElement): void {
  panel.append(site, paragraph('Sync to see and link entries for this site.', 'hint'));
}

function showMappingFailure(panel: HTMLElement): void {
  panel.append(paragraph('Could not load the entries linked to this site.', 'result'));
}

async function renderLinkedSite(input: {
  panel: HTMLElement;
  catalog: CatalogView;
  origin: string;
  faviconPage: string | null;
  mappings: OriginMappingView[];
  site: HTMLElement;
  hostname: string;
  tile: HTMLElement;
  notice: string;
  createEntry?: () => void;
}): Promise<void> {
  const { panel, catalog, origin, faviconPage, mappings, site, hostname, tile, notice, createEntry } = input;
  const context: SiteContext = {
    panel,
    catalog,
    origin,
    faviconPage,
    images: {},
    status: statusLine(),
    ...(createEntry === undefined ? {} : { createEntry }),
  };
  context.status.textContent = notice;
  const linked = mappings.filter((row) => row.origin === origin);
  const linkedHeading = paragraph(`Linked entries · ${linked.length}`, 'section-label');
  try {
    context.images = await loadEntryIcons();
  } catch {
    context.status.textContent = 'Could not load saved entry icons.';
  }
  // The heading shows the single linked entry's saved icon when it has one.
  const only = linked.length === 1 ? linked[0] : undefined;
  const saved = only ? context.images[only.entryId] : undefined;
  if (saved) tile.replaceWith(siteIcon(hostname, faviconPage, saved));
  panel.append(site, linkedHeading, linkedList(context, linked));
  panel.append(siteActions(context, linked));
  panel.append(context.status);
  panel.append(paragraph('To fill, click the passmesh icon in a login field on this site.', 'hint'));
}

function siteActions(context: SiteContext, linked: OriginMappingView[]): HTMLElement {
  const picker = linkForm(context, linked);
  if (context.catalog.access !== 'write') return picker;
  const actions = element('div', 'site-actions');
  if (context.createEntry) {
    const create = createButton('+ Create entry', 'primary');
    create.addEventListener('click', context.createEntry);
    actions.append(create);
  }
  const toggle = picker.firstElementChild;
  if (toggle instanceof HTMLButtonElement) toggle.textContent = 'Link existing entry';
  actions.append(picker);
  return actions;
}

function linkedList(context: SiteContext, linked: OriginMappingView[]): HTMLElement {
  if (linked.length === 0) return paragraph('No entry is linked to this site yet.', 'hint');
  const list = element('ul', 'rows');
  for (const row of linked) {
    const item = element('li', 'row');
    const unlink = createButton('Unlink', 'secondary small');
    unlink.setAttribute('aria-label', `Unlink ${row.entryPath}`);
    unlink.addEventListener('click', () => {
      void changeLink(context, 'passmesh:remove-origin-mapping', row.entryId, unlink);
    });
    const artwork = preferredIcon(row.entryPath, context.images[row.entryId], context.faviconPage);
    const text = element('div', 'grow');
    text.append(paragraph(row.entryPath));
    const state = linkedState(context.catalog, row.entryId);
    if (state !== null) text.append(paragraph(state, 'hint'));
    item.append(artwork, text, unlink);
    list.append(item);
  }
  return list;
}

function linkedState(catalog: CatalogView, entryId: string): string | null {
  const version = visibleEntries(catalog).find((entry) => entry.id === entryId);
  const change = version === undefined ? null : changeOf(version, catalog.changes ?? []);
  return change === null ? null : stateLabel(change);
}

function linkForm(context: SiteContext, linked: OriginMappingView[]): HTMLElement {
  const form = element('div', 'inline-form');
  const toggle = createButton('', 'link-entry');
  setIcon(toggle, 'plus', 'Link an entry');
  const picker = element('div', 'link-picker');
  picker.hidden = true;
  toggle.addEventListener('click', () => {
    picker.hidden = !picker.hidden;
  });
  const select = element('select');
  select.setAttribute('aria-label', 'Entry to link');
  const linkedIds = new Set(linked.map((row) => row.entryId));
  for (const entry of visibleEntries(context.catalog)) {
    if (linkedIds.has(entry.id)) continue;
    const option = element('option', undefined, entry.path);
    option.value = entry.id;
    select.append(option);
  }
  const link = createButton('Link to this site');
  link.disabled = select.options.length === 0;
  link.addEventListener('click', () => {
    void changeLink(context, 'passmesh:set-origin-mapping', select.value, link);
  });
  picker.append(select, link);
  form.append(toggle, picker);
  return form;
}

async function changeLink(
  context: SiteContext,
  type: string,
  entryId: string,
  button: HTMLButtonElement,
): Promise<void> {
  button.disabled = true;
  if (await sendOk({ type, origin: context.origin, entryId })) {
    const notice = type === 'passmesh:set-origin-mapping' ? await saveSiteIcon(context, entryId) : '';
    await renderSiteTab(
      context.panel,
      context.catalog,
      context.origin,
      context.faviconPage,
      notice,
      context.createEntry,
    );
    return;
  }
  button.disabled = false;
  context.status.textContent = 'Could not change the link. Sync and try again.';
}

/** Saves the site's cached favicon as a newly linked entry's icon unless it already has one. */
async function saveSiteIcon(context: SiteContext, entryId: string): Promise<string> {
  // Icons are kept for entries of the catalog only, so a pending new entry gets none yet.
  if (context.faviconPage === null || !context.catalog.some((entry) => entry.id === entryId)) return '';
  try {
    // Re-read so a custom icon is never overwritten, even if the earlier load failed.
    if ((await loadEntryIcons())[entryId]) return '';
    await saveEntryIcon(entryId, await cachedFavicon(context.faviconPage));
    return '';
  } catch {
    return 'Linked, but could not save the site icon.';
  }
}
