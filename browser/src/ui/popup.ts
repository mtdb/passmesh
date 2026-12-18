// Trusted account selection. It is the only place that sees candidate labels,
// and selecting one is the only way to authorize a fill.
import type { FillResult, PendingView } from '../shared/messages.js';

const app = document.getElementById('app') as HTMLElement;
const REPOSITORY_DRAFT = 'passmesh.enrollment.repositoryDraft';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type OriginMappingView = { origin: string; entryId: string; entryPath: string };
type CatalogEntryView = { id: string; path: string; fields: string[] };
type EnrollmentView = {
  repository: string;
  requestCode: string;
  requestText: string;
  masterFingerprint: string | null;
};
type EnrollmentForm = {
  section: HTMLElement;
  progress: HTMLParagraphElement;
  heading: HTMLParagraphElement;
  intro: HTMLParagraphElement;
  panels: HTMLDivElement[];
  error: HTMLParagraphElement;
  back: HTMLButtonElement;
  next: HTMLButtonElement;
  repository: HTMLInputElement;
  token: HTMLInputElement;
  device: HTMLInputElement;
  group: HTMLInputElement;
  passphrase: HTMLInputElement;
  confirm: HTMLInputElement;
  step: number;
};
type SessionView = {
  timeoutSelect: HTMLSelectElement;
  passphrase: HTMLInputElement;
  unlock: HTMLButtonElement;
  lock: HTMLButtonElement;
  status: HTMLParagraphElement;
};
type SyncView = {
  status: HTMLParagraphElement;
  entries: HTMLDivElement;
  session: SessionView;
  catalogFresh: boolean;
  viewEpoch: number;
};

type SyncFailure =
  | 'github-auth'
  | 'github-permission'
  | 'github-not-found'
  | 'github-rate-limit'
  | 'github-network'
  | 'github-response'
  | 'master'
  | 'catalog'
  | 'catalog-format'
  | 'catalog-decryption'
  | 'catalog-signature'
  | 'catalog-packet'
  | 'rollback'
  | 'storage'
  | 'unknown';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function paragraph(text: string, className?: string): HTMLParagraphElement {
  const p = document.createElement('p');
  p.textContent = text;
  if (className !== undefined) p.className = className;
  return p;
}

function createButton(text: string, className?: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  if (className !== undefined) button.className = className;
  return button;
}

function describeResult(result: FillResult): string {
  return result.ok ? `Filled: ${result.filled.join(', ')}.` : `Not filled (${result.reason}).`;
}

async function render(): Promise<void> {
  app.replaceChildren();
  await renderEnrollment();
  await renderSiteAccess();
  await renderFillRequest();
}

async function renderSiteAccess(): Promise<void> {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const access = document.createElement('section');
  access.className = 'card site-access';
  access.append(paragraph('SITE ACCESS', 'eyebrow'), paragraph('Choose where to fill', 'subheading'));
  access.append(
    paragraph(
      'Enable access for one HTTPS site at a time. Browser permissions apply to this hostname on every port; passmesh matches credentials to the exact origin.',
    ),
  );
  const site = document.createElement('input');
  site.type = 'url';
  site.placeholder = 'https://example.com';
  site.setAttribute('aria-label', 'HTTPS site origin');
  site.value = httpsOrigin(activeTab?.url) ?? '';
  const toggle = createButton('Enable site access');
  const initialOrigin = httpsOrigin(site.value);
  if (initialOrigin !== null && (await chrome.permissions.contains({ origins: [sitePattern(initialOrigin)] }))) {
    toggle.textContent = 'Disable site access';
  }
  toggle.addEventListener('click', () => {
    void toggleSiteAccess(access, site, toggle);
  });
  access.append(site, toggle);
  app.append(access);
}

async function toggleSiteAccess(access: HTMLElement, site: HTMLInputElement, toggle: HTMLButtonElement): Promise<void> {
  const origin = httpsOrigin(site.value);
  if (origin === null) {
    access.append(paragraph('Enter a valid HTTPS origin without a path.', 'result'));
    return;
  }
  toggle.disabled = true;
  const pattern = sitePattern(origin);
  const granted = await chrome.permissions.contains({ origins: [pattern] });
  if (granted) {
    await chrome.permissions.remove({ origins: [pattern] });
    await chrome.scripting.unregisterContentScripts({ ids: [siteScriptId(origin)] }).catch(() => undefined);
    toggle.textContent = 'Enable site access';
  } else {
    const allowed = await chrome.permissions.request({ origins: [pattern] });
    if (allowed) {
      await chrome.runtime.sendMessage({ type: 'passmesh:site-access', origin });
      toggle.textContent = 'Disable site access';
    }
  }
  toggle.disabled = false;
}

async function renderFillRequest(): Promise<void> {
  const view = (await chrome.runtime.sendMessage({ type: 'passmesh:get-pending' })) as PendingView | null;
  if (view === null) {
    app.append(paragraph('No fill request. Click the passmesh icon in a login field first.'));
    return;
  }
  app.append(paragraph(`Fill ${view.fields.join(', ')} on`), paragraph(view.origin, 'origin'));
  if (view.inFrame) app.append(paragraph('(in a same-origin frame)'));
  const list = document.createElement('ul');
  for (const candidate of view.candidates) list.append(createCandidateItem(view, candidate, list));
  app.append(list);
}

