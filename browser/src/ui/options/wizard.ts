// Setup steps 1-3: repository and token, device name, secret key passphrase.
// The result is a pending enrollment whose public request goes to the master.

import { SESSION_KEYS } from '../../shared/storage-keys.js';
import { isRecord, send } from '../api.js';
import { createButton, element, labeledInput, paragraph, statusLine } from '../dom.js';

export const TOTAL_STEPS = 5;
const REPOSITORY_DRAFT = SESSION_KEYS.repositoryDraft;
const STEPS = [
  { title: 'Connect your vault', intro: 'Start with the GitHub repository that holds your encrypted vault.' },
  { title: 'Name this browser', intro: 'Give this reader a recognizable name for the vault master.' },
  { title: 'Protect your secret key', intro: 'Choose a passphrase to protect this browser’s secret key.' },
] as const;

type Wizard = {
  progress: HTMLParagraphElement;
  heading: HTMLParagraphElement;
  intro: HTMLParagraphElement;
  panels: HTMLDivElement[];
  error: HTMLParagraphElement;
  back: HTMLButtonElement;
  next: HTMLButtonElement;
  inputs: Record<'repository' | 'token' | 'device' | 'group' | 'passphrase' | 'confirm', HTMLInputElement> & {
    access: HTMLSelectElement;
  };
  step: number;
  onEnrolled: (notice: string) => void;
};

export function stepHeader(step: number, title: string, intro: string): HTMLElement[] {
  return [
    paragraph(`SETUP  /  STEP ${step} OF ${TOTAL_STEPS}`, 'eyebrow'),
    paragraph(title, 'heading'),
    paragraph(intro, 'description'),
  ];
}

export async function renderWizard(app: HTMLElement, onEnrolled: (notice: string) => void): Promise<void> {
  const card = element('section', 'card');
  const panels = [element('div', 'fields'), element('div', 'fields'), element('div', 'fields')] as const;
  const inputs = { ...connectionInputs(panels[0]), ...deviceInputs(panels[1]), ...passphraseInputs(panels[2]) };
  const wizard: Wizard = {
    progress: paragraph('', 'eyebrow'),
    heading: paragraph('', 'heading'),
    intro: paragraph('', 'description'),
    panels: [...panels],
    error: statusLine('error'),
    back: createButton('Back', 'secondary'),
    next: createButton('Continue', 'primary'),
    inputs,
    step: 0,
    onEnrolled,
  };
  await loadRepositoryDraft(inputs.repository, wizard.error);
  const actions = element('div', 'actions');
  actions.append(wizard.back, wizard.next);
  card.append(wizard.progress, wizard.heading, wizard.intro, ...panels, wizard.error, actions);
  bindNavigation(wizard);
  app.replaceChildren(card);
  showStep(wizard);
}

function connectionInputs(panel: HTMLDivElement): Pick<Wizard['inputs'], 'repository' | 'token'> {
  const repository = labeledInput(panel, 'GitHub repository', 'text');
  repository.placeholder = 'https://github.com/my-user/passmesh-vault.git';
  const token = labeledInput(panel, 'Fine-grained access token', 'password');
  token.placeholder = 'github_pat_...';
  const permissionsHint = paragraph('', 'hint');
  permissionsHint.append(
    document.createTextNode('Select only your vault repository and grant the '),
    element('strong', undefined, 'Contents'),
    document.createTextNode(' permission (Read-only or Read and write).'),
  );
  const link = element('a', undefined, 'Create a fine-grained token ↗');
  link.textContent = 'Create a GitHub token ↗';
  link.href = 'https://github.com/settings/personal-access-tokens/new';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  panel.append(link, permissionsHint);
  return { repository, token };
}

