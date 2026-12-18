// Settings section listing every exact-origin link, with a form to add one
// for any HTTPS origin. Links are local to this browser.

import { type CatalogEntryView, loadMappings, type OriginMappingView, send } from '../api.js';
import { createButton, element, exactHttpsOrigin, labeledInput, paragraph, statusLine } from '../dom.js';

type Sites = { section: HTMLElement; body: HTMLElement; catalog: CatalogEntryView[]; status: HTMLParagraphElement };

export function sitesSection(catalog: CatalogEntryView[] | null): HTMLElement {
  const section = element('section', 'card');
  section.append(paragraph('LINKED SITES', 'eyebrow'));
  if (catalog === null) {
    section.append(paragraph('Sync the catalog to manage linked sites.', 'hint'));
    return section;
  }
  const sites: Sites = { section, body: element('div'), catalog, status: statusLine() };
  section.append(sites.body, addForm(sites), sites.status);
  void refreshList(sites);
  return section;
}

async function refreshList(sites: Sites): Promise<void> {
  const rows = await loadMappings(sites.catalog);
  if (rows === null) {
    sites.body.replaceChildren(paragraph('Could not load linked sites.', 'result'));
    return;
  }
  if (rows.length === 0) {
    sites.body.replaceChildren(paragraph('No site is linked yet.', 'hint'));
    return;
  }
  const list = element('ul', 'rows');
  for (const row of rows) list.append(mappingRow(sites, row));
  sites.body.replaceChildren(list);
}

function mappingRow(sites: Sites, row: OriginMappingView): HTMLLIElement {
  const item = element('li', 'row');
  const text = element('div', 'grow');
  text.append(paragraph(row.origin, 'origin'), paragraph(row.entryPath, 'hint'));
  const remove = createButton('Remove', 'secondary small');
  remove.setAttribute('aria-label', `Remove link from ${row.origin} to ${row.entryPath}`);
  remove.addEventListener('click', () => {
    void change(sites, { type: 'passmesh:remove-origin-mapping', origin: row.origin, entryId: row.entryId }, '');
  });
  item.append(text, remove);
  return item;
}

function addForm(sites: Sites): HTMLElement {
  const form = element('div', 'fields');
  const origin = labeledInput(form, 'Exact HTTPS origin', 'url');
  origin.placeholder = 'https://example.com';
  const entry = element('select');
  entry.setAttribute('aria-label', 'Entry for this origin');
  for (const item of sites.catalog) {
    const option = element('option', undefined, item.path);
    option.value = item.id;
    entry.append(option);
  }
  const hint = paragraph('', 'hint');
  origin.addEventListener('input', () => {
    const parsed = exactHttpsOrigin(origin.value);
    hint.textContent =
      parsed === null ? 'Enter an HTTPS origin without a path, query, fragment or credentials.' : `Links to ${parsed}`;
  });
  const link = createButton('Link entry to this origin');
  link.addEventListener('click', () => {
    void addLink(sites, origin.value, entry.value);
  });
  form.append(entry, hint, link);
  return form;
}

async function addLink(sites: Sites, originText: string, entryId: string): Promise<void> {
  const origin = exactHttpsOrigin(originText);
  const entry = sites.catalog.find((item) => item.id === entryId);
  if (origin === null || entry === undefined) {
    sites.status.textContent = 'Choose a valid HTTPS origin and entry.';
    return;
  }
  await change(sites, { type: 'passmesh:set-origin-mapping', origin, entryId }, `Linked ${entry.path} to ${origin}.`);
}

async function change(sites: Sites, message: Record<string, unknown>, success: string): Promise<void> {
  const result = (await send(message).catch(() => null)) as { ok?: unknown } | null;
  if (result?.ok !== true) {
    sites.status.textContent = 'Could not change this link. Sync and try again.';
    return;
  }
  sites.status.textContent = success || 'Link removed.';
  await refreshList(sites);
}
