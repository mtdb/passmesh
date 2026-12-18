import { prepareIcon } from '../entry-icons.js';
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
function faviconUrl(pageUrl: string): string {
  const url = new URL(chrome.runtime.getURL('/_favicon/'));
  url.searchParams.set('pageUrl', pageUrl);
  url.searchParams.set('size', '32');
  return url.href;
}

/**
 * Icon order: a saved entry icon, then the site's cached favicon, then the
 * generated initial of `name`. The initial stays if the favicon does not load.
 */
export function preferredIcon(name: string, saved: string | undefined, pageUrl: string | null): HTMLElement {
  const tile = entryIcon(name, saved);
  if (saved || !pageUrl) return tile;
  const image = document.createElement('img');
  image.alt = '';
  image.addEventListener('load', () => tile.replaceChildren(image), { once: true });
  image.src = faviconUrl(pageUrl);
  return tile;
}

export function siteIcon(hostname: string, pageUrl: string | null, saved?: string): HTMLElement {
  const tile = preferredIcon(domainName(hostname), saved, pageUrl);
  tile.classList.add('site-icon');
  tile.setAttribute('aria-hidden', 'true');
  return tile;
}

/**
 * Re-encodes the cached favicon as a stored entry icon. The image comes from
 * the extension's own origin, so it makes no network request and the canvas
 * stays readable.
 */
export async function cachedFavicon(pageUrl: string): Promise<string> {
  const image = document.createElement('img');
  image.src = faviconUrl(pageUrl);
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('Image processing unavailable');
  context.drawImage(image, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (blob === null) throw new Error('Invalid favicon');
  return prepareIcon(blob);
}
