// Trusted account selection. It is the only place that sees candidate labels,
// and selecting one is the only way to authorize a fill.

import type { Candidate, FillFailure, FillResult, PendingView } from '../../shared/messages.js';
import { authorizeFill, sendOk } from '../api.js';
import { stateLabel } from '../change-text.js';
import { createButton, element, paragraph, statusLine } from '../dom.js';
import { announceSessionChange, authorizeSecret } from '../unlock.js';

const RETRY = 'Click the passmesh icon in the field again.';
const FILL_FAILURES: Record<FillFailure, string> = {
  'unknown-target': `The field is no longer available. ${RETRY}`,
  'target-disconnected': `The field is no longer on the page. ${RETRY}`,
  'target-not-visible': 'The field is hidden or covered.',
  'unsafe-form-action': 'This form would send the login over HTTP or to another site.',
  'nothing-filled': 'No field could be filled.',
  'target-unavailable': `The page changed before the fill. ${RETRY}`,
  'request-expired': `This fill request expired. ${RETRY}`,
  'entry-not-allowed': 'This entry cannot be filled here.',
  'invalid-message': 'The page did not accept the values.',
};

/** The popup's message for a fill result. Fields are named; values never appear. */
export function fillMessage(result: FillResult, sentPassphrase: boolean): string {
  if (result.ok) return `Filled: ${result.filled.join(', ')}.`;
  // A wrong passphrase leaves the entry unreadable, which the worker reports as not allowed.
  if (sentPassphrase && result.reason === 'entry-not-allowed')
    return `Not filled: could not open this entry. Check the passphrase. ${RETRY}`;
  return `Not filled: ${FILL_FAILURES[result.reason] ?? 'unexpected failure.'}`;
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
    list.append(choiceItem(button, candidate));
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
      linkList.append(choiceItem(link, entry));
    }
  }
  const browse = createButton('Show all entries', 'link');
  browse.addEventListener('click', onBrowse);
  card.append(list, linkList, unlockHost, status, browse);
  return card;
}

/** A choice, with the state of a change that is on its way for its entry. */
function choiceItem(button: HTMLButtonElement, { pending }: Candidate): HTMLLIElement {
  const item = element('li');
  item.append(button);
  if (pending !== undefined) item.append(paragraph(stateLabel(pending), 'hint'));
  return item;
}

async function linkPendingEntry(
  view: PendingView,
  entry: Candidate,
  links: HTMLUListElement,
  list: HTMLUListElement,
  unlockHost: HTMLElement,
  status: HTMLParagraphElement,
  hasSecretKey: boolean,
): Promise<void> {
  for (const button of links.querySelectorAll('button')) button.disabled = true;
  if (!(await sendOk({ type: 'passmesh:link-pending', requestId: view.requestId, entryId: entry.entryId }))) {
    status.textContent = `Could not link this entry. The request may have expired. ${RETRY}`;
    return;
  }
  status.textContent = `Linked ${entry.label}. Select it below to fill.`;
  const button = createButton(entry.label, 'choice');
  button.dataset.entryId = entry.entryId;
  button.addEventListener(
    'click',
    () => void authorizeCandidate({ view, entryId: entry.entryId, list, unlockHost, status, hasSecretKey }),
  );
  list.append(choiceItem(button, entry));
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
  // The request is one-use, so the choices stay disabled whatever the result.
  for (const button of selection.list.querySelectorAll('button')) button.disabled = true;
  const result = await authorizeFill(selection.view.requestId, selection.entryId, grant.passphrase);
  // A passphrase sent with the fill also unlocks a timed session.
  if (grant.passphrase !== null) announceSessionChange();
  selection.status.textContent = fillMessage(result, grant.passphrase !== null);
}
