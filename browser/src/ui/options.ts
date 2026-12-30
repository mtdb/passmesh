// Options page: the setup wizard until the master approves this browser,
// then settings. It opens in a tab, so it survives switching windows.

import { enrollmentState } from './api.js';
import { createButton, element, paragraph } from './dom.js';
import { renderApproval } from './options/approval.js';
import { renderSettings } from './options/settings.js';
import { renderWizard } from './options/wizard.js';

const app = document.getElementById('app') as HTMLElement;
const version = document.getElementById('version') as HTMLElement;

async function render(notice = ''): Promise<void> {
  const state = await enrollmentState().catch(() => null);
  if (state === null) {
    await renderWizard(app, (next) => void render(next));
    return;
  }
  if (!state.approved) {
    renderApproval({ app, state, notice, onApproved: () => void render(), onReset: showRemoved });
    return;
  }
  await renderSettings({ app, state, onReset: showRemoved }, notice);
}

function showRemoved(guidance: string): void {
  const card = element('section', 'card');
  const again = createButton('Set up again', 'primary');
  again.addEventListener('click', () => void render());
  card.append(paragraph('Browser removed', 'heading'), paragraph(guidance, 'result'), again);
  app.replaceChildren(card);
}

version.textContent = `Version ${chrome.runtime.getManifest().version}`;
void render();
