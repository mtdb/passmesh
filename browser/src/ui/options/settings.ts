// Settings for an approved device: vault status and sync, secret key timeout,
// linked sites, token replacement and device removal.

import { SESSION_TIMEOUTS_MS, type SessionTimeout } from '../../shared/messages.js';
import { type EnrollmentView, loadCatalog, sendOk, sessionState, syncCatalog, visibleEntries } from '../api.js';
import { createButton, element, labeledInput, labeledSelect, paragraph, statusLine } from '../dom.js';
import { bindRemoval } from './remove.js';
import { sitesSection } from './sites.js';

const TIMEOUT_LABELS: Record<SessionTimeout, string> = {
  0: 'Every use (one-time)',
  60000: '1 minute',
  300000: '5 minutes',
  900000: '15 minutes',
};
const TIMEOUTS = SESSION_TIMEOUTS_MS.map((ms) => [String(ms), TIMEOUT_LABELS[ms]] as const);

type Page = { app: HTMLElement; state: EnrollmentView; onReset: (guidance: string) => void };

export async function renderSettings(page: Page, vaultMessage = ''): Promise<void> {
  const catalog = await loadCatalog();
  const heading = element('div', 'page-heading');
  heading.append(paragraph('Settings', 'heading'), paragraph(`This browser reads ${page.state.repository}.`, 'hint'));
  page.app.replaceChildren(
    heading,
    vaultSection(page, catalog?.length ?? null, vaultMessage),
    await securitySection(),
    sitesSection(catalog === null ? null : visibleEntries(catalog)),
    tokenSection(),
    removeSection(page),
  );
}

function vaultSection(page: Page, entries: number | null, message: string): HTMLElement {
  const { state } = page;
  const section = element('section', 'card');
  section.append(paragraph('VAULT', 'eyebrow'));
  const facts = element('dl', 'facts');
  const rows: Array<[string, string]> = [
    ['Repository', state.repository],
    ['Device name', state.deviceName],
    ['Device ID', state.deviceId],
    ['Group', state.group || '—'],
    ['Master fingerprint', groupHex(state.masterFingerprint ?? '')],
  ];
  for (const [term, value] of rows) facts.append(element('dt', undefined, term), element('dd', 'mono', value));
  const status = statusLine();
  status.textContent =
    message ||
    (entries === null
      ? 'Catalog not loaded. Sync to load it.'
      : `Catalog verified · ${entries} ${entries === 1 ? 'entry' : 'entries'}`);
  const sync = createButton('Sync now');
  sync.addEventListener('click', () => {
    void syncNow(page, sync, status);
  });
  section.append(facts, status, sync);
  return section;
}

function groupHex(value: string): string {
  return value.replace(/(.{4})(?=.)/g, '$1 ');
}

async function syncNow(page: Page, sync: HTMLButtonElement, status: HTMLParagraphElement): Promise<void> {
  sync.disabled = true;
  status.textContent = 'Checking the catalog…';
  const outcome = await syncCatalog();
  const cached = await loadCatalog();
  const message =
    outcome.ok || cached === null
      ? outcome.ok
        ? 'Catalog verified.'
        : outcome.message
      : `Using previously verified catalog. ${outcome.message}`;
  await renderSettings(page, message);
}

async function securitySection(): Promise<HTMLElement> {
  const section = element('section', 'card');
  section.append(
    paragraph('SECURITY', 'eyebrow'),
    paragraph('After an unlock, the secret key stays usable for this long. Every sync locks it.', 'hint'),
  );
  const timeout = labeledSelect(section, 'Ask for the passphrase', TIMEOUTS);
  const status = statusLine();
  const lock = createButton('Lock now', 'secondary');
  const session = await sessionState();
  timeout.value = String(session?.timeoutMs ?? 300_000);
  lock.hidden = session?.unlocked !== true || session.timeoutMs === 0;
  timeout.addEventListener('change', () => {
    void changeTimeout(timeout, lock, status);
  });
  lock.addEventListener('click', () => {
    void sendOk({ type: 'passmesh:lock' }).then((ok) => {
      status.textContent = ok ? 'Secret key locked.' : 'Could not lock the secret key.';
      lock.hidden = ok;
    });
  });
  section.append(status, lock);
  return section;
}

async function changeTimeout(
  timeout: HTMLSelectElement,
  lock: HTMLButtonElement,
  status: HTMLParagraphElement,
): Promise<void> {
  const ok = await sendOk({ type: 'passmesh:set-timeout', timeoutMs: Number(timeout.value) });
  if (!ok) status.textContent = 'Could not save the timeout.';
  else if (timeout.value === '0') status.textContent = 'The passphrase is now requested for every fill and reveal.';
  else status.textContent = 'Saved. The new timeout applies from the next unlock.';
  const session = await sessionState();
  lock.hidden = session?.unlocked !== true || session.timeoutMs === 0;
}

function tokenSection(): HTMLElement {
  const section = element('section', 'card');
  section.append(
    paragraph('GITHUB TOKEN', 'eyebrow'),
    paragraph('Replace an expired or revoked token. Device keys and the pinned master stay the same.', 'hint'),
  );
  const fields = element('div', 'fields');
  const token = labeledInput(fields, 'Replacement fine-grained token', 'password');
  token.autocomplete = 'new-password';
  const save = createButton('Save token');
  const status = statusLine();
  save.addEventListener('click', () => {
    const value = token.value;
    token.value = '';
    save.disabled = true;
    void sendOk({ type: 'passmesh:replace-token', token: value }).then((ok) => {
      save.disabled = false;
      status.textContent = ok ? 'Token updated. Sync to verify repository access.' : 'Token was not accepted.';
    });
  });
  fields.append(save, status);
  section.append(fields);
  return section;
}

function removeSection(page: Page): HTMLElement {
  const section = element('section', 'card danger');
  section.append(
    paragraph('REMOVE THIS BROWSER', 'eyebrow'),
    paragraph(
      'Deletes this browser’s keys, token, rollback state and linked sites. Revoke the device on the vault master as well.',
      'hint',
    ),
  );
  const remove = createButton('Remove this browser device', 'danger');
  const status = statusLine();
  bindRemoval(remove, status, page.onReset);
  section.append(remove, status);
  return section;
}