function createCandidateItem(
  view: PendingView,
  candidate: PendingView['candidates'][number],
  list: HTMLUListElement,
): HTMLLIElement {
  const button = createButton(candidate.label);
  button.dataset.entryId = candidate.entryId;
  button.addEventListener('click', () => {
    void authorizeCandidate(view, candidate, list);
  });
  const item = document.createElement('li');
  item.append(button);
  return item;
}

async function authorizeCandidate(
  view: PendingView,
  candidate: PendingView['candidates'][number],
  list: HTMLUListElement,
): Promise<void> {
  const state = (await chrome.runtime.sendMessage({ type: 'passmesh:session-state' })) as {
    timeoutMs?: number;
    unlocked?: boolean;
  };
  let passphrase: string | null = null;
  if (state.timeoutMs === 0) {
    passphrase = window.prompt('Enter the secret key passphrase for this one-time fill:');
    if (passphrase === null) return;
  }
  for (const button of list.querySelectorAll('button')) button.disabled = true;
  const result = (await chrome.runtime.sendMessage({
    type: 'passmesh:authorize',
    requestId: view.requestId,
    entryId: candidate.entryId,
    ...(passphrase === null ? {} : { passphrase }),
  })) as FillResult;
  app.append(paragraph(describeResult(result), 'result'));
}

function fieldsPanel(): HTMLDivElement {
  const panel = document.createElement('div');
  panel.className = 'fields';
  return panel;
}

async function renderEnrollment(): Promise<void> {
  const section = document.createElement('section');
  section.className = 'card setup';
  const state = (await chrome.runtime.sendMessage({ type: 'passmesh:enrollment-state' })) as EnrollmentView | null;
  if (state !== null) {
    section.append(paragraph('READER SETUP', 'eyebrow'), paragraph('Your request is ready', 'heading'));
    await showEnrollmentRequest(section, state);
    app.append(section);
    return;
  }
  const form = await createEnrollmentForm(section);
  bindEnrollmentNavigation(form);
  app.append(section);
  updateEnrollmentStep(form);
}

async function createEnrollmentForm(section: HTMLElement): Promise<EnrollmentForm> {
  const progress = paragraph('', 'eyebrow');
  const heading = paragraph('', 'heading');
  const intro = paragraph('', 'description');
  const steps = document.createElement('div');
  const actions = document.createElement('div');
  actions.className = 'actions';
  const back = createButton('Back', 'secondary');
  const next = createButton('Continue', 'primary');
  const error = paragraph('', 'error');
  error.setAttribute('role', 'status');
  const [connectionPanel, devicePanel, passphrasePanel] = [fieldsPanel(), fieldsPanel(), fieldsPanel()];
  const panels = [connectionPanel, devicePanel, passphrasePanel];
  const connection = addConnectionInputs(connectionPanel);
  await loadRepositoryDraft(connection.repository, error);
  const device = addDeviceInputs(devicePanel);
  const passphrase = addPassphraseInputs(passphrasePanel);
  steps.append(...panels);
  actions.append(back, next);
  section.append(progress, heading, intro, steps, error, actions);
  return {
    section,
    progress,
    heading,
    intro,
    panels,
    error,
    back,
    next,
    ...connection,
    ...device,
    ...passphrase,
    step: 0,
  };
}

function addConnectionInputs(panel: HTMLDivElement): { repository: HTMLInputElement; token: HTMLInputElement } {
  const repository = labeledInput(panel, 'GitHub repository (owner/repo or URL)', 'text');
  repository.placeholder = 'owner / repository';
  const token = labeledInput(panel, 'Fine-grained GitHub token (Contents: read only)', 'password');
  token.placeholder = 'GitHub token';
  panel.append(paragraph('Use a token limited to this repository with read-only Contents access.', 'hint'));
  const tokenLink = document.createElement('a');
  tokenLink.href = 'https://github.com/settings/personal-access-tokens/new';
  tokenLink.target = '_blank';
  tokenLink.rel = 'noopener noreferrer';
  tokenLink.textContent = 'Create a fine-grained token ↗';
  panel.append(tokenLink);
  return { repository, token };
}

async function loadRepositoryDraft(repository: HTMLInputElement, error: HTMLParagraphElement): Promise<void> {
  const savedDraft = (await chrome.storage.session.get(REPOSITORY_DRAFT))[REPOSITORY_DRAFT];
  if (typeof savedDraft === 'string') repository.value = savedDraft;
  repository.addEventListener('input', () => {
    void chrome.storage.session.set({ [REPOSITORY_DRAFT]: repository.value }).catch(() => {
      error.textContent = 'Could not save the repository for this browser session.';
    });
  });
}

function addDeviceInputs(panel: HTMLDivElement): { device: HTMLInputElement; group: HTMLInputElement } {
  const device = labeledInput(panel, 'Device name', 'text');
  device.placeholder = 'e.g. Work laptop';
  const group = labeledInput(panel, 'Requested group (optional)', 'text');
  group.placeholder = 'e.g. personal';
  return { device, group };
}

