// Trusted account selection. It is the only place that sees candidate labels,
// and selecting one is the only way to authorize a fill.
import type { FillResult, PendingView } from '../shared/messages.js';

const app = document.getElementById('app') as HTMLElement;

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
  const view = (await chrome.runtime.sendMessage({ type: 'passmesh:get-pending' })) as PendingView | null;
  app.replaceChildren();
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
      for (const b of list.querySelectorAll('button')) b.disabled = true;
      const result = (await chrome.runtime.sendMessage({
        type: 'passmesh:authorize',
        requestId: view.requestId,
        entryId: candidate.entryId,
      })) as FillResult;
      app.append(paragraph(describe(result), 'result'));
    });
    const item = document.createElement('li');
    item.append(button);
    list.append(item);
  }
  app.append(list);
}

void render();
