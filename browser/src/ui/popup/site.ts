// "This site" tab: the entries linked to the active tab's exact HTTPS origin.
// A link is required before the site can request a fill.

import { changeOf } from '../../shared/pending.js';
import { type CatalogView, loadMappings, type OriginMappingView, sendOk, visibleEntries } from '../api.js';
import { stateLabel } from '../change-text.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { type EntryIcons, loadEntryIcons, saveEntryIcon } from '../entry-icons.js';
import { setIcon } from '../icons.js';
import { cachedFavicon, preferredIcon, siteIcon } from './site-icon.js';

export type SiteView = {
  panel: HTMLElement;
  catalog: CatalogView | null;
  origin: string | null;
  faviconPage: string | null;
  createEntry: () => void;
};
type SiteContext = SiteView & {
  catalog: CatalogView;
  origin: string;
  images: EntryIcons;
  status: HTMLParagraphElement;
};

export async function renderSiteTab(view: SiteView, notice = ''): Promise<void> {
  const { panel, catalog, origin, faviconPage } = view;
  if (origin === null) {
    panel.replaceChildren(paragraph('passmesh fills logins only on HTTPS sites.', 'hint'));
    return;
  }
  const site = element('section', 'site-card');
  const hostname = new URL(origin).hostname;
  site.append(siteIcon(hostname, faviconPage), paragraph(hostname, 'heading-sm'), paragraph(origin, 'hint'));
  panel.replaceChildren(site);
  if (catalog === null) {
    panel.append(paragraph('Sync to see and link entries for this site.', 'hint'));
    return;
  }
  const [mappings, images] = await Promise.all([
    loadMappings(visibleEntries(catalog)),
    loadEntryIcons().catch(() => null),
  ]);
  // Another view may have replaced this one while it was loading.
  if (!site.isConnected) return;
  if (mappings === null) {
    panel.append(paragraph('Could not load the entries linked to this site.', 'result'));
    return;
  }
  const context: SiteContext = { ...view, catalog, origin, images: images ?? {}, status: statusLine() };
  context.status.textContent = images === null ? 'Could not load saved entry icons.' : notice;
  const linked = mappings.filter((row) => row.origin === origin);
  // The heading shows the single linked entry's saved icon when it has one.
  const saved = linked.length === 1 ? context.images[linked[0]?.entryId ?? ''] : undefined;
  if (saved) site.firstElementChild?.replaceWith(siteIcon(hostname, faviconPage, saved));
  panel.append(
    paragraph(`Linked entries · ${linked.length}`, 'section-label'),
    linkedList(context, linked),
    siteActions(context, linked),
    context.status,
    paragraph('To fill, click the passmesh icon in a login field on this site.', 'hint'),
  );
}

function siteActions(context: SiteContext, linked: OriginMappingView[]): HTMLElement {
  const picker = linkForm(context, linked);
  if (context.catalog.access !== 'write') return picker;
  const actions = element('div', 'site-actions');
  const create = createButton('+ Create entry', 'primary');
  create.addEventListener('click', context.createEntry);
  actions.append(create);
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
    // The user may have left for another view meanwhile.
    if (context.status.isConnected) await renderSiteTab(context, notice);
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
