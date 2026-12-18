// Small DOM builders shared by the popup and the options page. Text is always
// assigned with textContent so catalog names can never become markup.

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function paragraph(text: string, className?: string): HTMLParagraphElement {
  return element('p', className, text);
}

/** A polite live region for the result of one component's actions. */
export function statusLine(className = 'result'): HTMLParagraphElement {
  const status = paragraph('', className);
  status.setAttribute('role', 'status');
  return status;
}

export function createButton(text: string, className?: string): HTMLButtonElement {
  const button = element('button', className, text);
  button.type = 'button';
  return button;
}

export function labeledInput(parent: HTMLElement, label: string, type: string): HTMLInputElement {
  const wrapper = element('label', undefined, label);
  const input = element('input');
  input.type = type;
  input.autocomplete = 'off';
  wrapper.append(input);
  parent.append(wrapper);
  return input;
}

export function labeledSelect(
  parent: HTMLElement,
  label: string,
  options: ReadonlyArray<readonly [string, string]>,
): HTMLSelectElement {
  const wrapper = element('label', undefined, label);
  const select = element('select');
  for (const [value, text] of options) {
    const option = element('option', undefined, text);
    option.value = value;
    select.append(option);
  }
  wrapper.append(select);
  parent.append(wrapper);
  return select;
}

/** Shows a short confirmation on a button, then restores its label. */
export function flashLabel(button: HTMLButtonElement, text: string, restore: string): void {
  button.textContent = text;
  window.setTimeout(() => {
    if (button.textContent === text) button.textContent = restore;
  }, 1500);
}

/** The HTTPS origin of a page URL, or null for any other scheme. */
export function httpsOrigin(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** A user-typed origin: HTTPS, no credentials, path, query or fragment. */
export function exactHttpsOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
    if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
    return url.origin;
  } catch {
    return null;
  }
}
