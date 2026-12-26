// The fields of one version of an entry. Each value is read, revealed or
// copied only after an explicit request, and is hidden again after a while.

import { NOTE_FIELD } from '../../shared/stored-text.js';
import { isRecord, send, sessionState } from '../api.js';
import { createButton, element, paragraph } from '../dom.js';
import { icon, setIcon } from '../icons.js';
import { announceSessionChange, authorizeSecret } from '../unlock.js';

const ONE_TIME_REVEAL_MS = 15_000;
const MAX_REVEAL_MS = 15 * 60_000;

/** Where a value is read from: an approved entry, or a change of this browser. The worker picks no other. */
export type FieldSource = { entryId: string } | { proposalId: string };
export type FieldContext = { source: FieldSource; unlockHost: HTMLElement; status: HTMLParagraphElement };
type ValueControl = HTMLInputElement | HTMLTextAreaElement;
type FieldControls = { value: ValueControl; reveal: HTMLButtonElement; copy: HTMLButtonElement };

/** One value of an entry. The note has a text area, because an input drops line breaks. */
export function fieldRow(context: FieldContext, name: string): HTMLDivElement {
  const row = element('div', 'field-row');
  const value: ValueControl = element(name === NOTE_FIELD ? 'textarea' : 'input');
  if (value instanceof HTMLInputElement) value.type = 'password';
  else value.rows = 1;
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

/** A value read for one use. A one-time code also has the time when it expires. */
type FieldValue = { value: string; expiresAt?: number };

async function readField(
  source: FieldSource,
  fieldName: string,
  passphrase: string | null,
): Promise<FieldValue | null> {
  const type = 'entryId' in source ? 'passmesh:read-field' : 'passmesh:read-local-field';
  const response = await send({ type, ...source, fieldName, passphrase }).catch(() => null);
  return isRecord(response) && response.name === fieldName ? (response as FieldValue) : null;
}

async function copyField(context: FieldContext, name: string): Promise<void> {
  const grant = await authorizeSecret(context.unlockHost, 'copy this field');
  if (grant === null) return;
  const field = await readField(context.source, name, grant.passphrase);
  if (field === null) {
    context.status.textContent = 'Could not copy this field. Check the passphrase or sync again.';
    return;
  }
  if (grant.passphrase !== null) announceSessionChange();
  try {
    // Not cleared later: the browser cannot guarantee clearing the clipboard.
    await navigator.clipboard.writeText(field.value);
  } catch {
    context.status.textContent = 'Could not copy to the clipboard.';
    return;
  }
  context.status.textContent = `Copied ${name}.`;
}

async function toggleReveal(context: FieldContext, name: string, controls: FieldControls): Promise<void> {
  const { value, reveal } = controls;
  if (value.value) {
    if (value instanceof HTMLTextAreaElement) {
      // A text area cannot mask its text, so hiding the note drops it.
      hideValue(controls);
      return;
    }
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
  const field = await readField(context.source, name, grant.passphrase);
  if (field === null) {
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
  showValue(controls, field.value, Math.min(lifetime, (field.expiresAt ?? Infinity) - Date.now()));
}

async function revealLifetime(): Promise<number> {
  const session = await sessionState();
  if (session === null) return 0;
  const expiresAt = session.timeoutMs === 0 ? Date.now() + ONE_TIME_REVEAL_MS : session.expiresAt;
  return Math.min(MAX_REVEAL_MS, Math.max(0, expiresAt - Date.now()));
}

/** The timer that hides each revealed value; a new reveal replaces it. */
const hideTimers = new WeakMap<ValueControl, number>();

function showValue(controls: FieldControls, text: string, lifetime: number): void {
  controls.value.value = text;
  controls.value.disabled = false;
  if (controls.value instanceof HTMLInputElement) controls.value.type = 'text';
  setIcon(controls.reveal, 'hide');
  controls.reveal.setAttribute(
    'aria-label',
    `Hide ${controls.value.getAttribute('aria-label')?.replace(/ value$/, '') ?? 'field'}`,
  );
  controls.copy.disabled = false;
  window.clearTimeout(hideTimers.get(controls.value));
  hideTimers.set(
    controls.value,
    window.setTimeout(() => hideValue(controls), lifetime),
  );
}

function hideValue(controls: FieldControls): void {
  controls.value.value = '';
  controls.value.disabled = true;
  if (controls.value instanceof HTMLInputElement) controls.value.type = 'password';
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
    const value = row.querySelector<ValueControl>('input, textarea');
    const [reveal, copy] = row.querySelectorAll('button');
    if (value && reveal && copy) hideValue({ value, reveal, copy });
  }
}