function addPassphraseInputs(panel: HTMLDivElement): { passphrase: HTMLInputElement; confirm: HTMLInputElement } {
  const passphrase = labeledInput(panel, 'Secret key passphrase', 'password');
  const confirm = labeledInput(panel, 'Confirm secret key passphrase', 'password');
  panel.append(
    paragraph(
      'The token and catalog key are stored in this browser profile. Someone with access to the profile may be able to read them.',
      'hint',
    ),
  );
  return { passphrase, confirm };
}

function bindEnrollmentNavigation(form: EnrollmentForm): void {
  form.back.addEventListener('click', () => {
    if (form.step > 0) {
      form.step--;
      updateEnrollmentStep(form);
    }
  });
  form.next.addEventListener('click', () => {
    void advanceEnrollment(form);
  });
}

async function advanceEnrollment(form: EnrollmentForm): Promise<void> {
  const error = enrollmentStepError(form, form.step);
  if (error !== null) {
    form.error.textContent = error;
    return;
  }
  if (form.step < 2) {
    form.step++;
    updateEnrollmentStep(form);
    return;
  }
  await submitEnrollment(form);
}

function enrollmentStepError(form: EnrollmentForm, step: number): string | null {
  if (step === 0) return connectionStepError(form);
  if (step === 1) return deviceStepError(form);
  return passphraseStepError(form);
}

function connectionStepError(form: EnrollmentForm): string | null {
  if (!form.repository.value.trim()) return 'Enter a repository and token to continue.';
  if (!form.token.value.trim()) return 'Enter a repository and token to continue.';
  return null;
}

function deviceStepError(form: EnrollmentForm): string | null {
  if (!form.device.value.trim()) return 'Enter a device name to continue.';
  return null;
}

function passphraseStepError(form: EnrollmentForm): string | null {
  if (!form.passphrase.value) return 'Enter matching passphrases to continue.';
  if (form.passphrase.value !== form.confirm.value) return 'Enter matching passphrases to continue.';
  return null;
}

function updateEnrollmentStep(form: EnrollmentForm): void {
  const titles = ['Connect your vault', 'Name this browser', 'Protect your secret key'];
  const descriptions = [
    'Start with the GitHub repository that holds your encrypted vault.',
    'Give this reader a recognizable name for the vault master.',
    'Choose a passphrase to protect this browser’s secret key.',
  ];
  const step = form.step;
  form.progress.textContent = `READER SETUP  /  ${step + 1} OF 3`;
  form.heading.textContent = titles[step] ?? '';
  form.intro.textContent = descriptions[step] ?? '';
  form.panels.forEach((panel, index) => {
    panel.hidden = index !== step;
  });
  form.back.hidden = step === 0;
  form.next.textContent = step === 2 ? 'Create enrollment request' : 'Continue';
  form.error.textContent = '';
}

async function submitEnrollment(form: EnrollmentForm): Promise<void> {
  form.next.disabled = true;
  form.next.textContent = 'Creating request…';
  form.error.textContent = '';
  try {
    const result = (await chrome.runtime.sendMessage({
      type: 'passmesh:enroll',
      repository: form.repository.value,
      token: form.token.value,
      deviceName: form.device.value,
      group: form.group.value,
      passphrase: form.passphrase.value,
      confirmPassphrase: form.confirm.value,
    })) as { ok: boolean; request?: EnrollmentView; error?: string };
    if (result.ok && result.request !== undefined) {
      clearEnrollmentSecrets(form);
      form.section.replaceChildren(
        paragraph('READER SETUP  /  REQUEST READY', 'eyebrow'),
        paragraph('Share your request', 'heading'),
      );
      await showEnrollmentRequest(form.section, result.request);
      await clearRepositoryDraft(form.section);
    } else {
      form.error.textContent = 'Setup details were not accepted. Check the repository, token and matching passphrases.';
    }
  } catch {
    form.error.textContent = 'Could not save setup. Try again.';
  } finally {
    form.passphrase.value = '';
    form.confirm.value = '';
    form.next.disabled = false;
    form.next.textContent = 'Create enrollment request';
  }
}

function clearEnrollmentSecrets(form: EnrollmentForm): void {
  form.token.value = '';
  form.passphrase.value = '';
  form.confirm.value = '';
}

async function clearRepositoryDraft(section: HTMLElement): Promise<void> {
  try {
    await chrome.storage.session.remove(REPOSITORY_DRAFT);
  } catch {
    section.append(paragraph('Could not clear the repository draft from this browser session.', 'error'));
  }
}

async function showEnrollmentRequest(section: HTMLElement, state: EnrollmentView): Promise<void> {
  section.append(
    paragraph(
      `Enrollment request ready for ${state.repository}. Run the copied command on the vault master and compare code ${state.requestCode}.`,
    ),
  );
  const request = document.createElement('textarea');
  request.readOnly = true;
  request.setAttribute('aria-label', 'Public enrollment request');
  request.value = state.requestText;
  section.append(request);
  const copy = createButton('Copy command');
  copy.addEventListener('click', async () => {
    await navigator.clipboard.writeText(`passmesh device add ${state.requestText}`);
    copy.textContent = 'Command copied';
  });
  section.append(copy);
  const fingerprint = labeledInput(section, 'Master fingerprint from a trusted channel', 'text');
  fingerprint.value = state.masterFingerprint ?? '';
  const pin = createButton('Pin master fingerprint');
  pin.addEventListener('click', async () => {
    const result = (await chrome.runtime.sendMessage({
      type: 'passmesh:pin-master',
      fingerprint: fingerprint.value,
    })) as { ok: boolean; state?: string };
    if (!result.ok) {
      section.append(paragraph('Fingerprint was not accepted.', 'result'));
      return;
    }
    fingerprint.disabled = true;
    pin.disabled = true;
    addSyncControls(section);
  });
  section.append(pin);
  if (state.masterFingerprint !== null) {
    fingerprint.disabled = true;
    pin.disabled = true;
    addSyncControls(section);
  }
}

