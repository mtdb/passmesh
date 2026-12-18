// Inline passphrase panel for trusted pages. It replaces window.prompt and is
// the single place where the popup asks for the secret key passphrase.

import { sendOk, sessionState } from './api.js';
import { createButton, element, labeledInput, paragraph, statusLine } from './dom.js';

/**
 * The passphrase to send with one fill or reveal, or null when the timed
 * session is already unlocked. In timed mode the worker unlocks the session as
 * part of that operation; a separate unlock would cancel a pending fill.
 */
export type SecretGrant = { passphrase: string | null };

export const SESSION_CHANGED = 'passmesh:session-changed';

export function announceSessionChange(): void {
  document.dispatchEvent(new Event(SESSION_CHANGED));
}

/** Asks in `host` for the passphrase an action needs, unless the session is unlocked. */
export async function authorizeSecret(host: HTMLElement, action: string): Promise<SecretGrant | null> {
  const session = await sessionState();
  const oneTime = session?.timeoutMs === 0;
  if (!oneTime && session?.unlocked === true) return { passphrase: null };
  const intro = oneTime ? `Enter your passphrase to ${action} once.` : `Unlock your secret key to ${action}.`;
  const secret = await promptPassphrase({ host, intro, submitLabel: oneTime ? 'Continue' : 'Unlock' });
  return secret === null ? null : { passphrase: secret };
}

/** Unlocks the timed session on its own, from the header lock control. */
export async function unlockSession(host: HTMLElement): Promise<boolean> {
  const secret = await promptPassphrase({
    host,
    intro: 'Unlock your secret key to fill and reveal entries.',
    submitLabel: 'Unlock',
    verify: (value) => sendOk({ type: 'passmesh:unlock', passphrase: value }),
  });
  if (secret !== null) announceSessionChange();
  return secret !== null;
}

type PromptOptions = {
  host: HTMLElement;
  intro: string;
  submitLabel: string;
  /** When set, the panel stays open until this accepts the passphrase. */
  verify?: (secret: string) => Promise<boolean>;
};
type Prompt = PromptOptions & {
  input: HTMLInputElement;
  status: HTMLParagraphElement;
  submit: HTMLButtonElement;
  resolve: (secret: string | null) => void;
};

/** The open prompt of each host. A new prompt cancels the one it replaces, so no caller waits forever. */
const openPrompts = new WeakMap<HTMLElement, Prompt>();

function promptPassphrase(options: PromptOptions): Promise<string | null> {
  const previous = openPrompts.get(options.host);
  if (previous !== undefined) finish(previous, null);
  return new Promise((resolve) => {
    const form = element('form', 'unlock-panel');
    form.append(paragraph(options.intro, 'hint'));
    const input = labeledInput(form, 'Secret key passphrase', 'password');
    const status = statusLine('error');
    const cancel = createButton('Cancel', 'secondary');
    const submit = createButton(options.submitLabel, 'primary');
    submit.type = 'submit';
    const actions = element('div', 'actions');
    actions.append(cancel, submit);
    form.append(status, actions);
    options.host.replaceChildren(form);
    options.host.hidden = false;
    input.focus();
    const prompt: Prompt = { ...options, input, status, submit, resolve };
    openPrompts.set(options.host, prompt);
    cancel.addEventListener('click', () => finish(prompt, null));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void submitPassphrase(prompt);
    });
  });
}

async function submitPassphrase(prompt: Prompt): Promise<void> {
  const secret = prompt.input.value;
  prompt.input.value = '';
  if (!secret) {
    prompt.status.textContent = 'Enter your secret key passphrase.';
    return;
  }
  if (prompt.verify !== undefined) {
    prompt.submit.disabled = true;
    const accepted = await prompt.verify(secret);
    prompt.submit.disabled = false;
    if (!accepted) {
      prompt.status.textContent = 'Could not unlock the secret key. Check the passphrase.';
      return;
    }
  }
  finish(prompt, secret);
}

function finish(prompt: Prompt, secret: string | null): void {
  prompt.input.value = '';
  if (openPrompts.get(prompt.host) === prompt) {
    openPrompts.delete(prompt.host);
    prompt.host.replaceChildren();
    prompt.host.hidden = true;
  }
  prompt.resolve(secret);
}
