// Toolbar popup. It shows one view at a time: a pending fill, the setup
// prompt, or the everyday tabs. Setup and settings live on the options page.

import { enrollmentState, pendingFill } from './api.js';
import { createButton, element, paragraph } from './dom.js';
import { setIcon } from './icons.js';
import { clearRevealedValues } from './popup/field-rows.js';
import { renderFill } from './popup/fill.js';
import { renderHome } from './popup/home.js';
import { mountLockChip } from './popup/lock-chip.js';
import { SESSION_CHANGED } from './unlock.js';

const app = document.getElementById('app') as HTMLElement;
const unlockHost = document.getElementById('unlock') as HTMLElement;
const lockChip = document.getElementById('lock') as HTMLButtonElement;
const settings = document.getElementById('settings') as HTMLButtonElement;

async function render(): Promise<void> {
  setIcon(settings, 'gear');
  settings.addEventListener('click', () => {
    void chrome.runtime.openOptionsPage();
  });
  document.addEventListener(SESSION_CHANGED, () => clearRevealedValues(app));
  const [pending, state] = await Promise.all([pendingFill(), enrollmentState().catch(() => null)]);
  if (pending !== null) {
    if (state !== null) mountLockChip(lockChip, unlockHost);
    app.replaceChildren(renderFill(pending, state !== null, () => void renderHome(app, 'entries')));
    return;
  }
  if (state?.approved !== true) {
    lockChip.hidden = true;
    app.replaceChildren(setupPrompt(state !== null));
    return;
  }
  mountLockChip(lockChip, unlockHost);
  await renderHome(app);
}

function setupPrompt(enrolled: boolean): HTMLElement {
  const card = element('section', 'card');
  card.append(
    paragraph(enrolled ? 'Waiting for approval' : 'Set up passmesh', 'heading'),
    paragraph(
      enrolled
        ? 'Approve this browser on the vault master, then pin the master fingerprint in setup.'
        : 'Connect this browser to your vault to fill logins.',
      'description',
    ),
  );
  const open = createButton(enrolled ? 'Continue setup' : 'Open setup', 'primary');
  open.addEventListener('click', () => {
    void chrome.runtime.openOptionsPage();
  });
  card.append(open);
  return card;
}

void render();