function addSyncControls(section: HTMLElement): void {
  const status = paragraph(
    'Master fingerprint pinned. Sync the catalog when the master has published this device.',
    'result',
  );
  status.setAttribute('role', 'status');
  const entries = document.createElement('div');
  entries.setAttribute('aria-live', 'polite');
  const sessionControls = createSessionControls();
  const view: SyncView = { status, entries, session: sessionControls.session, catalogFresh: false, viewEpoch: 0 };
  const tokenBox = createTokenControls(view);
  const sync = createButton('Sync verified catalog');
  const browse = createButton('Show available entries');
  browse.disabled = true;
  sync.addEventListener('click', () => {
    void synchronizeCatalog(view, sync, browse);
  });
  browse.addEventListener('click', () => {
    void browseCatalog(view, browse);
  });
  bindSessionControls(view);
  const reset = createResetButton(view);
  section.append(
    status,
    tokenBox,
    sync,
    browse,
    entries,
    paragraph('SECRET KEY', 'eyebrow'),
    sessionControls.container,
    reset,
  );
  void refreshSessionState(view);
}

function createTokenControls(view: SyncView): HTMLDetailsElement {
  const tokenBox = document.createElement('details');
  tokenBox.append(paragraph('Update GitHub token', 'eyebrow'));
  const tokenInput = labeledInput(tokenBox, 'Replacement fine-grained token', 'password');
  tokenInput.autocomplete = 'new-password';
  const saveToken = createButton('Save token');
  saveToken.addEventListener('click', () => {
    void saveReplacementToken(view, tokenInput, saveToken);
  });
  tokenBox.append(saveToken);
  return tokenBox;
}

async function saveReplacementToken(
  view: SyncView,
  tokenInput: HTMLInputElement,
  saveToken: HTMLButtonElement,
): Promise<void> {
  const token = tokenInput.value;
  tokenInput.value = '';
  saveToken.disabled = true;
  try {
    const result = (await chrome.runtime.sendMessage({ type: 'passmesh:replace-token', token })) as { ok?: boolean };
    view.status.textContent = result?.ok
      ? 'Token updated. Sync to verify repository access.'
      : 'Token was not accepted.';
  } catch {
    view.status.textContent = 'Could not update token.';
  } finally {
    saveToken.disabled = false;
    tokenInput.value = '';
  }
}

async function synchronizeCatalog(view: SyncView, sync: HTMLButtonElement, browse: HTMLButtonElement): Promise<void> {
  clearRevealedValues(view.entries);
  sync.disabled = true;
  view.catalogFresh = false;
  view.viewEpoch++;
  browse.disabled = true;
  view.entries.replaceChildren();
  view.entries.append(paragraph('Catalog view cleared while sync runs.', 'hint'));
  view.status.textContent = 'Checking the catalog…';
  try {
    const result = (await chrome.runtime.sendMessage({ type: 'passmesh:sync' })) as {
      ok?: unknown;
      status?: unknown;
      reason?: unknown;
    };
    applySyncResult(view, browse, result);
  } catch {
    view.status.textContent = syncFailureMessage('unknown');
  } finally {
    sync.disabled = false;
    await refreshSessionState(view);
  }
}

function applySyncResult(
  view: SyncView,
  browse: HTMLButtonElement,
  result: { ok?: unknown; status?: unknown; reason?: unknown } | null,
): void {
  if (result?.ok === true && result.status === 'synced') {
    view.catalogFresh = true;
    browse.disabled = false;
    view.status.textContent = 'Catalog verified. You can browse available entries.';
    return;
  }
  if (result?.status === 'pending') {
    view.status.textContent = 'No published catalog is ready yet. Try again after the master publishes.';
    return;
  }
  view.status.textContent = syncFailureMessage(result?.reason);
}

function syncFailureMessage(reason: unknown): string {
  const messages: Record<SyncFailure, string> = {
    'github-auth': 'GitHub rejected the token. Replace it with a valid token for this repository.',
    'github-permission': 'GitHub denied access. Check that the token has Contents: read permission.',
    'github-not-found': 'GitHub could not find the branch or a required vault file.',
    'github-rate-limit': 'GitHub rate limit reached. Wait before syncing again.',
    'github-network': 'Could not reach GitHub. Check your connection and try again.',
    'github-response': 'GitHub returned an unexpected response. Try again later.',
    master: 'The vault master key could not be verified. Check the pinned master fingerprint.',
    catalog: 'The catalog could not be decrypted or its signature could not be verified. Check the device enrollment.',
    'catalog-packet': 'The catalog is not a readable OpenPGP message. Check the published catalog file.',
    'catalog-decryption':
      'The catalog could not be decrypted or was not signed by the pinned master. Check that the master approved this browser device.',
    'catalog-signature': 'The catalog signature could not be verified with the pinned master key.',
    'catalog-format': 'The decrypted catalog has an unsupported or invalid format.',
    rollback: 'The catalog conflicts with saved rollback protection. Check the master vault state.',
    storage: 'The verified catalog could not be saved in this browser profile.',
    unknown: 'Catalog sync failed for an unexpected reason.',
  };
  return typeof reason === 'string' && Object.hasOwn(messages, reason)
    ? messages[reason as SyncFailure]
    : messages.unknown;
}

