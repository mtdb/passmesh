import { type CatalogEntryView, loadMappings } from '../api.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { fetchSiteIcon, prepareIcon, saveEntryIcon } from '../entry-icons.js';

export function iconSettings(
  entry: CatalogEntryView,
  catalog: CatalogEntryView[],
  update: (image: string | null) => void,
): HTMLElement {
  const details = element('details', 'icon-settings');
  details.append(element('summary', undefined, 'Change entry icon'));
  const status = statusLine('error');
  const input = element('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp,image/x-icon,image/vnd.microsoft.icon';
  input.setAttribute('aria-label', 'Choose icon image');
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void apply(entry.id, () => prepareIcon(file), update, status);
    input.value = '';
  });
  const reset = createButton('Use generated icon', 'secondary small');
  reset.addEventListener('click', () => void apply(entry.id, async () => null, update, status));
  const siteHost = element('div');
  details.append(paragraph('Choose a small PNG, JPEG, WebP or ICO image.', 'hint'), input, siteHost, reset, status);
  details.addEventListener('toggle', () => {
    if (details.open && !siteHost.hasChildNodes()) void addSites(siteHost, entry, catalog, update, status);
  });
  return details;
}

async function addSites(
  host: HTMLElement,
  entry: CatalogEntryView,
  catalog: CatalogEntryView[],
  update: (image: string | null) => void,
  status: HTMLParagraphElement,
): Promise<void> {
  const mappings = await loadMappings(catalog);
  if (mappings === null) {
    status.textContent = 'Could not load linked sites.';
    return;
  }
  const origins = mappings.filter((row) => row.entryId === entry.id).map((row) => row.origin);
  if (origins.length === 0) {
    host.append(paragraph('Link a site to import its icon.', 'hint'));
    return;
  }
  const select = element('select');
  select.setAttribute('aria-label', 'Linked site for icon');
  for (const origin of origins) select.append(element('option', undefined, origin));
  const button = createButton('Import site icon', 'secondary small');
  button.addEventListener('click', () => {
    void apply(entry.id, () => fetchSiteIcon(select.value, entry.id), update, status);
  });
  host.append(
    paragraph('Importing contacts the selected site and saves its icon on this device.', 'hint'),
    select,
    button,
  );
}

async function apply(
  id: string,
  create: () => Promise<string | null>,
  update: (image: string | null) => void,
  status: HTMLParagraphElement,
): Promise<void> {
  status.textContent = '';
  try {
    const image = await create();
    await saveEntryIcon(id, image);
    update(image);
  } catch {
    status.textContent = 'Could not save this icon. Choose a supported image or try another site.';
  }
}
