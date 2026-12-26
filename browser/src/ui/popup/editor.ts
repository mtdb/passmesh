// Entry editor for writers: the entry as raw text, in the CLI's "edit" format.
// Values stay in this view's memory and go only into the proposal request.

import { validPath } from '../../shared/names.js';
import { NOTE_FIELD, parseStoredText, type TextField } from '../../shared/stored-text.js';
import { isRecord, send } from '../api.js';
import { sentText, submitFailureText } from '../change-text.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { announceSessionChange, authorizeSecret, type SecretGrant } from '../unlock.js';

export type EditorOptions = {
  /** The entry being edited, with the hash of the version it is based on, or null to create one. */
  existing: { id: string; path: string; baseSha256: string } | null;
  /** The entry's current text, or '' for a new entry. */
  text: string;
  /** Returns to the view that opened the editor. */
  onClose: () => void;
  /** The path to start with, for a new entry. */
  path?: string;
  /** The site to link a new entry to. */
  origin?: string | null;
  /** The unapplied change that this text comes from, which saving replaces. */
  replaces?: string;
};

type Editor = Omit<EditorOptions, 'path'> & {
  initialPath: string;
  path: HTMLInputElement;
  body: HTMLTextAreaElement;
  check: HTMLParagraphElement;
  unlockHost: HTMLElement;
  status: HTMLParagraphElement;
  save: HTMLButtonElement;
  cancel: HTMLButtonElement;
  actions: HTMLElement;
  form: HTMLElement;
};

const PLACEHOLDER =
  'correct-horse-battery-staple\nusername: alice@example.com\notp: otpauth://totp/…\n---\nRecovery codes or any other text';

export function renderEntryEditor(panel: HTMLElement, options: EditorOptions): void {
  const editor = buildEditor(options);
  const heading = paragraph(options.existing === null ? 'New entry' : 'Edit entry', 'heading-sm');
  const header = element('div', 'editor-header');
  header.append(heading);
  if (options.existing !== null) header.append(paragraph(options.existing.path, 'hint mono'));
  if (options.existing !== null && options.replaces !== undefined)
    header.append(paragraph('Saving replaces the approved version that is shared now with this text.', 'hint'));
  panel.replaceChildren(header, editor.form, editor.unlockHost, editor.status, editor.actions);
  (options.existing === null ? editor.path : editor.body).focus();
}

function buildEditor(options: EditorOptions): Editor {
  const form = element('div', 'editor');
  const path = editorControl(form, 'Path', element('input'));
  path.placeholder = 'folder/name';
  const initialPath = options.existing?.path ?? options.path ?? '';
  path.value = initialPath;
  path.parentElement?.toggleAttribute('hidden', options.existing !== null);
  const body = textArea(form, options.text);
  const check = paragraph('', 'hint editor-check');
  check.setAttribute('aria-live', 'polite');
  form.append(check, formatHelp());
  const unlockHost = element('div');
  unlockHost.hidden = true;
  const save = createButton(options.existing === null ? 'Save and send to master' : 'Save changes', 'primary');
  const cancel = createButton('Cancel', 'secondary');
  const actions = element('div', 'actions');
  actions.append(cancel, save);
  const controls = { initialPath, path, body, check, unlockHost, status: statusLine(), save, cancel, actions, form };
  const editor: Editor = { ...options, ...controls };
  body.addEventListener('input', () => showCheck(editor));
  body.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void saveEditor(editor);
  });
  save.addEventListener('click', () => void saveEditor(editor));
  cancel.addEventListener('click', () => closeEditor(editor));
  showCheck(editor);
  return editor;
}

function textArea(form: HTMLElement, text: string): HTMLTextAreaElement {
  const body = editorControl(form, 'Contents', element('textarea'));
  body.className = 'editor-text';
  body.rows = 8;
  body.wrap = 'off';
  body.placeholder = PLACEHOLDER;
  body.value = text;
  return body;
}

function editorControl<T extends HTMLInputElement | HTMLTextAreaElement>(
  parent: HTMLElement,
  label: string,
  control: T,
): T {
  const wrapper = element('label', undefined, label);
  control.autocomplete = 'off';
  control.spellcheck = false;
  control.setAttribute('autocapitalize', 'off');
  control.setAttribute('autocorrect', 'off');
  wrapper.append(control);
  parent.append(wrapper);
  return control;
}