async function browseCatalog(view: SyncView, browse: HTMLButtonElement): Promise<void> {
  if (!view.catalogFresh) return;
  const requestEpoch = view.viewEpoch;
  browse.disabled = true;
  view.entries.replaceChildren();
  try {
    const result = (await chrome.runtime.sendMessage({ type: 'passmesh:catalog' })) as unknown;
    if (requestEpoch !== view.viewEpoch) return;
    if (!view.catalogFresh) return;
    await applyCatalogResult(view, result);
  } catch {
    if (requestEpoch === view.viewEpoch) showCatalogUnavailable(view);
  } finally {
    if (requestEpoch === view.viewEpoch) browse.disabled = !view.catalogFresh;
  }
}

function showCatalogUnavailable(view: SyncView): void {
  view.entries.append(paragraph('Verified catalog is not available. Sync again and try once more.', 'result'));
}

async function applyCatalogResult(view: SyncView, result: unknown): Promise<void> {
  const catalog = parseCatalogView(result);
  if (catalog === null) {
    showCatalogUnavailable(view);
    return;
  }
  if (catalog.length === 0) {
    view.entries.append(paragraph('No entries are available to this device.', 'result'));
    return;
  }
  await renderCatalogEntries(view, catalog);
}

async function renderCatalogEntries(view: SyncView, catalog: CatalogEntryView[]): Promise<void> {
  const search = createCatalogSearch();
  const list = document.createElement('ul');
  for (const entry of catalog) list.append(createCatalogItem(view, entry));
  bindCatalogSearch(search, list);
  view.entries.append(search, list);
  await renderOriginMappings(view.entries, catalog);
}

function createCatalogSearch(): HTMLInputElement {
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Search entry names';
  search.setAttribute('aria-label', 'Search entries by name');
  return search;
}

function bindCatalogSearch(search: HTMLInputElement, list: HTMLUListElement): void {
  search.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    for (const item of list.querySelectorAll<HTMLLIElement>('li'))
      item.hidden = !item.dataset.entryPath?.includes(query);
  });
}

function createCatalogItem(view: SyncView, entry: CatalogEntryView): HTMLLIElement {
  const item = document.createElement('li');
  item.append(paragraph(entry.path));
  if (entry.fields.length > 0) item.append(paragraph(`Fields: ${entry.fields.join(', ')}`, 'hint'));
  const detail = document.createElement('div');
  for (const fieldName of entry.fields) detail.append(createFieldRow(view, entry, fieldName));
  item.append(detail);
  item.dataset.entryPath = entry.path.toLowerCase();
  return item;
}

function createFieldRow(view: SyncView, entry: CatalogEntryView, fieldName: string): HTMLDivElement {
  const row = document.createElement('div');
  row.append(paragraph(fieldName, 'eyebrow'));
  const value = document.createElement('input');
  value.type = 'password';
  value.readOnly = true;
  value.disabled = true;
  value.setAttribute('aria-label', `${fieldName} value`);
  const reveal = createButton('Reveal');
  const copy = createButton('Copy');
  copy.disabled = true;
  reveal.addEventListener('click', () => {
    void toggleFieldReveal(view, entry.id, fieldName, value, reveal, copy);
  });
  copy.addEventListener('click', () => {
    void copyFieldValue(value, copy);
  });
  row.append(value, reveal, copy);
  return row;
}

async function copyFieldValue(value: HTMLInputElement, copy: HTMLButtonElement): Promise<void> {
  await navigator.clipboard.writeText(value.value);
  copy.textContent = 'Copied';
}

function promptOneTimePassphrase(timeoutSelect: HTMLSelectElement, message: string): string | null | undefined {
  if (timeoutSelect.value !== '0') return null;
  const secret = window.prompt(message);
  return secret === null ? undefined : secret;
}

function toggleFieldVisibility(value: HTMLInputElement, reveal: HTMLButtonElement): void {
  value.type = value.type === 'password' ? 'text' : 'password';
  reveal.textContent = value.type === 'password' ? 'Reveal' : 'Hide';
}

async function toggleFieldReveal(
  view: SyncView,
  entryId: string,
  fieldName: string,
  value: HTMLInputElement,
  reveal: HTMLButtonElement,
  copy: HTMLButtonElement,
): Promise<void> {
  if (value.value) {
    toggleFieldVisibility(value, reveal);
    return;
  }
  reveal.disabled = true;
  const passphrase = promptOneTimePassphrase(
    view.session.timeoutSelect,
    'Enter the secret key passphrase for this one-time reveal:',
  );
  if (passphrase === undefined) {
    reveal.disabled = false;
    return;
  }
  const response = (await chrome.runtime.sendMessage({
    type: 'passmesh:read-field',
    entryId,
    fieldName,
    passphrase,
  })) as { name?: string; value?: string } | null;
  const revealed = parseRevealedValue(response, fieldName);
  if (revealed === null) {
    view.status.textContent = 'Unlock the secret key or enter a valid passphrase to reveal this field.';
    reveal.disabled = false;
    return;
  }
  const lifetime = await revealedLifetime();
  if (lifetime === 0) {
    view.status.textContent = 'The secret key session expired. Unlock again and retry.';
    reveal.disabled = false;
    return;
  }
  showRevealedValue(revealed, value, reveal, copy, lifetime);
  reveal.disabled = false;
}

