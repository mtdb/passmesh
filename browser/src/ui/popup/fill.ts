// Trusted account selection. It is the only place that sees candidate labels,
// and selecting one is the only way to authorize a fill.

import type { FillResult, PendingView } from '../../shared/messages.js';
import { send } from '../api.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { announceSessionChange, authorizeSecret } from '../unlock.js';

export async function pendingFill(): Promise<PendingView | null> {
  try {
    return (await send({ type: 'passmesh:get-pending' })) as PendingView | null;
  } catch {
    return null;
  }
}

/** `hasSecretKey` is false before enrollment, when there is no key to unlock. */
export function renderFill(view: PendingView, hasSecretKey: boolean, onBrowse: () => void): HTMLElement {
  const card = element('section', 'card fill');
  card.append(paragraph('FILL LOGIN', 'eyebrow'), paragraph(view.origin, 'origin heading-sm'));
  const scope = view.inFrame ? ' (in a same-origin frame)' : '';
  card.append(paragraph(`Fields: ${view.fields.join(', ')}${scope}`, 'hint'));
  const list = element('ul', 'choices');
  const unlockHost = element('div');
  unlockHost.hidden = true;
  const status = statusLine();
  for (const candidate of view.candidates) {
    const button = createButton(candidate.label, 'choice');
    button.dataset.entryId = candidate.entryId;
    button.addEventListener('click', () => {
      void authorizeCandidate({ view, entryId: candidate.entryId, list, unlockHost, status, hasSecretKey });
    });
    const item = element('li');
    item.append(button);
    list.append(item);
  }
  if (view.candidates.length === 0)
    card.append(paragraph('No entry is linked to this site. Link one in the This site tab.', 'hint'));
  const browse = createButton('Show all entries', 'link');
  browse.addEventListener('click', onBrowse);
  card.append(list, unlockHost, status, browse);
  return card;
}

type Selection = {
  view: PendingView;
  entryId: string;
  list: HTMLUListElement;
  unlockHost: HTMLElement;
  status: HTMLParagraphElement;
  hasSecretKey: boolean;
};

async function authorizeCandidate(selection: Selection): Promise<void> {
  const grant = selection.hasSecretKey
    ? await authorizeSecret(selection.unlockHost, 'fill this login')
    : { passphrase: null };
  if (grant === null) return;
  for (const button of selection.list.querySelectorAll('button')) button.disabled = true;
  const result = (await send({
    type: 'passmesh:authorize',
    requestId: selection.view.requestId,
    entryId: selection.entryId,
    ...(grant.passphrase === null ? {} : { passphrase: grant.passphrase }),
  })) as FillResult;
  // A passphrase sent with the fill also unlocks a timed session.
  if (grant.passphrase !== null) announceSessionChange();
  if (result.ok) selection.status.textContent = `Filled: ${result.filled.join(', ')}.`;
  else if (grant.passphrase !== null)
    selection.status.textContent = `Not filled (${result.reason}). Check the passphrase, then click the passmesh icon in the field again.`;
  else selection.status.textContent = `Not filled (${result.reason}).`;
}
