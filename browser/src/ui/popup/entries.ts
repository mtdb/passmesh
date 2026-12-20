// "All entries" tab: searchable entry names, and a detail view where each
// field is revealed or copied only after an explicit request.

import { type CatalogEntryView, type CatalogView, isRecord, send, sendOk, sessionState } from '../api.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { loadEntryIcons } from '../entry-icons.js';
import { entryIcon, icon, setIcon } from '../icons.js';
import { announceSessionChange, authorizeSecret, SESSION_CHANGED, unlockSession } from '../unlock.js';
import { iconSettings } from './icon-settings.js';

const ONE_TIME_REVEAL_MS = 15_000;
const MAX_REVEAL_MS = 15 * 60_000;

export function renderEntriesTab(panel: HTMLElement, catalog: CatalogView | null): void {
  panel.replaceChildren();
  if (catalog === null) {
    panel.append(paragraph('Sync to load your entries.', 'hint'));
    return;
  }
  if (catalog.length === 0 && catalog.access !== 'write') {
    panel.append(paragraph('No entries are available to this device.', 'hint'));
    return;
  }
  if (catalog.access === 'write') {
    const create = createButton('New entry', 'primary');
    create.addEventListener('click', () => renderCreateEditor(panel, catalog));
    panel.append(create);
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
  void send({ type: 'passmesh:proposal-state' })
    .then((result) => {
      if (!isRecord(result) || !Array.isArray(result.pending)) return;
      if (result.notApplied === true) panel.prepend(paragraph('A change was not applied. Edit again.', 'hint'));
      if (result.outcomeUnknown === true)
        panel.prepend(
          paragraph('The master processed a change, but its outcome is no longer available. Check the entry.', 'hint'),
        );
      const paths = new Set(
        result.pending.flatMap((item) =>
          isRecord(item) && typeof item.path === 'string' && ['create', 'update', 'delete'].includes(String(item.op))
            ? [item.path]
            : [],
        ),
      );
      for (const item of list.querySelectorAll<HTMLLIElement>('li')) {
        if (paths.has(item.dataset.entryPath ?? '')) item.append(paragraph('Waiting for master', 'hint'));
      }
      for (const pending of result.pending) {
        if (!isRecord(pending) || pending.op !== 'create' || typeof pending.path !== 'string') continue;
        if (catalog.some((entry) => entry.path === pending.path)) continue;
        const item = element('li', 'row');
        item.dataset.entryPath = pending.path.toLowerCase();
        item.append(paragraph(pending.path, 'grow'), paragraph('Waiting for master', 'hint'));
        list.append(item);
      }
    })
    .catch(() => undefined);
  void loadEntryIcons()
    .then((images) => {
      for (const tile of list.querySelectorAll<HTMLElement>('[data-icon-entry]')) {
        const image = images[tile.dataset.iconEntry ?? ''];
        if (image) tile.replaceWith(entryIcon(tile.dataset.iconPath ?? '', image));
      }
    })
    .catch(() => {
      panel.append(paragraph('Could not load saved entry icons.', 'error'));
    });
  search.focus();
}

function renderCreateEditor(
  panel: HTMLElement,
  catalog: CatalogView,
  onCreated?: (entryId: string) => Promise<boolean>,
): void {
  renderEntryEditor(panel, catalog, null, [{ name: 'password', value: '' }], onCreated);
}

export function renderSiteEntryEditor(
  panel: HTMLElement,
  catalog: CatalogView,
  onCreated: (entryId: string) => Promise<boolean>,
): void {
  renderCreateEditor(panel, catalog, onCreated);
}

function renderEntryEditor(
  panel: HTMLElement,
  catalog: CatalogView,
  existing: CatalogEntryView | null,
  initial: Array<{ name: string; value: string }>,
  onCreated?: (entryId: string) => Promise<boolean>,
): void {
  const back = createButton('Cancel', 'secondary');
  const rows = element('div', 'fields');
  const heading = paragraph(existing === null ? 'New entry' : `Edit ${existing.path}`, 'heading-sm');
  const path = element('input');
  path.autocomplete = 'off';
  path.spellcheck = false;
  path.placeholder = 'path/name';
  path.setAttribute('aria-label', 'Entry path');
  path.value = existing?.path ?? '';
  path.readOnly = existing !== null;
  const fieldInputs: Array<{ name: HTMLInputElement; value: HTMLInputElement; row: HTMLElement }> = [];
  const addField = (field = { name: '', value: '' }): void => {
    const row = element('div', 'field-row');
    const name = element('input');
    name.value = field.name;
    name.autocomplete = 'off';
    name.spellcheck = false;
    name.setAttribute('aria-label', 'Field name');
    const value = element('input');
    value.type = 'password';
    value.value = field.value;
    value.autocomplete = 'off';
    value.spellcheck = false;
    value.setAttribute('aria-label', 'Field value');
    const remove = createButton('Remove field', 'secondary');
    remove.addEventListener('click', () => {
      value.value = '';
      fieldInputs.splice(
        fieldInputs.findIndex((item) => item.row === row),
        1,
      );
      row.remove();
    });
    row.append(name, value, remove);
    rows.append(row);
    fieldInputs.push({ name, value, row });
  };
  for (const field of initial) addField(field);
  const add = createButton('Add field', 'secondary');
  add.addEventListener('click', () => addField());
  const passphrase = element('input');
  passphrase.type = 'password';
  passphrase.autocomplete = 'off';
  passphrase.spellcheck = false;
  passphrase.placeholder = 'Only needed when the secret key is locked';
  passphrase.setAttribute('aria-label', 'Secret key passphrase');
  const status = statusLine();
  const save = createButton(existing === null ? 'Save and send to master' : 'Save changes', 'primary');
  back.addEventListener('click', () => {
    if (fieldInputs.some((field) => field.value.value !== '') && !window.confirm('Discard these changes?')) return;
    for (const field of fieldInputs) field.value.value = '';
    renderEntriesTab(panel, catalog);
  });
  save.addEventListener('click', () => {
    save.disabled = true;
    const fields = fieldInputs.map((field) => ({ name: field.name.value, value: field.value.value }));
    void send({
      type: existing === null ? 'passmesh:propose-create' : 'passmesh:propose-update',
      ...(existing === null ? { path: path.value } : { entryId: existing.id }),
      fields,
      ...(passphrase.value ? { passphrase: passphrase.value } : {}),
    })
      .then(async (result) => {
        if (isRecord(result) && result.ok === true) {
          const entryId = typeof result.entryId === 'string' ? result.entryId : null;
          for (const field of fieldInputs) field.value.value = '';
          passphrase.value = '';
          status.textContent = onCreated && entryId !== null ? 'Saving the site link…' : 'Waiting for master.';
          save.hidden = true;
          if (existing === null && entryId !== null && onCreated) {
            const linked = await onCreated(entryId).catch(() => false);
            status.textContent = linked
              ? 'Waiting for master. This entry will be linked to this site after publication.'
              : 'Waiting for master. The site link could not be saved; link the entry after publication.';
          }
        } else {
          status.textContent = 'Could not send this change. Check write access and try again.';
          save.disabled = false;
        }
      })
      .catch(() => {
        status.textContent = 'Could not send this change. Check your connection and try again.';
        save.disabled = false;
      });
  });
  panel.replaceChildren(back, heading, path, rows, add, passphrase, save, status);
}

function entryItem(panel: HTMLElement, catalog: CatalogView, entry: CatalogEntryView): HTMLLIElement {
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
  open.addEventListener('click', () => renderEntryDetail(panel, catalog, entry));
  item.append(open);
  return item;
}

function renderEntryDetail(panel: HTMLElement, catalog: CatalogView, entry: CatalogEntryView): void {
  const back = createButton('', 'link');
  setIcon(back, 'left', 'All entries');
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
  const tile = entryIcon(entry.path);
  title.append(tile, labels);
  const updateIcon = (image: string | null): void => {
    const replacement = entryIcon(entry.path, image ?? undefined);
    title.firstElementChild?.replaceWith(replacement);
  };
  void loadEntryIcons()
    .then((images) => {
      if (title.firstElementChild === tile && images[entry.id]) updateIcon(images[entry.id] ?? null);
    })
    .catch(() => {
      status.textContent = 'Could not load the saved entry icon.';
    });
  const action = createButton('', 'primary detail-unlock');
  mountDetailAction(panel, fields, action, unlockHost);
  const details = [back, title, fields, action, unlockHost, status, iconSettings(entry, catalog, updateIcon)];
  if (catalog.access === 'write') {
    const edit = createButton('Edit entry', 'secondary');
    edit.addEventListener('click', () => {
      edit.disabled = true;
      void loadEditableEntry(entry.id).then((loaded) => {
        edit.disabled = false;
        if (loaded === null) {
          const passphrase = element('input');
          passphrase.type = 'password';
          passphrase.autocomplete = 'off';
          passphrase.spellcheck = false;
          passphrase.setAttribute('aria-label', 'Secret key passphrase');
          const unlock = createButton('Unlock and edit', 'secondary');
          unlock.addEventListener('click', () => {
            unlock.disabled = true;
            void loadEditableEntry(entry.id, passphrase.value).then((fields) => {
              passphrase.value = '';
              if (fields) renderEntryEditor(panel, catalog, entry, fields);
              else {
                status.textContent = 'Could not unlock this entry. Check the passphrase and try again.';
                unlock.disabled = false;
              }
            });
          });
          details.splice(2, 0, passphrase, unlock);
          panel.replaceChildren(...details);
          return;
        }
        renderEntryEditor(panel, catalog, entry, loaded);
      });
    });
    details.push(edit);
    const remove = createButton('Delete entry', 'secondary');
    remove.addEventListener('click', () => {
      if (!window.confirm(`Delete ${entry.path}? The master must approve this change.`)) return;
      void (async () => {
        remove.disabled = true;
        const grant = await authorizeSecret(unlockHost, 'delete this entry');
        if (grant === null) {
          remove.disabled = false;
          return;
        }
        const result = await send({
          type: 'passmesh:propose-delete',
          entryId: entry.id,
          ...(grant.passphrase === null ? {} : { passphrase: grant.passphrase }),
        }).catch(() => null);
        if (grant.passphrase !== null) announceSessionChange();
        if (isRecord(result) && result.ok === true) {
          status.textContent = 'Delete is waiting for the master.';
          remove.hidden = true;
        } else {
          status.textContent = 'Could not send this delete. Check write access and try again.';
          remove.disabled = false;
        }
      })();
    });
    details.push(remove);
  }
  panel.replaceChildren(...details);
}

async function loadEditableEntry(
  entryId: string,
  passphrase: string | null = null,
): Promise<Array<{ name: string; value: string }> | null> {
  const first = await send({ type: 'passmesh:read-entry-for-edit', entryId, passphrase }).catch(() => null);
  if (isRecord(first) && first.ok === true && Array.isArray(first.fields))
    return first.fields
      .filter(isRecord)
      .filter((field) => typeof field.name === 'string' && typeof field.value === 'string') as Array<{
      name: string;
      value: string;
    }>;
  return null;
}

function mountDetailAction(
  panel: HTMLElement,
  fields: HTMLElement,
  action: HTMLButtonElement,
  unlockHost: HTMLElement,
): void {
  const refresh = (): Promise<void> => refreshDetailAction(panel, fields, action, unlockHost);
  const onSessionChange = (): void => {
    if (!panel.contains(action)) document.removeEventListener(SESSION_CHANGED, onSessionChange);
    else void refresh();
  };
  document.addEventListener(SESSION_CHANGED, onSessionChange);
  void refresh();
}

async function refreshDetailAction(
  panel: HTMLElement,
  fields: HTMLElement,
  action: HTMLButtonElement,
  unlockHost: HTMLElement,
): Promise<void> {
  const session = await sessionState();
  if (!panel.contains(action)) return;
  const unlocked = session?.unlocked === true && session.timeoutMs !== 0;
  const oneTime = session?.timeoutMs === 0;
  fields.classList.toggle('locked-fields', !unlocked && !oneTime);
  setIcon(action, unlocked ? 'lock' : 'open', unlocked ? 'Lock now' : 'Unlock to view or copy');
  action.className = unlocked ? 'secondary detail-unlock detail-lock' : 'primary detail-unlock';
  action.hidden = oneTime;
  action.onclick = () => {
    void (unlocked ? sendOk({ type: 'passmesh:lock' }).then(() => announceSessionChange()) : unlockSession(unlockHost));
  };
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
  const reveal = createButton('', 'secondary small field-action');
  setIcon(reveal, 'eye');
  reveal.setAttribute('aria-label', `Reveal ${name}`);
  reveal.title = `Reveal ${name}`;
  const copy = createButton('', 'secondary small field-action');
  setIcon(copy, 'copy');
  const locked = icon('lock');
  locked.classList.add('field-lock');
  copy.setAttribute('aria-label', `Copy ${name}`);
  copy.title = `Copy ${name}`;
  const controls = { value, reveal, copy };
  reveal.addEventListener('click', () => {
    void toggleReveal(context, name, controls);
  });
  copy.addEventListener('click', () => {
    void copyField(context, name);
  });
  row.append(paragraph(name, 'field-name'), value, reveal, copy, locked);
  return row;
}

async function copyField(context: FieldContext, name: string): Promise<void> {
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
  try {
    // Not cleared later: the browser cannot guarantee clearing the clipboard.
    await navigator.clipboard.writeText(response.value);
  } catch {
    context.status.textContent = 'Could not copy to the clipboard.';
    return;
  }
  context.status.textContent = `Copied ${name}.`;
}

async function toggleReveal(context: FieldContext, name: string, controls: FieldControls): Promise<void> {
  const { value, reveal } = controls;
  if (value.value) {
    value.type = value.type === 'password' ? 'text' : 'password';
    setIcon(reveal, value.type === 'password' ? 'eye' : 'hide');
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
  setIcon(controls.reveal, 'hide');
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
  setIcon(controls.reveal, 'eye');
  controls.reveal.setAttribute(
    'aria-label',
    `Reveal ${controls.value.getAttribute('aria-label')?.replace(/ value$/, '') ?? 'field'}`,
  );
  setIcon(controls.copy, 'copy');
}

/** Clears every revealed value under `root`, for lock, sync and timeout changes. */
export function clearRevealedValues(root: HTMLElement): void {
  for (const row of root.querySelectorAll<HTMLElement>('.field-row')) {
    const value = row.querySelector('input');
    const [reveal, copy] = row.querySelectorAll('button');
    if (value && reveal && copy) hideValue({ value, reveal, copy });
  }
}