function parseRevealedValue(response: { name?: string; value?: unknown } | null, fieldName: string): string | null {
  if (response?.name !== fieldName) return null;
  if (typeof response.value !== 'string') return null;
  return response.value;
}

async function revealedLifetime(): Promise<number> {
  const session = (await chrome.runtime.sendMessage({ type: 'passmesh:session-state' })) as {
    timeoutMs?: number;
    expiresAt?: number;
  };
  const expiresAt = session.timeoutMs === 0 ? Date.now() + 15_000 : (session.expiresAt ?? 0);
  return Math.max(0, expiresAt - Date.now());
}

function showRevealedValue(
  valueText: string,
  value: HTMLInputElement,
  reveal: HTMLButtonElement,
  copy: HTMLButtonElement,
  lifetime: number,
): void {
  value.value = valueText;
  value.disabled = false;
  copy.disabled = false;
  value.type = 'text';
  reveal.textContent = 'Hide';
  armValueCleanup(value, lifetime, reveal, copy);
}

function createSessionControls(): { container: HTMLDivElement; session: SessionView } {
  const container = document.createElement('div');
  container.className = 'fields';
  const passphrase = labeledInput(container, 'Secret key passphrase to unlock', 'password');
  const timeoutSelect = document.createElement('select');
  timeoutSelect.setAttribute('aria-label', 'Secret key timeout');
  for (const [value, label] of [
    ['0', 'One-time use'],
    ['60000', '1 minute'],
    ['300000', '5 minutes'],
    ['900000', '15 minutes'],
  ] as const) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    timeoutSelect.append(option);
  }
  timeoutSelect.value = '300000';
  const unlock = createButton('Unlock');
  const lock = createButton('Lock');
  lock.hidden = true;
  const status = paragraph('', 'result');
  status.setAttribute('role', 'status');
  container.append(timeoutSelect, unlock, lock, status);
  return { container, session: { timeoutSelect, passphrase, unlock, lock, status } };
}

function bindSessionControls(view: SyncView): void {
  view.session.timeoutSelect.addEventListener('change', () => {
    void changeSessionTimeout(view);
  });
  view.session.unlock.addEventListener('click', () => {
    void unlockSession(view);
  });
  view.session.lock.addEventListener('click', () => {
    void lockSession(view);
  });
}

async function changeSessionTimeout(view: SyncView): Promise<void> {
  clearRevealedValues(view.entries);
  const result = (await chrome.runtime.sendMessage({
    type: 'passmesh:set-timeout',
    timeoutMs: Number(view.session.timeoutSelect.value),
  })) as { ok?: boolean };
  view.session.status.textContent = result?.ok
    ? 'Timeout saved. Unlock again to use the new timeout.'
    : 'Could not save timeout.';
  if (view.session.timeoutSelect.value === '0')
    view.session.status.textContent = 'One-time use selected. Passphrase is requested for each fill and field reveal.';
  await refreshSessionState(view);
}

async function unlockSession(view: SyncView): Promise<void> {
  const session = view.session;
  const secret = session.passphrase.value;
  session.passphrase.value = '';
  if (!secret) {
    session.status.textContent = 'Enter your secret key passphrase.';
    return;
  }
  session.unlock.disabled = true;
  try {
    const result = (await chrome.runtime.sendMessage({ type: 'passmesh:unlock', passphrase: secret })) as {
      ok?: unknown;
    };
    if (result?.ok === true) {
      session.status.textContent = 'Secret key unlocked.';
      session.unlock.hidden = true;
      session.passphrase.hidden = true;
      session.lock.hidden = false;
    } else {
      session.status.textContent = 'Could not unlock the secret key.';
    }
  } catch {
    session.status.textContent = 'Could not unlock the secret key.';
  } finally {
    session.unlock.disabled = false;
    session.passphrase.value = '';
  }
}

async function lockSession(view: SyncView): Promise<void> {
  const session = view.session;
  clearRevealedValues(view.entries);
  session.lock.disabled = true;
  try {
    const result = (await chrome.runtime.sendMessage({ type: 'passmesh:lock' })) as { ok?: unknown };
    if (result?.ok === true) {
      session.status.textContent = 'Secret key locked.';
      session.lock.hidden = true;
      session.passphrase.hidden = false;
      session.unlock.hidden = false;
    } else {
      session.status.textContent = 'Could not lock the secret key.';
    }
  } catch {
    session.status.textContent = 'Could not lock the secret key.';
  } finally {
    session.lock.disabled = false;
  }
}

