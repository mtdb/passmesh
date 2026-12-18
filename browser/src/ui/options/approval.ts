// Setup steps 4-5: the master approves the public request, then the user pins
// the master fingerprint from a trusted channel and checks for the catalog.

import { type EnrollmentView, isRecord, send, syncCatalog } from '../api.js';
import { createButton, element, flashLabel, labeledInput, paragraph, statusLine } from '../dom.js';
import { bindRemoval } from './remove.js';
import { stepHeader } from './wizard.js';

type Approval = {
  app: HTMLElement;
  state: EnrollmentView;
  notice: string;
  onApproved: () => void;
  onReset: (guidance: string) => void;
};

/** Lets a user stuck in setup (wrong repository or fingerprint) remove the device and begin again. */
function startOver(approval: Approval, status: HTMLParagraphElement): HTMLButtonElement {
  const button = createButton('Start over', 'link start-over');
  bindRemoval(button, status, approval.onReset);
  return button;
}

export function renderApproval(approval: Approval): void {
  if (approval.state.masterFingerprint === null) renderRequestStep(approval);
  else renderPinStep(approval);
}

function renderRequestStep(approval: Approval): void {
  const { state } = approval;
  const card = element('section', 'card');
  card.append(
    ...stepHeader(
      4,
      'Approve this browser on the vault master',
      'Run the copied command on the vault master and check that it shows this request code:',
    ),
    paragraph(state.requestCode, 'code'),
  );
  const copy = createButton('Copy command');
  copy.addEventListener('click', () => {
    void navigator.clipboard
      .writeText(`passmesh device add ${state.requestText}`)
      .then(() => flashLabel(copy, 'Command copied', 'Copy command'));
  });
  const details = element('details');
  details.append(element('summary', undefined, 'Show request'));
  const request = element('textarea', 'request-text');
  request.readOnly = true;
  request.setAttribute('aria-label', 'Public enrollment request');
  request.value = state.requestText;
  details.append(request);
  const next = createButton('Continue', 'primary');
  next.addEventListener('click', () => renderPinStep(approval));
  const status = statusLine('error');
  status.textContent = approval.notice;
  const actions = element('div', 'actions');
  actions.append(startOver(approval, status), next);
  card.append(copy, details, status, actions);
  approval.app.replaceChildren(card);
}

function renderPinStep(approval: Approval): void {
  const pinned = approval.state.masterFingerprint;
  const card = element('section', 'card');
  card.append(
    ...stepHeader(
      5,
      'Pin the master fingerprint',
      'Enter the vault master’s fingerprint, obtained through a trusted channel. passmesh never trusts the fingerprint GitHub reports.',
    ),
  );
  const fingerprint = labeledInput(card, 'Master fingerprint from a trusted channel', 'text');
  fingerprint.value = pinned ?? '';
  fingerprint.disabled = pinned !== null;
  const pin = createButton('Pin master fingerprint', 'primary');
  pin.hidden = pinned !== null;
  const check = createButton('Check for approval', 'primary');
  check.hidden = pinned === null;
  const status = statusLine();
  if (pinned !== null) status.textContent = 'Master fingerprint pinned. Check for approval once the master publishes.';
  const back = createButton('Back', 'secondary');
  back.addEventListener('click', () => renderRequestStep(approval));
  pin.addEventListener('click', () => {
    void pinMaster({ fingerprint, pin, check, status, approval });
  });
  check.addEventListener('click', () => {
    void checkApproval(check, status, approval.onApproved);
  });
  const actions = element('div', 'actions');
  actions.append(startOver(approval, status), back, pin, check);
  card.append(status, actions);
  approval.app.replaceChildren(card);
}

type PinControls = {
  fingerprint: HTMLInputElement;
  pin: HTMLButtonElement;
  check: HTMLButtonElement;
  status: HTMLParagraphElement;
  approval: Approval;
};

async function pinMaster(controls: PinControls): Promise<void> {
  const result = await send({ type: 'passmesh:pin-master', fingerprint: controls.fingerprint.value }).catch(() => null);
  if (!isRecord(result) || result.ok !== true || typeof result.fingerprint !== 'string') {
    controls.status.textContent = 'Fingerprint was not accepted. Enter all 40 hexadecimal digits.';
    return;
  }
  controls.approval.state = { ...controls.approval.state, masterFingerprint: result.fingerprint };
  controls.fingerprint.value = result.fingerprint;
  controls.fingerprint.disabled = true;
  controls.pin.hidden = true;
  controls.check.hidden = false;
  controls.status.textContent = 'Master fingerprint pinned. Check for approval once the master publishes.';
}

async function checkApproval(
  check: HTMLButtonElement,
  status: HTMLParagraphElement,
  onApproved: () => void,
): Promise<void> {
  check.disabled = true;
  status.textContent = 'Checking the catalog…';
  const outcome = await syncCatalog();
  check.disabled = false;
  if (outcome.ok) onApproved();
  else status.textContent = outcome.message;
}
