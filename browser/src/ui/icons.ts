// Decorative popup icons, based on the local UI preview. Shapes are static;
// entry names are only used to select from this fixed set.
const paths = {
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  open: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0M12 14v3"/>',
  gear: '<path d="M9 3l.7-1h4.6l.7 2 2 .9 2-.4 2.3 4-1.5 1.6v3.8l1.5 1.6-2.3 4-2-.4-2 .9-.7 2H9.7L9 20l-2-.9-2 .4-2.3-4 1.5-1.6v-3.8L2.7 8.5l2.3-4 2 .4L9 4z"/><circle cx="12" cy="12" r="3.3"/>',
  key: '<circle cx="16" cy="8" r="5"/><path d="M12.5 11.5 3 21v-4l2-2h3v-3l2-2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.1"/>',
  shield: '<path d="M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8.5 12l2.4 2.4 4.8-5"/>',
  sync: '<path d="M3 11a9 9 0 0 1 15-6l3 3m0-5v5h-5M21 13a9 9 0 0 1-15 6l-3-3m0 5v-5h5"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  eye: '<path d="M2 12Q12-4 22 12 12 28 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  hide: '<path d="m3 3 18 18M10 5q7-1 12 7l-3 4M6 6q-2 2-4 6 6 10 15 6M9 9a4 4 0 0 0 6 6"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4q0-2-2-2H5Q3 2 3 4v10q0 2 2 2"/>',
  note: '<path d="M5 3h10l4 4v14H5zM14 3v5h5M9 12h6M9 16h4"/>',
  spotify:
    '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="M5.5 9q7-2.5 13 1M6.5 12.5q6-2 11 1M7.5 16q5-1.5 9 .5" stroke="#14281e" stroke-width="1.7"/>',
  netflix: '<path d="M6 21V3h4l4 10V3h4v18h-4L10 11v10Z" fill="currentColor" stroke="none"/>',
  send: '<path fill="#3ba8e9" stroke="none" d="M2 8h7V1h7v7h6v8h-7v7H8v-7H2z"/><path fill="#86d8ff" stroke="none" d="M9 8h7v8H9z"/><path fill="#2273c2" stroke="none" d="M2 16h7v7H2zM16 1h6v7h-6z"/>',
} as const;

export type IconName = keyof typeof paths;

export function icon(name: IconName): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = paths[name];
  return svg;
}

export function entryIcon(path: string, fields: string[]): HTMLElement {
  const name = path.split('/').pop()?.toLowerCase();
  const kind = name === 'spotify' || name === 'netflix' ? name : fields.includes('password') ? 'key' : 'note';
  const tile = document.createElement('span');
  tile.className = `entry-icon icon-${kind}`;
  tile.append(icon(kind));
  return tile;
}

export function setIcon(button: HTMLElement, name: IconName, label?: string): void {
  button.replaceChildren(icon(name));
  if (label) button.append(document.createTextNode(` ${label}`));
}