async function refreshSessionState(view: SyncView): Promise<void> {
  const { timeoutSelect, unlock, passphrase, lock, status } = view.session;
  try {
    const value = await chrome.runtime.sendMessage({ type: 'passmesh:session-state' });
    const result = value as { ok?: unknown; unlocked?: unknown; timeoutMs?: unknown };
    if (typeof result?.timeoutMs === 'number') timeoutSelect.value = String(result.timeoutMs);
    if (timeoutSelect.value === '0') {
      status.textContent = 'One-time use is active. Passphrase is requested for each fill and field reveal.';
      unlock.hidden = true;
      passphrase.hidden = true;
      lock.hidden = true;
      return;
    }
    const isUnlocked = result?.ok === true && result.unlocked === true;
    if (isUnlocked)
      status.textContent = `Secret key is unlocked for up to ${Number(timeoutSelect.value) / 60_000} minute(s).`;
    else status.textContent = 'Secret key is locked.';
    unlock.hidden = isUnlocked;
    passphrase.hidden = isUnlocked;
    lock.hidden = !isUnlocked;
  } catch {
    status.textContent = 'Secret key state is unavailable.';
    unlock.hidden = false;
    passphrase.hidden = false;
    lock.hidden = true;
  }
}

function createResetButton(view: SyncView): HTMLButtonElement {
  const reset = createButton('Remove this browser device', 'secondary');
  reset.addEventListener('click', () => {
    void resetDevice(view, reset);
  });
  return reset;
}

async function resetDevice(view: SyncView, reset: HTMLButtonElement): Promise<void> {
  if (
    !window.confirm(
      'Remove this browser’s local keys, token, rollback state and origin mappings? The master must also revoke this device.',
    )
  )
    return;
  reset.disabled = true;
  const result = (await chrome.runtime.sendMessage({ type: 'passmesh:reset' })) as { ok?: boolean; guidance?: string };
  if (result?.ok) {
    app.replaceChildren(
      paragraph(result.guidance ?? 'Local enrollment removed. Revoke this device in the master vault.', 'result'),
    );
  } else {
    view.status.textContent = 'Device removal failed. This reader remains locked; try again.';
    reset.disabled = false;
  }
}

async function renderOriginMappings(parent: HTMLElement, catalog: CatalogEntryView[]): Promise<void> {
  const section = document.createElement('section');
  section.append(paragraph('LOCAL ORIGIN MAPPINGS', 'eyebrow'));
  const origin = labeledInput(section, 'Exact HTTPS origin', 'url');
  origin.placeholder = 'https://example.com';
  const normalized = paragraph('', 'hint');
  const destination = createMappingDestination(catalog);
  const confirm = createButton('Map entry to this origin');
  const status = paragraph('', 'result');
  status.setAttribute('role', 'status');
  origin.addEventListener('input', () => {
    const parsed = exactHttpsOrigin(origin.value);
    normalized.textContent =
      parsed === null
        ? 'Enter an HTTPS origin without a path, query, fragment or credentials.'
        : `Confirm destination: ${parsed}`;
  });
  const mappings = document.createElement('ul');
  confirm.addEventListener('click', () => {
    void saveMapping(origin, destination, status, mappings, catalog);
  });
  section.append(destination, normalized, confirm, status, mappings);
  parent.append(section);
  await refreshMappingList(mappings, catalog, status);
}

function createMappingDestination(catalog: CatalogEntryView[]): HTMLSelectElement {
  const destination = document.createElement('select');
  destination.setAttribute('aria-label', 'Entry for this origin');
  for (const entry of catalog) {
    const option = document.createElement('option');
    option.value = entry.id;
    option.textContent = entry.path;
    destination.append(option);
  }
  return destination;
}

async function refreshMappingList(
  mappings: HTMLUListElement,
  catalog: CatalogEntryView[],
  status: HTMLParagraphElement,
): Promise<void> {
  mappings.replaceChildren();
  try {
    const response = (await chrome.runtime.sendMessage({ type: 'passmesh:origin-mappings' })) as unknown;
    const rows = parseOriginMappings(response, catalog);
    if (rows === null) {
      mappings.append(paragraph('Could not load local origin mappings.', 'result'));
      return;
    }
    for (const row of rows) mappings.append(createMappingRow(row, status, mappings, catalog));
  } catch {
    mappings.append(paragraph('Could not load local origin mappings.', 'result'));
  }
}

function createMappingRow(
  row: OriginMappingView,
  status: HTMLParagraphElement,
  mappings: HTMLUListElement,
  catalog: CatalogEntryView[],
): HTMLLIElement {
  const item = document.createElement('li');
  item.append(paragraph(`${row.origin} → ${row.entryPath}`));
  const remove = createButton('Remove mapping');
  remove.addEventListener('click', () => {
    void removeMapping(row, status, mappings, catalog);
  });
  item.append(remove);
  return item;
}

async function removeMapping(
  row: OriginMappingView,
  status: HTMLParagraphElement,
  mappings: HTMLUListElement,
  catalog: CatalogEntryView[],
): Promise<void> {
  const result = (await chrome.runtime.sendMessage({
    type: 'passmesh:remove-origin-mapping',
    origin: row.origin,
    entryId: row.entryId,
  })) as { ok?: unknown };
  status.textContent = result?.ok === true ? 'Mapping removed.' : 'Could not remove mapping.';
  if (result?.ok === true) await refreshMappingList(mappings, catalog, status);
}

