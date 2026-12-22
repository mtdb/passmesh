// The changes of this browser that the master did not apply, or whose
// delivery is not confirmed, and what the user can do about each.

import { type ChangeView, type EntryVersion, isUnapplied, isUnresolved, localVersion } from '../../shared/pending.js';
import { type CatalogView, isRecord, send, sendOk } from '../api.js';
import { noteText, OPERATIONS, stateLabel, submitFailureText } from '../change-text.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { setIcon } from '../icons.js';
import type { Hosts } from './entry-detail.js';

export type ChangeActions = {
  /** Opens the text of an unapplied change. */
  view: (version: EntryVersion) => void;
  /** Opens the editor with it. */
  editAgain: (change: ChangeView, hosts: Hosts) => Promise<void>;
  /** Shows the list again after a change to it. */
  reload: () => void;
  back: () => void;
};

/** A button to the list. It stays until every change is resolved or discarded. Null if there is none. */
export function changeNotice(catalog: CatalogView, open: () => void): HTMLElement | null {
  if (catalog.changes === null) return paragraph('The pending changes of this browser could not be read.', 'error');
  const count = catalog.changes.filter(isUnapplied).length;
  if (count === 0) return null;
  const text =
    count === 1
      ? '1 change is not applied or not confirmed. Review it.'
      : `${count} changes are not applied or not confirmed. Review them.`;
  const button = createButton(text, 'link change-link change-notice');
  button.addEventListener('click', open);
  return button;
}

export function renderChanges(panel: HTMLElement, catalog: CatalogView, actions: ChangeActions): void {
  const back = createButton('', 'link');
  setIcon(back, 'left', 'All entries');
  back.setAttribute('aria-label', 'Back to all entries');
  back.addEventListener('click', actions.back);
  const status = statusLine();
  const unlockHost = element('div');
  unlockHost.hidden = true;
  const list = element('ul', 'rows change-list');
  const changes = (catalog.changes ?? []).filter(isUnapplied);
  for (const change of changes) list.append(changeRow(change, catalog, actions, { unlockHost, status }));
  const heading = paragraph('Unapplied changes', 'heading-sm');
  const content = changes.length === 0 ? paragraph('There are no unapplied changes.', 'hint') : list;
  panel.replaceChildren(back, heading, content, unlockHost, status);
}

function changeRow(change: ChangeView, catalog: CatalogView, actions: ChangeActions, hosts: Hosts): HTMLLIElement {
  const row = element('li', 'change-row');
  row.append(paragraph(change.path), paragraph(`${OPERATIONS[change.op]} · ${stateLabel(change)}`, 'hint'));
  const note = noteText(change);
  if (note !== null) row.append(paragraph(note, 'hint'));
  const buttons = element('div', 'change-actions');
  const add = (label: string, run: (button: HTMLButtonElement) => void): void => {
    const button = createButton(label, 'secondary small');
    button.setAttribute('aria-label', `${label}: ${change.path}`);
    button.addEventListener('click', () => run(button));
    buttons.append(button);
  };
  if (change.hasLocal) add('View', () => actions.view(localVersion(change)));
  if (change.hasLocal && !isUnresolved(change) && catalog.access === 'write')
    add('Edit again', () => void actions.editAgain(change, hosts));
  if (change.state === 'sending')
    add('Try again', (button) => void resend(change, button, hosts.status, actions.reload));
  if (change.state !== 'waiting')
    add('Discard', (button) => void discard(change, button, hosts.status, actions.reload));
  row.append(buttons);
  return row;
}

async function resend(
  change: ChangeView,
  button: HTMLButtonElement,
  status: HTMLParagraphElement,
  reload: () => void,
): Promise<void> {
  button.disabled = true;
  status.textContent = 'Checking and sending…';
  const result = await send({ type: 'passmesh:resend-change', proposalId: change.proposalId }).catch(() => null);
  if (isRecord(result) && result.ok === true && result.state !== 'sending') {
    reload();
    return;
  }
  button.disabled = false;
  status.textContent =
    isRecord(result) && result.ok === true ? 'Its delivery is still not confirmed.' : submitFailureText(result);
}

async function discard(
  change: ChangeView,
  button: HTMLButtonElement,
  status: HTMLParagraphElement,
  reload: () => void,
): Promise<void> {
  const warning =
    change.state === 'sending'
      ? 'It may already have reached the repository, so the master could still apply it.'
      : 'This cannot be undone.';
  if (!window.confirm(`Discard your change to ${change.path}? It is deleted from this browser. ${warning}`)) return;
  button.disabled = true;
  if (await sendOk({ type: 'passmesh:discard-change', proposalId: change.proposalId })) {
    reload();
    return;
  }
  button.disabled = false;
  status.textContent = 'Could not discard this change. Sync and try again.';
}
