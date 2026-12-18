// Trusted account selection. It is the only place that sees candidate labels,
// and selecting one is the only way to authorize a fill.
import type { FillResult, PendingView } from '../shared/messages.js';

const app = document.getElementById('app') as HTMLElement;
const REPOSITORY_DRAFT = 'passmesh.enrollment.repositoryDraft';

function paragraph(text: string, className?: string): HTMLParagraphElement {
  const p = document.createElement('p');
  p.textContent = text;
  if (className !== undefined) p.className = className;
  return p;
}

function describe(result: FillResult): string {
  return result.ok ? `Filled: ${result.filled.join(', ')}.` : `Not filled (${result.reason}).`;
}

async function render(): Promise<void> {
  app.replaceChildren();
  await renderEnrollment();
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const access = document.createElement('section');
  access.className = 'card site-access';
  access.append(paragraph('SITE ACCESS', 'eyebrow'), paragraph('Choose where to fill', 'subheading'));
  access.append(paragraph('Enable access for one HTTPS site at a time. Browser permissions apply to this hostname on every port; passmesh matches credentials to the exact origin.'));
  const site = document.createElement('input');
  site.type = 'url';
  site.placeholder = 'https://example.com';
  site.setAttribute('aria-label', 'HTTPS site origin');
  site.value = httpsOrigin(activeTab?.url) ?? '';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.textContent = 'Enable site access';
  const initialOrigin = httpsOrigin(site.value);
  if (initialOrigin !== null && await chrome.permissions.contains({ origins: [sitePattern(initialOrigin)] })) {
    toggle.textContent = 'Disable site access';
  }
  toggle.addEventListener('click', async () => {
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
  });
  access.append(site, toggle);
  app.append(access);
  const view = (await chrome.runtime.sendMessage({ type: 'passmesh:get-pending' })) as PendingView | null;
  if (view === null) {
    app.append(paragraph('No fill request. Click the passmesh icon in a login field first.'));
    return;
  }
  app.append(paragraph(`Fill ${view.fields.join(', ')} on`), paragraph(view.origin, 'origin'));
  if (view.inFrame) app.append(paragraph('(in a same-origin frame)'));
  const list = document.createElement('ul');
  for (const candidate of view.candidates) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = candidate.label;
    button.dataset['entryId'] = candidate.entryId;
    button.addEventListener('click', async () => {
      const state = await chrome.runtime.sendMessage({ type: 'passmesh:session-state' }) as { timeoutMs?: number; unlocked?: boolean };
      const passphrase = state.timeoutMs === 0 ? window.prompt('Enter the secret key passphrase for this one-time fill:') : null;
      if (state.timeoutMs === 0 && passphrase === null) return;
      for (const b of list.querySelectorAll('button')) b.disabled = true;
      const result = (await chrome.runtime.sendMessage({
        type: 'passmesh:authorize',
        requestId: view.requestId,
        entryId: candidate.entryId,
        ...(passphrase === null ? {} : { passphrase }),
      })) as FillResult;
      app.append(paragraph(describe(result), 'result'));
    });
    const item = document.createElement('li');
    item.append(button);
    list.append(item);
  }
  app.append(list);
}

