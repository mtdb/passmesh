import { entryIcon } from '../icons.js';

// Common second-level registry labels under country-code domains. Without a
// bundled public suffix list, uncommon suffixes fall back to the last two labels.
const SECOND_LEVEL = new Set(['ac', 'co', 'com', 'edu', 'gov', 'net', 'org']);

export function domainName(hostname: string): string {
  const labels = hostname.toLowerCase().split('.').filter(Boolean);
  if (labels.length < 2 || /^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(':')) return hostname;
  const last = labels.at(-1) ?? '';
  const second = labels.at(-2) ?? '';
  if (last.length === 2 && SECOND_LEVEL.has(second) && labels.length > 2) return labels.at(-3) ?? second;
  return second;
}

/** Chrome serves the favicon from its local cache, never from the page's icon URL. */
export function siteIcon(hostname: string, pageUrl: string | null): HTMLElement {
  const tile = entryIcon(domainName(hostname));
  tile.classList.add('site-icon');
  tile.setAttribute('aria-hidden', 'true');
  if (!pageUrl) return tile;
  const url = new URL(chrome.runtime.getURL('/_favicon/'));
  url.searchParams.set('pageUrl', pageUrl);
  url.searchParams.set('size', '32');
  const image = document.createElement('img');
  image.alt = '';
  image.addEventListener('load', () => tile.replaceChildren(image), { once: true });
  image.src = url.href;
  return tile;
}
