// "All entries" tab: searchable entry names, and a detail view where each
// field is revealed or copied only after an explicit request.

import { type CatalogEntryView, isRecord, send, sendOk, sessionState } from '../api.js';
import { createButton, element, flashLabel, paragraph, statusLine } from '../dom.js';
import { announceSessionChange, authorizeSecret, SESSION_CHANGED, unlockSession } from '../unlock.js';

const ONE_TIME_REVEAL_MS = 15_000;
const MAX_REVEAL_MS = 15 * 60_000;

export function renderEntriesTab(panel: HTMLElement, catalog: CatalogEntryView[] | null): void {
  panel.replaceChildren();
  if (catalog === null) {
    panel.append(paragraph('Sync to load your entries.', 'hint'));
    return;
  }
  if (catalog.length === 0) {
    panel.append(paragraph('No entries are available to this device.', 'hint'));
    return;
  }
  const search = element('input');
  search.type = 'search';
  search.placeholder = 'Search entries';
  search.setAttribute('aria-label', 'Search entries by name');
  const list = element('ul', 'rows entry-list');
  for (const entry of catalog) list.append(entryItem(panel, catalog, entry));
  search.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    for (const item of list.querySelectorAll<HTMLLIElement>('li'))
      item.hidden = !item.dataset.entryPath?.includes(query);
  });
  panel.append(search, list);
  search.focus();
}

function entryItem(panel: HTMLElement, catalog: CatalogEntryView[], entry: CatalogEntryView): HTMLLIElement {
  const item = element('li');
  item.dataset.entryPath = entry.path.toLowerCase();
  const open = createButton('', 'choice entry-choice');
  open.setAttribute('aria-label', entry.path);
  const parts = entry.path.split('/');
  const name = parts.pop() ?? entry.path;
  const icon = element('span', 'entry-icon', '◇');
  const label = element('span', 'entry-label');
  if (parts.length) label.append(element('span', 'entry-path', `${parts.join('/')}/`));
  label.append(element('strong', undefined, name));
  open.append(icon, label, element('span', 'entry-chevron', '›'));
  open.addEventListener('click', () => renderEntryDetail(panel, catalog, entry));
  item.append(open);
  return item;
}

function renderEntryDetail(panel: HTMLElement, catalog: CatalogEntryView[], entry: CatalogEntryView): void {
  const back = createButton('‹ All entries', 'link');
  back.setAttribute('aria-label', 'Back to all entries');
  back.addEventListener('click', () => renderEntriesTab(panel, catalog));
  const unlockHost = element('div');
  unlockHost.hidden = true;
  const status = statusLine();
  const fields = element('div', 'field-rows');
  const context = { entryId: entry.id, unlockHost, status };
  for (const name of entry.fields) fields.append(fieldRow(context, name));
  if (entry.fields.length === 0) fields.append(paragraph('This entry has no fields.', 'hint'));
  const title = element('div', 'detail-title');
  const name = entry.path.split('/').pop() ?? entry.path;
  const labels = element('div');
  labels.append(paragraph(name.charAt(0).toUpperCase() + name.slice(1), 'heading-sm'), paragraph(entry.path, 'hint'));
  title.append(element('span', 'detail-icon', '◇'), labels);
  const action = createButton('🔒  Unlock to view or copy', 'primary detail-unlock');
  const refresh = async (): Promise<void> => {
    const session = await sessionState();
    if (!panel.contains(action)) return;
    const unlocked = session?.unlocked === true && session.timeoutMs !== 0;
    const oneTime = session?.timeoutMs === 0;
    fields.classList.toggle('locked-fields', !unlocked && !oneTime);
    action.textContent = unlocked ? '🔒  Lock now' : '🔒  Unlock to view or copy';
    action.className = unlocked ? 'secondary detail-unlock detail-lock' : 'primary detail-unlock';
    action.hidden = oneTime;
    action.onclick = () => {
      void (unlocked
        ? sendOk({ type: 'passmesh:lock' }).then(() => announceSessionChange())
        : unlockSession(unlockHost));
    };
  };
  const onSessionChange = (): void => {
    if (!panel.contains(action)) document.removeEventListener(SESSION_CHANGED, onSessionChange);
    else void refresh();
  };
  document.addEventListener(SESSION_CHANGED, onSessionChange);
  panel.replaceChildren(back, title, fields, action, unlockHost, status);
  void refresh();
}

type FieldContext = { entryId: string; unlockHost: HTMLElement; status: HTMLParagraphElement };
type FieldControls = { value: HTMLInputElement; reveal: HTMLButtonElement; copy: HTMLButtonElement };