async function renderEnrollment(): Promise<void> {
  const section = document.createElement('section');
  section.className = 'card setup';
  const state = await chrome.runtime.sendMessage({ type: 'passmesh:enrollment-state' }) as EnrollmentView | null;
  if (state !== null) {
    section.append(paragraph('READER SETUP', 'eyebrow'), paragraph('Your request is ready', 'heading'));
    await showEnrollmentRequest(section, state);
    app.append(section);
    return;
  }

  const progress = paragraph('', 'eyebrow');
  const heading = paragraph('', 'heading');
  const intro = paragraph('', 'description');
  const steps = document.createElement('div');
  const actions = document.createElement('div');
  actions.className = 'actions';
  const back = document.createElement('button');
  back.type = 'button'; back.textContent = 'Back'; back.className = 'secondary';
  const next = document.createElement('button');
  next.type = 'button'; next.textContent = 'Continue'; next.className = 'primary';
  const error = paragraph('', 'error');
  error.setAttribute('role', 'status');
  const panels = Array.from({ length: 3 }, () => document.createElement('div'));
  for (const panel of panels) panel.className = 'fields';
  const repository = labeledInput(panels[0]!, 'GitHub repository (owner/repo or URL)', 'text');
  repository.placeholder = 'owner / repository';
  const savedDraft = (await chrome.storage.session.get(REPOSITORY_DRAFT))[REPOSITORY_DRAFT];
  if (typeof savedDraft === 'string') repository.value = savedDraft;
  repository.addEventListener('input', () => {
    void chrome.storage.session.set({ [REPOSITORY_DRAFT]: repository.value }).catch(() => {
      error.textContent = 'Could not save the repository for this browser session.';
    });
  });
  const token = labeledInput(panels[0]!, 'Fine-grained GitHub token (Contents: read only)', 'password');
  token.placeholder = 'GitHub token';
  panels[0]!.append(paragraph('Use a token limited to this repository with read-only Contents access.', 'hint'));
  const tokenLink = document.createElement('a');
  tokenLink.href = 'https://github.com/settings/personal-access-tokens/new';
  tokenLink.target = '_blank';
  tokenLink.rel = 'noopener noreferrer';
  tokenLink.textContent = 'Create a fine-grained token ↗';
  panels[0]!.append(tokenLink);
  const device = labeledInput(panels[1]!, 'Device name', 'text');
  device.placeholder = 'e.g. Work laptop';
  const group = labeledInput(panels[1]!, 'Requested group (optional)', 'text');
  group.placeholder = 'e.g. personal';
  const passphrase = labeledInput(panels[2]!, 'Secret key passphrase', 'password');
  const confirm = labeledInput(panels[2]!, 'Confirm secret key passphrase', 'password');
  panels[2]!.append(paragraph('The token and catalog key are stored in this browser profile. Someone with access to the profile may be able to read them.', 'hint'));
  steps.append(...panels);
  actions.append(back, next);
  section.append(progress, heading, intro, steps, error, actions);
  app.append(section);
  let step = 0;
  const titles = ['Connect your vault', 'Name this browser', 'Protect your secret key'];
  const descriptions = [
    'Start with the GitHub repository that holds your encrypted vault.',
    'Give this reader a recognizable name for the vault master.',
    'Choose a passphrase to protect this browser’s secret key.',
  ];
  function updateStep(): void {
    progress.textContent = `READER SETUP  /  ${step + 1} OF 3`;
    heading.textContent = titles[step]!;
    intro.textContent = descriptions[step]!;
    panels.forEach((panel, index) => { panel.hidden = index !== step; });
    back.hidden = step === 0;
    next.textContent = step === 2 ? 'Create enrollment request' : 'Continue';
    error.textContent = '';
  }
  back.addEventListener('click', () => { if (step > 0) { step--; updateStep(); } });
  next.addEventListener('click', async () => {
    if (step === 0 && (!repository.value.trim() || !token.value.trim())) {
      error.textContent = 'Enter a repository and token to continue.'; return;
    }
    if (step === 1 && !device.value.trim()) {
      error.textContent = 'Enter a device name to continue.'; return;
    }
    if (step < 2) { step++; updateStep(); return; }
    if (!passphrase.value || passphrase.value !== confirm.value) {
      error.textContent = 'Enter matching passphrases to continue.'; return;
    }
    next.disabled = true;
    next.textContent = 'Creating request…';
    error.textContent = '';
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'passmesh:enroll', repository: repository.value, token: token.value,
        deviceName: device.value, group: group.value, passphrase: passphrase.value,
        confirmPassphrase: confirm.value,
      }) as { ok: boolean; request?: EnrollmentView; error?: string };
      if (result.ok && result.request !== undefined) {
        token.value = ''; passphrase.value = ''; confirm.value = '';
        section.replaceChildren(paragraph('READER SETUP  /  REQUEST READY', 'eyebrow'), paragraph('Share your request', 'heading'));
        await showEnrollmentRequest(section, result.request);
        try {
          await chrome.storage.session.remove(REPOSITORY_DRAFT);
        } catch {
          section.append(paragraph('Could not clear the repository draft from this browser session.', 'error'));
        }
      } else {
        error.textContent = 'Setup details were not accepted. Check the repository, token and matching passphrases.';
      }
    } catch {
      error.textContent = 'Could not save setup. Try again.';
    } finally {
      passphrase.value = ''; confirm.value = '';
      next.disabled = false;
      next.textContent = 'Create enrollment request';
    }
  });
  updateStep();
}

