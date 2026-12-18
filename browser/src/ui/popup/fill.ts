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
    card.append(paragraph('No entry is linked to this site. Choose one to link it to this exact origin.', 'hint'));
  const linkList = element('ul', 'choices');
  if (view.candidates.length === 0) {
    for (const entry of view.entries) {
      const link = createButton(`Link ${entry.label}`, 'choice');
      link.addEventListener(
        'click',
        () => void linkPendingEntry(view, entry, linkList, list, unlockHost, status, hasSecretKey),
      );
      const item = element('li');
      item.append(link);
      linkList.append(item);
    }
  }
  const browse = createButton('Show all entries', 'link');
  browse.addEventListener('click', onBrowse);
  card.append(list, linkList, unlockHost, status, browse);
  return card;
}

async function linkPendingEntry(
  view: PendingView,
  entry: { entryId: string; label: string },
  links: HTMLUListElement,
  list: HTMLUListElement,
  unlockHost: HTMLElement,
  status: HTMLParagraphElement,
  hasSecretKey: boolean,
): Promise<void> {
  for (const button of links.querySelectorAll('button')) button.disabled = true;
  const result = await send({ type: 'passmesh:link-pending', requestId: view.requestId, entryId: entry.entryId }).catch(
    () => null,
  );
  if (!result || typeof result !== 'object' || (result as { ok?: unknown }).ok !== true) {
    status.textContent = 'Could not link this entry. The request may have expired.';
    return;
  }
  status.textContent = `Linked ${entry.label}. Select it below to fill.`;
  const button = createButton(entry.label, 'choice');
  button.dataset.entryId = entry.entryId;
  button.addEventListener(
    'click',
    () => void authorizeCandidate({ view, entryId: entry.entryId, list, unlockHost, status, hasSecretKey }),
  );
  const item = element('li');
  item.append(button);
  list.append(item);
  links.replaceChildren();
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