function fieldRow(context: FieldContext, name: string): HTMLDivElement {
  const row = element('div', 'field-row');
  const value = element('input');
  value.type = 'password';
  value.placeholder = '••••••••••';
  value.readOnly = true;
  value.disabled = true;
  value.setAttribute('aria-label', `${name} value`);
  const reveal = createButton('◉', 'secondary small field-action');
  reveal.setAttribute('aria-label', `Reveal ${name}`);
  reveal.title = `Reveal ${name}`;
  const copy = createButton('▢', 'secondary small field-action');
  copy.setAttribute('aria-label', `Copy ${name}`);
  copy.title = `Copy ${name}`;
  const controls = { value, reveal, copy };
  reveal.addEventListener('click', () => {
    void toggleReveal(context, name, controls);
  });
  copy.addEventListener('click', () => {
    void copyField(context, name, copy);
  });
  row.append(paragraph(name, 'field-name'), value, reveal, copy);
  return row;
}

async function copyField(context: FieldContext, name: string, copy: HTMLButtonElement): Promise<void> {
  const grant = await authorizeSecret(context.unlockHost, 'copy this field');
  if (grant === null) return;
  const response = await send({
    type: 'passmesh:read-field',
    entryId: context.entryId,
    fieldName: name,
    passphrase: grant.passphrase,
  }).catch(() => null);
  if (!isRecord(response) || response.name !== name || typeof response.value !== 'string') {
    context.status.textContent = 'Could not copy this field. Check the passphrase or sync again.';
    return;
  }
  if (grant.passphrase !== null) announceSessionChange();
  await navigator.clipboard.writeText(response.value);
  flashLabel(copy, 'Copied', '▢');
}

async function toggleReveal(context: FieldContext, name: string, controls: FieldControls): Promise<void> {
  const { value, reveal } = controls;
  if (value.value) {
    value.type = value.type === 'password' ? 'text' : 'password';
    reveal.textContent = value.type === 'password' ? '◉' : '◉̸';
    reveal.setAttribute('aria-label', `${value.type === 'password' ? 'Reveal' : 'Hide'} ${name}`);
    return;
  }
  reveal.disabled = true;
  try {
    await revealField(context, name, controls);
  } finally {
    reveal.disabled = false;
  }
}

async function revealField(context: FieldContext, name: string, controls: FieldControls): Promise<void> {
  context.status.textContent = '';
  const grant = await authorizeSecret(context.unlockHost, 'reveal this field');
  if (grant === null) return;
  const response = await send({
    type: 'passmesh:read-field',
    entryId: context.entryId,
    fieldName: name,
    passphrase: grant.passphrase,
  }).catch(() => null);
  if (!isRecord(response) || response.name !== name || typeof response.value !== 'string') {
    context.status.textContent = 'Could not reveal this field. Check the passphrase or sync again.';
    return;
  }
  // A passphrase sent with the read also unlocks a timed session.
  if (grant.passphrase !== null) announceSessionChange();
  const lifetime = await revealLifetime();
  if (lifetime === 0) {
    context.status.textContent = 'The secret key session expired. Unlock again and retry.';
    return;
  }
  showValue(controls, response.value, lifetime);
}

async function revealLifetime(): Promise<number> {
  const session = await sessionState();
  if (session === null) return 0;
  const expiresAt = session.timeoutMs === 0 ? Date.now() + ONE_TIME_REVEAL_MS : session.expiresAt;
  return Math.min(MAX_REVEAL_MS, Math.max(0, expiresAt - Date.now()));
}

function showValue(controls: FieldControls, text: string, lifetime: number): void {
  controls.value.value = text;
  controls.value.disabled = false;
  controls.value.type = 'text';
  controls.reveal.textContent = '◉̸';
  controls.reveal.setAttribute(
    'aria-label',
    `Hide ${controls.value.getAttribute('aria-label')?.replace(/ value$/, '') ?? 'field'}`,
  );
  controls.copy.disabled = false;
  window.setTimeout(() => hideValue(controls), lifetime);
}

function hideValue(controls: FieldControls): void {
  controls.value.value = '';
  controls.value.disabled = true;
  controls.value.type = 'password';
  controls.reveal.textContent = '◉';
  controls.reveal.setAttribute(
    'aria-label',
    `Reveal ${controls.value.getAttribute('aria-label')?.replace(/ value$/, '') ?? 'field'}`,
  );
  controls.copy.textContent = '▢';
}

/** Clears every revealed value under `root`, for lock, sync and timeout changes. */
export function clearRevealedValues(root: HTMLElement): void {
  for (const row of root.querySelectorAll<HTMLElement>('.field-row')) {
    const value = row.querySelector('input');
    const [reveal, copy] = row.querySelectorAll('button');
    if (value && reveal && copy) hideValue({ value, reveal, copy });
  }
}