function deviceInputs(panel: HTMLDivElement): Pick<Wizard['inputs'], 'device' | 'group' | 'access'> {
  const device = labeledInput(panel, 'Device name', 'text');
  device.placeholder = 'e.g. Work laptop';
  const group = labeledInput(panel, 'Requested group (optional)', 'text');
  group.placeholder = 'e.g. personal';
  const accessLabel = element('label', 'field');
  accessLabel.append(element('span', 'field-label', 'Access'));
  const access = document.createElement('select');
  access.className = 'text-input';
  for (const [value, label] of [
    ['read', 'Read only'],
    ['write', 'Read and write'],
  ] as const) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    access.append(option);
  }
  accessLabel.append(access);
  panel.append(
    accessLabel,
    paragraph(
      'Read and write lets this browser propose changes to entries it can read. The master must approve each change.',
      'hint',
    ),
  );
  return { device, group, access };
}

function passphraseInputs(panel: HTMLDivElement): Pick<Wizard['inputs'], 'passphrase' | 'confirm'> {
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

async function loadRepositoryDraft(repository: HTMLInputElement, error: HTMLParagraphElement): Promise<void> {
  const saved = (await chrome.storage.session.get(REPOSITORY_DRAFT))[REPOSITORY_DRAFT];
  if (typeof saved === 'string') repository.value = saved;
  repository.addEventListener('input', () => {
    void chrome.storage.session.set({ [REPOSITORY_DRAFT]: repository.value }).catch(() => {
      error.textContent = 'Could not save the repository for this browser session.';
    });
  });
}

function bindNavigation(wizard: Wizard): void {
  wizard.back.addEventListener('click', () => {
    wizard.step = Math.max(0, wizard.step - 1);
    showStep(wizard);
  });
  wizard.next.addEventListener('click', () => {
    void advance(wizard);
  });
}

function showStep(wizard: Wizard): void {
  const step = STEPS[wizard.step] ?? STEPS[0];
  wizard.progress.textContent = `SETUP  /  STEP ${wizard.step + 1} OF ${TOTAL_STEPS}`;
  wizard.heading.textContent = step.title;
  wizard.intro.textContent = step.intro;
  wizard.panels.forEach((panel, index) => {
    panel.hidden = index !== wizard.step;
  });
  wizard.back.hidden = wizard.step === 0;
  wizard.next.textContent = wizard.step === 2 ? 'Create enrollment request' : 'Continue';
  wizard.error.textContent = '';
}

function stepError(wizard: Wizard): string | null {
  const { repository, token, device, passphrase, confirm } = wizard.inputs;
  if (wizard.step === 0 && (!repository.value.trim() || !token.value.trim()))
    return 'Enter a repository and token to continue.';
  if (wizard.step === 1 && !device.value.trim()) return 'Enter a device name to continue.';
  if (wizard.step === 2 && (!passphrase.value || passphrase.value !== confirm.value))
    return 'Enter matching passphrases to continue.';
  return null;
}

async function advance(wizard: Wizard): Promise<void> {
  const error = stepError(wizard);
  if (error !== null) {
    wizard.error.textContent = error;
    return;
  }
  if (wizard.step < 2) {
    wizard.step++;
    showStep(wizard);
    return;
  }
  await submit(wizard);
}

async function submit(wizard: Wizard): Promise<void> {
  const { inputs } = wizard;
  wizard.next.disabled = true;
  wizard.next.textContent = 'Creating request…';
  const result = await send({
    type: 'passmesh:enroll',
    repository: inputs.repository.value,
    token: inputs.token.value,
    deviceName: inputs.device.value,
    group: inputs.group.value,
    access: inputs.access.value === 'write' ? 'write' : 'read',
    passphrase: inputs.passphrase.value,
    confirmPassphrase: inputs.confirm.value,
  }).catch(() => null);
  inputs.passphrase.value = '';
  inputs.confirm.value = '';
  wizard.next.disabled = false;
  wizard.next.textContent = 'Create enrollment request';
  if (!isRecord(result) || result.ok !== true) {
    wizard.error.textContent = 'Setup details were not accepted. Check the repository, token and matching passphrases.';
    return;
  }
  inputs.token.value = '';
  const notice = await chrome.storage.session.remove(REPOSITORY_DRAFT).then(
    () => '',
    () => 'Could not clear the repository draft from this browser session.',
  );
  wizard.onEnrolled(notice);
}
