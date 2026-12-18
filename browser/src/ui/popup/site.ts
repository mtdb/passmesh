// "This site" tab: the entries linked to the active tab's exact HTTPS origin.
// A link is required before the site can request a fill.

import { type CatalogEntryView, loadMappings, type OriginMappingView, send } from '../api.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { type EntryIcons, loadEntryIcons } from '../entry-icons.js';
import { entryIcon, setIcon } from '../icons.js';
import { siteIcon } from './site-icon.js';

type SiteContext = {
  panel: HTMLElement;
  catalog: CatalogEntryView[];
  origin: string;
  faviconPage: string | null;
  status: HTMLParagraphElement;
};

export async function renderSiteTab(
  panel: HTMLElement,
  catalog: CatalogEntryView[] | null,
  origin: string | null,
  faviconPage: string | null = null,
): Promise<void> {
  panel.replaceChildren();
  if (origin === null) {
    panel.append(paragraph('passmesh fills logins only on HTTPS sites.', 'hint'));
    return;
  }
  const site = element('section', 'site-card');
  const hostname = new URL(origin).hostname;
  const tile = siteIcon(hostname, faviconPage);
  site.append(tile, paragraph(hostname, 'heading-sm'), paragraph(origin, 'hint'));
  if (catalog === null) {
    panel.append(site, paragraph('Sync to see and link entries for this site.', 'hint'));
    return;
  }
  const mappings = await loadMappings(catalog);
  if (mappings === null) {
    panel.append(paragraph('Could not load the entries linked to this site.', 'result'));
    return;
  }
  const context = { panel, catalog, origin, faviconPage, status: statusLine() };
  const linked = mappings.filter((row) => row.origin === origin);
  const linkedHeading = paragraph(`Linked entries · ${linked.length}`, 'section-label');
  let images: EntryIcons = {};
  try {
    images = await loadEntryIcons();
  } catch {
    context.status.textContent = 'Could not load saved entry icons.';
  }
  if (linked.length === 1 && linked[0]) {
    const artwork = entryIcon(linked[0].entryPath, images[linked[0].entryId]);
    artwork.classList.add('site-icon');
    tile.replaceWith(artwork);
  }
  panel.append(site, linkedHeading, linkedList(context, linked, images), linkForm(context, linked), context.status);
  panel.append(paragraph('To fill, click the passmesh icon in a login field on this site.', 'hint'));
}

function linkedList(context: SiteContext, linked: OriginMappingView[], images: EntryIcons): HTMLElement {
  if (linked.length === 0) return paragraph('No entry is linked to this site yet.', 'hint');
  const list = element('ul', 'rows');
  for (const row of linked) {
    const item = element('li', 'row');
    const unlink = createButton('Unlink', 'secondary small');
    unlink.setAttribute('aria-label', `Unlink ${row.entryPath}`);
    unlink.addEventListener('click', () => {
      void changeLink(context, 'passmesh:remove-origin-mapping', row.entryId, unlink);
    });
    item.append(entryIcon(row.entryPath, images[row.entryId]), paragraph(row.entryPath, 'grow'), unlink);
    list.append(item);
  }
  return list;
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
  for (const entry of context.catalog) {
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
  const result = (await send({ type, origin: context.origin, entryId }).catch(() => null)) as { ok?: unknown } | null;
  if (result?.ok === true) {
    await renderSiteTab(context.panel, context.catalog, context.origin, context.faviconPage);
    return;
  }
  button.disabled = false;
  context.status.textContent = 'Could not change the link. Sync and try again.';
}