async function saveMapping(
  origin: HTMLInputElement,
  destination: HTMLSelectElement,
  status: HTMLParagraphElement,
  mappings: HTMLUListElement,
  catalog: CatalogEntryView[],
): Promise<void> {
  const canonical = exactHttpsOrigin(origin.value);
  if (canonical === null) {
    status.textContent = 'Choose a valid HTTPS origin and verified entry.';
    return;
  }
  const entry = catalog.find((item) => item.id === destination.value);
  if (entry === undefined) {
    status.textContent = 'Choose a valid HTTPS origin and verified entry.';
    return;
  }
  status.textContent = `Saving mapping for ${canonical}…`;
  const result = (await chrome.runtime.sendMessage({
    type: 'passmesh:set-origin-mapping',
    origin: canonical,
    entryId: destination.value,
  })) as { ok?: unknown };
  status.textContent = result?.ok === true ? `Mapped ${entry.path} to ${canonical}.` : 'Could not save this mapping.';
  if (result?.ok === true) await refreshMappingList(mappings, catalog, status);
}

function exactHttpsOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (
      url.protocol !== 'https:' ||
      url.username !== '' ||
      url.password !== '' ||
      url.pathname !== '/' ||
      url.search !== '' ||
      url.hash !== ''
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

function parseOriginMappings(value: unknown, catalog: CatalogEntryView[]): OriginMappingView[] | null {
  if (!isRecord(value)) return null;
  if (value.ok !== true) return null;
  if (!Array.isArray(value.mappings)) return null;
  if (value.mappings.length > 10000) return null;
  return parseOriginMappingRows(value.mappings, catalog);
}

function parseOriginMappingRows(candidates: unknown[], catalog: CatalogEntryView[]): OriginMappingView[] | null {
  const rows: OriginMappingView[] = [];
  for (const candidate of candidates) {
    const row = parseOriginMappingRow(candidate);
    if (row === null) return null;
    const entry = catalog.find((item) => item.id === row.entryId && item.path === row.entryPath);
    if (entry === undefined) continue;
    rows.push({ origin: row.origin, entryId: entry.id, entryPath: entry.path });
  }
  return rows;
}

function parseOriginMappingRow(candidate: unknown): OriginMappingView | null {
  if (!isRecord(candidate)) return null;
  const origin = candidate.origin;
  const entryId = candidate.entryId;
  const entryPath = candidate.entryPath;
  if (typeof origin !== 'string') return null;
  if (exactHttpsOrigin(origin) !== origin) return null;
  if (typeof entryId !== 'string') return null;
  if (typeof entryPath !== 'string') return null;
  return { origin, entryId, entryPath };
}

function parseCatalogView(value: unknown): CatalogEntryView[] | null {
  if (!isRecord(value)) return null;
  if (value.ok !== true) return null;
  if (!Array.isArray(value.entries)) return null;
  if (value.entries.length > 10000) return null;
  return parseCatalogEntries(value.entries);
}

function parseCatalogEntries(candidates: unknown[]): CatalogEntryView[] | null {
  const entries: CatalogEntryView[] = [];
  const ids = new Set<string>();
  for (const candidate of candidates) {
    const entry = parseCatalogEntryView(candidate);
    if (entry === null) return null;
    if (ids.has(entry.id)) return null;
    ids.add(entry.id);
    entries.push(entry);
  }
  return entries;
}

function parseCatalogEntryView(candidate: unknown): CatalogEntryView | null {
  if (!isRecord(candidate)) return null;
  const id = candidate.id;
  const path = candidate.path;
  if (typeof id !== 'string') return null;
  if (!UUID.test(id)) return null;
  if (typeof path !== 'string') return null;
  if (path.length === 0 || path.length > 1024) return null;
  const fields = parseCatalogFields(candidate.fields);
  if (fields === null) return null;
  return { id, path, fields };
}

function parseCatalogFields(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length > 256) return null;
  if (!value.every((field) => typeof field === 'string' && field.length > 0 && field.length <= 128)) return null;
  return value as string[];
}

function labeledInput(parent: HTMLElement, label: string, type: string): HTMLInputElement {
  const wrapper = document.createElement('label');
  wrapper.append(document.createTextNode(label));
  const input = document.createElement('input');
  input.type = type;
  input.autocomplete = 'off';
  wrapper.append(input);
  parent.append(wrapper);
  return input;
}

function clearRevealedValues(parent: HTMLElement): void {
  for (const input of parent.querySelectorAll<HTMLInputElement>('input[aria-label$=" value"]')) {
    input.value = '';
    input.disabled = true;
    input.type = 'password';
  }
  for (const button of parent.querySelectorAll('button'))
    if (button.textContent === 'Copied') button.textContent = 'Copy';
}

function armValueCleanup(
  value: HTMLInputElement,
  timeoutMs: number,
  reveal: HTMLButtonElement,
  copy: HTMLButtonElement,
): void {
  window.setTimeout(
    () => {
      value.value = '';
      value.disabled = true;
      value.type = 'password';
      reveal.textContent = 'Reveal';
      copy.disabled = true;
      copy.textContent = 'Copy';
    },
    Math.min(timeoutMs, 15 * 60_000),
  );
}

function httpsOrigin(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

function siteScriptId(origin: string): string {
  return `passmesh-${Array.from(new TextEncoder().encode(origin), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function sitePattern(origin: string): string {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

void render();