async function showEnrollmentRequest(section: HTMLElement, state: EnrollmentView): Promise<void> {
  section.append(paragraph(`Enrollment request ready for ${state.repository}. Run the copied command on the vault master and compare code ${state.requestCode}.`));
  const request = document.createElement('textarea');
  request.readOnly = true;
  request.setAttribute('aria-label', 'Public enrollment request');
  request.value = state.requestText;
  section.append(request);
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy command';
  copy.addEventListener('click', async () => {
    await navigator.clipboard.writeText(`passmesh device add ${state.requestText}`);
    copy.textContent = 'Command copied';
  });
  section.append(copy);
  const fingerprint = labeledInput(section, 'Master fingerprint from a trusted channel', 'text');
  fingerprint.value = state.masterFingerprint ?? '';
  const pin = document.createElement('button');
  pin.type = 'button';
  pin.textContent = 'Pin master fingerprint';
  pin.addEventListener('click', async () => {
    const result = await chrome.runtime.sendMessage({ type: 'passmesh:pin-master', fingerprint: fingerprint.value }) as { ok: boolean; state?: string };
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
  const status = paragraph('Master fingerprint pinned. Sync the catalog when the master has published this device.', 'result');
  status.setAttribute('role', 'status');
  const sync = document.createElement('button');
  sync.type = 'button';
  sync.textContent = 'Sync verified catalog';
  const browse = document.createElement('button');
  browse.type = 'button';
  browse.textContent = 'Show available entries';
  browse.disabled = true;
  const tokenBox = document.createElement('details');
  tokenBox.append(paragraph('Update GitHub token', 'eyebrow'));
  const tokenInput = labeledInput(tokenBox, 'Replacement fine-grained token', 'password');
  tokenInput.autocomplete = 'new-password';
  const saveToken = document.createElement('button');
  saveToken.type = 'button'; saveToken.textContent = 'Save token';
  saveToken.addEventListener('click', async () => {
    const token = tokenInput.value;
    tokenInput.value = '';
    saveToken.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'passmesh:replace-token', token }) as { ok?: boolean };
      status.textContent = result?.ok ? 'Token updated. Sync to verify repository access.' : 'Token was not accepted.';
    } catch { status.textContent = 'Could not update token.'; }
    finally { saveToken.disabled = false; tokenInput.value = ''; }
  });
  tokenBox.append(saveToken);
  const entries = document.createElement('div');
  entries.setAttribute('aria-live', 'polite');
  let catalogFresh = false;
  let viewEpoch = 0;
  let verifiedCatalog: CatalogEntryView[] | null = null;
  sync.addEventListener('click', async () => {
    clearRevealedValues(entries);
    sync.disabled = true;
    catalogFresh = false;
    verifiedCatalog = null;
    viewEpoch++;
    browse.disabled = true;
    entries.replaceChildren();
    entries.append(paragraph('Catalog view cleared while sync runs.', 'hint'));
    status.textContent = 'Checking the catalog…';
    try {
      const result = await chrome.runtime.sendMessage({ type: 'passmesh:sync' }) as { ok?: unknown; status?: unknown };
      if (result?.ok === true && result.status === 'synced') {
        catalogFresh = true;
        browse.disabled = false;
        status.textContent = 'Catalog verified. You can browse available entries.';
      } else if (result?.status === 'pending') {
        status.textContent = 'No published catalog is ready yet. Try again after the master publishes.';
      } else {
        status.textContent = 'Catalog sync could not be completed.';
      }
    } catch {
      status.textContent = 'Catalog sync could not be completed.';
    } finally {
      sync.disabled = false;
      await refreshSessionState();
    }
  });
  browse.addEventListener('click', async () => {
    if (!catalogFresh) return;
    const requestEpoch = viewEpoch;
    browse.disabled = true;
    entries.replaceChildren();
    try {
      const result = await chrome.runtime.sendMessage({ type: 'passmesh:catalog' }) as unknown;
      if (requestEpoch !== viewEpoch || !catalogFresh) return;
      const catalog = parseCatalogView(result);
      if (catalog === null) {
        verifiedCatalog = null;
        entries.append(paragraph('Verified catalog is not available. Sync again and try once more.', 'result'));
      } else if (catalog.length === 0) {
        verifiedCatalog = catalog;
        entries.append(paragraph('No entries are available to this device.', 'result'));
      } else {
        verifiedCatalog = catalog;
        const search = document.createElement('input');
        search.type = 'search'; search.placeholder = 'Search entry names';
        search.setAttribute('aria-label', 'Search entries by name');
        const list = document.createElement('ul');
        for (const entry of catalog) {
          const item = document.createElement('li');
          item.append(paragraph(entry.path));
          if (entry.fields.length > 0) item.append(paragraph(`Fields: ${entry.fields.join(', ')}`, 'hint'));
          const detail = document.createElement('div');
          for (const fieldName of entry.fields) {
            const row = document.createElement('div');
            row.append(paragraph(fieldName, 'eyebrow'));
            const value = document.createElement('input');
            value.type = 'password'; value.readOnly = true; value.disabled = true;
            value.setAttribute('aria-label', `${fieldName} value`);
            const reveal = document.createElement('button'); reveal.type = 'button'; reveal.textContent = 'Reveal';
            const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = 'Copy'; copy.disabled = true;
            reveal.addEventListener('click', async () => {
              if (value.value) {
                value.type = value.type === 'password' ? 'text' : 'password';
                reveal.textContent = value.type === 'password' ? 'Reveal' : 'Hide';
                return;
              }
              reveal.disabled = true;
              const secret = timeoutSelect.value === '0' ? window.prompt('Enter the secret key passphrase for this one-time reveal:') : null;
              if (timeoutSelect.value === '0' && secret === null) { reveal.disabled = false; return; }
              const response = await chrome.runtime.sendMessage({ type: 'passmesh:read-field', entryId: entry.id, fieldName, passphrase: secret }) as { name?: string; value?: string } | null;
              if (response?.name === fieldName && typeof response.value === 'string') {
                const session = await chrome.runtime.sendMessage({ type: 'passmesh:session-state' }) as { timeoutMs?: number; expiresAt?: number };
                const expiresAt = session.timeoutMs === 0 ? Date.now() + 15_000 : (session.expiresAt ?? 0);
                const lifetime = Math.max(0, expiresAt - Date.now());
                if (lifetime === 0) {
                  status.textContent = 'The secret key session expired. Unlock again and retry.';
                  reveal.disabled = false;
                  return;
                }
                value.value = response.value; value.disabled = false; copy.disabled = false;
                value.type = 'text';
                reveal.textContent = 'Hide';
                armValueCleanup(value, lifetime, reveal, copy);
              } else { status.textContent = 'Unlock the secret key or enter a valid passphrase to reveal this field.'; }
              reveal.disabled = false;
            });
            copy.addEventListener('click', async () => { await navigator.clipboard.writeText(value.value); copy.textContent = 'Copied'; });
            row.append(value, reveal, copy); detail.append(row);
          }
          item.append(detail);
          item.dataset['entryPath'] = entry.path.toLowerCase();
          list.append(item);
        }
        search.addEventListener('input', () => {
          const query = search.value.trim().toLowerCase();
          for (const item of list.querySelectorAll<HTMLLIElement>('li')) item.hidden = !item.dataset['entryPath']?.includes(query);
        });
        entries.append(search, list);
        await renderOriginMappings(entries, catalog);
      }
    } catch {
      if (requestEpoch !== viewEpoch) return;
      entries.append(paragraph('Verified catalog is not available. Sync again and try once more.', 'result'));
    } finally {
      if (requestEpoch === viewEpoch) browse.disabled = !catalogFresh;
    }
  });
  const session = document.createElement('div');
  session.className = 'fields';
  const timeoutSelect = document.createElement('select');
  timeoutSelect.setAttribute('aria-label', 'Secret key timeout');
  for (const [value, label] of [['0', 'One-time use'], ['60000', '1 minute'], ['300000', '5 minutes'], ['900000', '15 minutes']] as const) {
    const option = document.createElement('option'); option.value = value; option.textContent = label; timeoutSelect.append(option);
  }
  timeoutSelect.value = '300000';
  timeoutSelect.addEventListener('change', async () => {
    clearRevealedValues(entries);
    const result = await chrome.runtime.sendMessage({ type: 'passmesh:set-timeout', timeoutMs: Number(timeoutSelect.value) }) as { ok?: boolean };
    sessionStatus.textContent = result?.ok ? 'Timeout saved. Unlock again to use the new timeout.' : 'Could not save timeout.';
    if (timeoutSelect.value === '0') sessionStatus.textContent = 'One-time use selected. Passphrase is requested for each fill and field reveal.';
    await refreshSessionState();
  });
  const passphrase = labeledInput(session, 'Secret key passphrase to unlock', 'password');
  const unlock = document.createElement('button');
  unlock.type = 'button';
  unlock.textContent = 'Unlock';
  const lock = document.createElement('button');
  lock.type = 'button';
  lock.textContent = 'Lock';
  lock.hidden = true;
  const sessionStatus = paragraph('', 'result');
  sessionStatus.setAttribute('role', 'status');
  unlock.addEventListener('click', async () => {
    const secret = passphrase.value;
    passphrase.value = '';
    if (!secret) {
      sessionStatus.textContent = 'Enter your secret key passphrase.';
      return;
    }
    unlock.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'passmesh:unlock', passphrase: secret }) as { ok?: unknown };
      if (result?.ok === true) {
        sessionStatus.textContent = 'Secret key unlocked.';
        unlock.hidden = true;
        passphrase.hidden = true;
        lock.hidden = false;
      } else {
        sessionStatus.textContent = 'Could not unlock the secret key.';
      }
    } catch {
      sessionStatus.textContent = 'Could not unlock the secret key.';
    } finally {
      unlock.disabled = false;
      passphrase.value = '';
    }
  });
  lock.addEventListener('click', async () => {
    clearRevealedValues(entries);
    lock.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'passmesh:lock' }) as { ok?: unknown };
      if (result?.ok === true) {
        sessionStatus.textContent = 'Secret key locked.';
        lock.hidden = true;
        passphrase.hidden = false;
        unlock.hidden = false;
      } else {
        sessionStatus.textContent = 'Could not lock the secret key.';
      }
    } catch {
      sessionStatus.textContent = 'Could not lock the secret key.';
    } finally {
      lock.disabled = false;
    }
  });
  session.append(timeoutSelect, unlock, lock, sessionStatus);
  async function refreshSessionState(): Promise<void> {
    try {
      const value = await chrome.runtime.sendMessage({ type: 'passmesh:session-state' });
      const result = value as { ok?: unknown; unlocked?: unknown; timeoutMs?: unknown };
      if (typeof result?.timeoutMs === 'number') timeoutSelect.value = String(result.timeoutMs);
      if (timeoutSelect.value === '0') {
        sessionStatus.textContent = 'One-time use is active. Passphrase is requested for each fill and field reveal.';
        unlock.hidden = true; passphrase.hidden = true; lock.hidden = true;
        return;
      }
      const isUnlocked = result?.ok === true && result.unlocked === true;
      if (isUnlocked) sessionStatus.textContent = `Secret key is unlocked for up to ${Number(timeoutSelect.value) / 60_000} minute(s).`;
      else sessionStatus.textContent = 'Secret key is locked.';
      unlock.hidden = isUnlocked;
      passphrase.hidden = isUnlocked;
      lock.hidden = !isUnlocked;
    } catch {
      sessionStatus.textContent = 'Secret key state is unavailable.';
      unlock.hidden = false;
      passphrase.hidden = false;
      lock.hidden = true;
    }
  }
  void refreshSessionState();
  const reset = document.createElement('button');
  reset.type = 'button'; reset.className = 'secondary'; reset.textContent = 'Remove this browser device';
  reset.addEventListener('click', async () => {
    if (!window.confirm('Remove this browser’s local keys, token, rollback state and origin mappings? The master must also revoke this device.')) return;
    reset.disabled = true;
    const result = await chrome.runtime.sendMessage({ type: 'passmesh:reset' }) as { ok?: boolean; guidance?: string };
    if (result?.ok) app.replaceChildren(paragraph(result.guidance ?? 'Local enrollment removed. Revoke this device in the master vault.', 'result'));
    else { status.textContent = 'Device removal failed. This reader remains locked; try again.'; reset.disabled = false; }
  });
  section.append(status, tokenBox, sync, browse, entries, paragraph('SECRET KEY', 'eyebrow'), session, reset);
}