function formatHelp(): HTMLDetailsElement {
  const help = element('details', 'editor-help');
  help.append(element('summary', undefined, 'Format'));
  const list = element('ul');
  for (const parts of [
    ['The first line is the password. Leave it empty for an entry without one.'],
    ['Every further line is one field: ', 'name: value', '.'],
    ['A field named ', 'otp', ' holds a TOTP seed or an ', 'otpauth://totp/', ' URI.'],
    ['Field values cannot span lines. Blank lines between fields are ignored.'],
    ['A line with only ', '---', ' starts the note: all text below it, kept as you type it.'],
  ]) {
    const item = element('li');
    // Odd parts are literal syntax.
    parts.forEach((part, i) => {
      item.append(i % 2 === 1 ? element('code', undefined, part) : part);
    });
    list.append(item);
  }
  help.append(list);
  return help;
}

/** Shows what the text parses to: field names only, never values. */
function showCheck(editor: Editor): TextField[] | null {
  if (editor.body.value === '') {
    setCheck(editor, '', false);
    return null;
  }
  try {
    const fields = parseStoredText(editor.body.value);
    setCheck(editor, contentsText(fields.map((field) => field.name)), false);
    return fields;
  } catch (error) {
    setCheck(editor, error instanceof Error ? error.message : 'This text is not valid.', true);
    return null;
  }
}

/** The fields by name, and whether there is a note. */
function contentsText(names: string[]): string {
  const fields = names.filter((name) => name !== NOTE_FIELD);
  if (fields.length === 0) return 'Only a note';
  const note = fields.length < names.length ? ', and a note' : '';
  return `${fields.length} ${fields.length === 1 ? 'field' : 'fields'}: ${fields.join(', ')}${note}`;
}

function setCheck(editor: Editor, text: string, invalid: boolean): void {
  editor.check.textContent = text;
  editor.check.classList.toggle('editor-check-error', invalid);
  editor.body.setAttribute('aria-invalid', String(invalid));
}

function closeEditor(editor: Editor): void {
  const changed = editor.body.value !== editor.text || editor.path.value !== editor.initialPath;
  if (!editor.save.hidden && changed && !window.confirm('Discard these changes?')) return;
  editor.body.value = '';
  editor.onClose();
}

async function saveEditor(editor: Editor): Promise<void> {
  if (editor.save.disabled || editor.save.hidden) return;
  editor.status.textContent = '';
  const fields = validEditorInput(editor);
  if (fields === null) return;
  editor.save.disabled = true;
  const grant = await askForGrant(editor);
  if (grant === null) editor.save.disabled = false;
  else await submitProposal(editor, fields, grant.passphrase);
}

/** Asks for the passphrase if needed. The unlock panel has its own Cancel and Unlock buttons. */
async function askForGrant(editor: Editor): Promise<SecretGrant | null> {
  editor.actions.hidden = true;
  const grant = await authorizeSecret(editor.unlockHost, 'send this change');
  editor.actions.hidden = false;
  return grant;
}

async function submitProposal(editor: Editor, fields: TextField[], passphrase: string | null): Promise<void> {
  // If the change is refused, only the editor has its text, so it stays open until the answer.
  editor.cancel.disabled = true;
  const result = await send(proposal(editor, fields, passphrase)).catch(() => null);
  editor.cancel.disabled = false;
  if (passphrase !== null) announceSessionChange();
  if (isRecord(result) && result.ok === true) {
    finishSave(editor, result.state);
    return;
  }
  editor.status.textContent = submitFailureText(result);
  editor.save.disabled = false;
}

function validEditorInput(editor: Editor): TextField[] | null {
  if (editor.existing === null && !validPath(editor.path.value)) {
    editor.status.textContent = 'Enter a path such as folder/name, without empty, "." or ".." parts.';
    editor.path.focus();
    return null;
  }
  const fields = showCheck(editor);
  if (fields === null) {
    if (editor.body.value === '') setCheck(editor, 'Enter at least the password or one field.', true);
    editor.body.focus();
  }
  return fields;
}

function proposal(editor: Editor, fields: TextField[], passphrase: string | null): Record<string, unknown> {
  return {
    type: editor.existing === null ? 'passmesh:propose-create' : 'passmesh:propose-update',
    ...(editor.existing === null
      ? { path: editor.path.value, ...(editor.origin ? { origin: editor.origin } : {}) }
      : { entryId: editor.existing.id, baseSha256: editor.existing.baseSha256 }),
    ...(editor.replaces === undefined ? {} : { replaces: editor.replaces }),
    fields,
    ...(passphrase === null ? {} : { passphrase }),
  };
}

/** The change is saved, so the text is not needed any more even if its delivery is not confirmed. */
function finishSave(editor: Editor, state: unknown): void {
  editor.body.value = '';
  editor.form.hidden = true;
  editor.save.hidden = true;
  editor.cancel.textContent = 'Done';
  editor.cancel.className = 'primary';
  editor.status.textContent = `${sentText(state)}${editor.origin ? ' It is linked to this site.' : ''}`;
}
