// One version of an entry: its fields, the state of a pending change and,
// for a writer, the actions that send a change to the master.

import {
  approvedVersion,
  type ChangeView,
  changeOf,
  type EntryVersion,
  isUnresolved,
  localVersion,
} from '../../shared/pending.js';
import { NOTE_FIELD, storedText, type TextField } from '../../shared/stored-text.js';
import { type CatalogView, isRecord, send, sendOk, sessionState } from '../api.js';
import { noteText, sentText, stateLabel, submitFailureText } from '../change-text.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { loadEntryIcons } from '../entry-icons.js';
import { entryIcon, setIcon } from '../icons.js';
import { announceSessionChange, authorizeSecret, SESSION_CHANGED, unlockSession } from '../unlock.js';
import { renderEntryEditor } from './editor.js';
import { fieldRow } from './field-rows.js';
import { iconSettings } from './icon-settings.js';

export type DetailView = {
  panel: HTMLElement;
  catalog: CatalogView;
  version: EntryVersion;
  /** The list that the entry was opened from. */
  back: { label: string; open: () => void };
  /** Loads the catalog again and shows the entry, after a change to it was sent or its editor closed. */
  reload: (message: string) => void;
};
/** Where a request asks for the passphrase and reports a failure. */
export type Hosts = { unlockHost: HTMLElement; status: HTMLParagraphElement };
/** An approved entry that may be changed, with the hash of the version on screen. */
type ChangeTarget = { id: string; path: string; baseSha256: string };

export function renderEntryDetail(view: DetailView, message = ''): void {
  const { panel, catalog, version } = view;
  const back = createButton('', 'link');
  setIcon(back, 'left', view.back.label);
  back.setAttribute('aria-label', `Back to ${view.back.label.toLowerCase()}`);
  back.addEventListener('click', view.back.open);
  const unlockHost = element('div');
  unlockHost.hidden = true;
  const status = statusLine();
  status.textContent = message;
  const hosts = { unlockHost, status };
  const fields = detailFields(version, hosts);
  const { title, updateIcon } = detailTitle(version, status);
  const action = createButton('', 'primary detail-unlock');
  mountDetailAction(panel, fields, action, unlockHost);
  const change = changeOf(version, catalog.changes ?? []);
  const details: HTMLElement[] = [back, title, ...changeState(view, change), fields, action, unlockHost, status];
  // Icons are kept for the entries of the catalog only.
  if (catalog.some((entry) => entry.id === version.id)) {
    const iconControl = iconSettings(version, catalog, updateIcon);
    details.push(iconControl);
    const target = changeTarget(view, change);
    if (target !== null) {
      iconControl.hidden = true;
      addWriteActions(title, view, target, hosts, iconControl);
    }
  }
  panel.replaceChildren(...details);
}

/** Null if this browser may not change the entry now: it is a reader, or a change is on its way. */
function changeTarget({ catalog, version }: DetailView, change: ChangeView | null): ChangeTarget | null {
  // Without the pending changes nobody can tell whether one is on its way.
  if (catalog.access !== 'write' || catalog.changes === null || change !== null || version.sha256 === null) return null;
  return { id: version.id, path: version.path, baseSha256: version.sha256 };
}

function changeState(view: DetailView, change: ChangeView | null): HTMLElement[] {
  if (change === null) return [];
  const rows = [paragraph(stateLabel(change), 'hint change-state')];
  const note = noteText(change);
  if (note !== null) rows.push(paragraph(note, 'hint'));
  const other = otherVersion(view, change);
  if (other === null) return rows;
  const toggle = createButton(other.local === null ? 'Show approved version' : 'Show your version', 'link change-link');
  // Rendering the other version drops every revealed value of this one.
  toggle.addEventListener('click', () => renderEntryDetail({ ...view, version: other }));
  return [...rows, toggle];
}

/** The approved version beside a pending update, or the reverse. */
function otherVersion({ catalog, version }: DetailView, change: ChangeView): EntryVersion | null {
  if (!isUnresolved(change) || !change.hasLocal) return null;
  if (version.local === null) return localVersion(change);
  const approved = catalog.find((entry) => entry.id === version.id);
  return approved === undefined ? null : approvedVersion(approved);
}

/** The fields in one card and the note, if there is one, in its own card below. */
function detailFields(version: EntryVersion, hosts: Hosts): HTMLElement {
  const values = element('div', 'detail-values');
  const source = version.local === null ? { entryId: version.id } : { proposalId: version.local };
  const card = (names: string[]): HTMLElement => {
    const rows = element('div', 'field-rows');
    rows.append(...names.map((name) => fieldRow({ source, ...hosts }, name)));
    return rows;
  };
  const names = version.fields.filter((name) => name !== NOTE_FIELD);
  if (names.length > 0) values.append(card(names));
  if (version.fields.includes(NOTE_FIELD)) values.append(card([NOTE_FIELD]));
  if (version.fields.length === 0) values.append(paragraph('This entry has no fields.', 'hint'));
  return values;
}

function detailTitle(
  entry: EntryVersion,
  status: HTMLParagraphElement,
): { title: HTMLDivElement; updateIcon: (image: string | null) => void } {
  const title = element('div', 'detail-title');
  const name = entry.path.split('/').pop() ?? entry.path;
  const labels = element('div');
  labels.append(paragraph(name.charAt(0).toUpperCase() + name.slice(1), 'heading-sm'), paragraph(entry.path, 'hint'));
  const tile = entryIcon(entry.path);
  title.append(tile, labels);
  const updateIcon = (image: string | null): void => {
    title.firstElementChild?.replaceWith(entryIcon(entry.path, image ?? undefined));
  };
  void loadEntryIcons()
    .then((images) => {
      if (title.firstElementChild === tile && images[entry.id]) updateIcon(images[entry.id] ?? null);
    })
    .catch(() => {
      status.textContent = 'Could not load the saved entry icon.';
    });
  return { title, updateIcon };
}