type OriginMappingView = { origin: string; entryId: string; entryPath: string };

async function renderOriginMappings(parent: HTMLElement, catalog: CatalogEntryView[]): Promise<void> {
  const section = document.createElement('section');
  section.append(paragraph('LOCAL ORIGIN MAPPINGS', 'eyebrow'));
  const origin = labeledInput(section, 'Exact HTTPS origin', 'url');
  origin.placeholder = 'https://example.com';
  const normalized = paragraph('', 'hint');
  const destination = document.createElement('select');
  destination.setAttribute('aria-label', 'Entry for this origin');
  for (const entry of catalog) {
    const option = document.createElement('option');
    option.value = entry.id;
    option.textContent = entry.path;
    destination.append(option);
  }
  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.textContent = 'Map entry to this origin';
  const status = paragraph('', 'result');
  status.setAttribute('role', 'status');
  origin.addEventListener('input', () => {
    const parsed = exactHttpsOrigin(origin.value);
    normalized.textContent = parsed === null ? 'Enter an HTTPS origin without a path, query, fragment or credentials.' : `Confirm destination: ${parsed}`;
  });
  const mappings = document.createElement('ul');
  async function refresh(): Promise<void> {
    mappings.replaceChildren();
    try {
      const response = await chrome.runtime.sendMessage({ type: 'passmesh:origin-mappings' }) as unknown;
      const rows = parseOriginMappings(response, catalog);
      if (rows === null) {
        mappings.append(paragraph('Could not load local origin mappings.', 'result'));
        return;
      }
      for (const row of rows) {
        const item = document.createElement('li');
        item.append(paragraph(`${row.origin} → ${row.entryPath}`));
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove mapping';
        remove.addEventListener('click', async () => {
          const result = await chrome.runtime.sendMessage({ type: 'passmesh:remove-origin-mapping', origin: row.origin, entryId: row.entryId }) as { ok?: unknown };
          status.textContent = result?.ok === true ? 'Mapping removed.' : 'Could not remove mapping.';
          if (result?.ok === true) await refresh();
        });
        item.append(remove);
        mappings.append(item);
      }
    } catch {
      mappings.append(paragraph('Could not load local origin mappings.', 'result'));
    }
  }
  confirm.addEventListener('click', async () => {
    const canonical = exactHttpsOrigin(origin.value);
    if (canonical === null || !catalog.some((entry) => entry.id === destination.value)) {
      status.textContent = 'Choose a valid HTTPS origin and verified entry.';
      return;
    }
    status.textContent = `Saving mapping for ${canonical}…`;
    const result = await chrome.runtime.sendMessage({ type: 'passmesh:set-origin-mapping', origin: canonical, entryId: destination.value }) as { ok?: unknown };
    status.textContent = result?.ok === true ? `Mapped ${catalog.find((entry) => entry.id === destination.value)!.path} to ${canonical}.` : 'Could not save this mapping.';
    if (result?.ok === true) await refresh();
  });
  section.append(destination, normalized, confirm, status, mappings);
  parent.append(section);
  await refresh();
}

function exactHttpsOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function parseOriginMappings(value: unknown, catalog: CatalogEntryView[]): OriginMappingView[] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const result = value as Record<string, unknown>;
  if (result['ok'] !== true || !Array.isArray(result['mappings']) || result['mappings'].length > 10000) return null;
  const rows: OriginMappingView[] = [];
  for (const candidate of result['mappings']) {
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return null;
    const row = candidate as Record<string, unknown>;
    if (typeof row['origin'] !== 'string' || exactHttpsOrigin(row['origin']) !== row['origin'] || typeof row['entryId'] !== 'string' || typeof row['entryPath'] !== 'string') return null;
    const entry = catalog.find((item) => item.id === row['entryId'] && item.path === row['entryPath']);
    if (entry === undefined) continue;
    rows.push({ origin: row['origin'], entryId: entry.id, entryPath: entry.path });
  }
  return rows;
}

type CatalogEntryView = { id: string; path: string; fields: string[] };

function parseCatalogView(value: unknown): CatalogEntryView[] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const result = value as Record<string, unknown>;
  if (result['ok'] !== true || !Array.isArray(result['entries']) || result['entries'].length > 10000) return null;
  const entries: CatalogEntryView[] = [];
  const ids = new Set<string>();
  for (const candidate of result['entries']) {
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return null;
    const entry = candidate as Record<string, unknown>;
    if (typeof entry['id'] !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(entry['id'])) return null;
    if (ids.has(entry['id']) || typeof entry['path'] !== 'string' || entry['path'].length === 0 || entry['path'].length > 1024) return null;
    if (!Array.isArray(entry['fields']) || entry['fields'].length > 256 || !entry['fields'].every((field) => typeof field === 'string' && field.length > 0 && field.length <= 128)) return null;
    ids.add(entry['id']);
    entries.push({ id: entry['id'], path: entry['path'], fields: entry['fields'] as string[] });
  }
  return entries;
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
    input.value = ''; input.disabled = true; input.type = 'password';
  }
  for (const button of parent.querySelectorAll('button')) if (button.textContent === 'Copied') button.textContent = 'Copy';
}

function armValueCleanup(value: HTMLInputElement, timeoutMs: number, reveal: HTMLButtonElement, copy: HTMLButtonElement): void {
  window.setTimeout(() => {
    value.value = ''; value.disabled = true; value.type = 'password';
    reveal.textContent = 'Reveal'; copy.disabled = true; copy.textContent = 'Copy';
  }, Math.min(timeoutMs, 15 * 60_000));
}

type EnrollmentView = {
  repository: string;
  requestCode: string;
  requestText: string;
  masterFingerprint: string | null;
};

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