function addWriteActions(
  title: HTMLElement,
  view: DetailView,
  target: ChangeTarget,
  hosts: Hosts,
  iconControl: HTMLElement,
): void {
  const menu = element('div', 'detail-menu');
  const toggle = createButton('⋯', 'secondary detail-menu-toggle');
  toggle.setAttribute('aria-label', 'Entry actions');
  toggle.setAttribute('aria-expanded', 'false');
  const items = element('div', 'detail-menu-items');
  items.hidden = true;
  const close = (): void => {
    items.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
  };
  const edit = makeEditButton(view, target, hosts);
  setIcon(edit, 'edit', 'Edit entry');
  edit.addEventListener('click', close);
  const changeIcon = createButton('Change icon', 'secondary');
  setIcon(changeIcon, 'image', 'Change icon');
  changeIcon.addEventListener('click', () => {
    close();
    iconControl.hidden = false;
    iconControl.scrollIntoView({ block: 'nearest' });
    const summary = iconControl.querySelector('summary');
    if (iconControl instanceof HTMLDetailsElement) iconControl.open = true;
    summary?.focus();
  });
  const remove = makeDeleteButton(view, target, hosts);
  setIcon(remove, 'trash', 'Delete entry');
  remove.classList.add('detail-menu-delete');
  for (const item of [edit, changeIcon, remove]) item.classList.add('detail-menu-item');
  remove.addEventListener('click', close);
  items.append(edit, changeIcon, remove);
  toggle.addEventListener('click', () => {
    items.hidden = !items.hidden;
    toggle.setAttribute('aria-expanded', String(!items.hidden));
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !items.hidden) {
      close();
      toggle.focus();
    }
  });
  menu.append(toggle, items);
  title.append(menu);
}

function makeEditButton(view: DetailView, target: ChangeTarget, hosts: Hosts): HTMLButtonElement {
  const edit = createButton('Edit entry', 'secondary');
  edit.addEventListener('click', () => {
    edit.disabled = true;
    void openEditor(view, target, hosts).finally(() => {
      edit.disabled = false;
    });
  });
  return edit;
}

async function openEditor(view: DetailView, target: ChangeTarget, hosts: Hosts): Promise<void> {
  const loaded = await loadText({ entryId: target.id }, hosts);
  if (loaded === null) return;
  // The text can be newer than the version on screen, and then so is its hash.
  const existing = { ...target, baseSha256: loaded.baseSha256 ?? target.baseSha256 };
  renderEntryEditor(view.panel, { existing, text: loaded.text, onClose: () => view.reload('') });
}

/** The text of an approved entry, or of a change of this browser, for the editor. Failures go to `status`. */
export async function loadText(
  source: { entryId: string } | { proposalId: string },
  { unlockHost, status }: Hosts,
): Promise<{ text: string; baseSha256: string | null } | null> {
  status.textContent = '';
  const grant = await authorizeSecret(unlockHost, 'edit this entry');
  if (grant === null) return null;
  const type = 'entryId' in source ? 'passmesh:read-entry-for-edit' : 'passmesh:read-local-for-edit';
  const result = await send({ type, ...source, passphrase: grant.passphrase }).catch(() => null);
  if (grant.passphrase !== null) announceSessionChange();
  // The user may have left for another view meanwhile.
  if (!status.isConnected) return null;
  const loaded = parseLoadedText(result);
  if (typeof loaded !== 'string') return loaded;
  status.textContent = loaded;
  return null;
}

/** The text and its hash, or why there is none. */
function parseLoadedText(result: unknown): { text: string; baseSha256: string | null } | string {
  if (!isRecord(result) || result.ok !== true || !Array.isArray(result.fields))
    return 'Could not load this entry. Check the passphrase and try again.';
  const text = storedText(result.fields.filter(isTextField));
  if (text === null) return 'This entry has a field with a line break, so it cannot be edited as text.';
  return { text, baseSha256: typeof result.baseSha256 === 'string' ? result.baseSha256 : null };
}

function isTextField(field: unknown): field is TextField {
  return isRecord(field) && typeof field.name === 'string' && typeof field.value === 'string';
}

function makeDeleteButton(view: DetailView, target: ChangeTarget, hosts: Hosts): HTMLButtonElement {
  const remove = createButton('Delete entry', 'secondary');
  remove.addEventListener('click', () => {
    if (!window.confirm(`Delete ${target.path}? The master must approve this change.`)) return;
    remove.disabled = true;
    void deleteEntry(view, target, hosts).finally(() => {
      remove.disabled = false;
    });
  });
  return remove;
}

async function deleteEntry(view: DetailView, target: ChangeTarget, { unlockHost, status }: Hosts): Promise<void> {
  const grant = await authorizeSecret(unlockHost, 'delete this entry');
  if (grant === null) return;
  const result = await send({
    type: 'passmesh:propose-delete',
    entryId: target.id,
    baseSha256: target.baseSha256,
    ...(grant.passphrase === null ? {} : { passphrase: grant.passphrase }),
  }).catch(() => null);
  if (grant.passphrase !== null) announceSessionChange();
  if (isRecord(result) && result.ok === true) view.reload(sentText(result.state));
  else status.textContent = submitFailureText(result);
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
