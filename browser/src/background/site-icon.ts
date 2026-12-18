// Only invoked for a verified entry's explicitly linked origin.
const MAX_BYTES = 512 * 1024;
const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon']);

export async function downloadSiteIcon(origin: string): Promise<{ data: string; mime: string }> {
  validateOrigin(origin);
  const response = await fetch(new URL('/favicon.ico', origin), {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok || response.body === null) throw new Error('Could not download icon');
  const mime = iconMime(response);
  return { data: await readIconBody(response.body), mime };
}

function validateOrigin(origin: string): void {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password)
    throw new Error('Invalid site');
}

function iconMime(response: Response): string {
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!TYPES.has(mime)) throw new Error('Unsupported icon type');
  return mime;
}

async function readIconBody(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BYTES) throw new Error('Icon too large');
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel();
  }
  let binary = '';
  for (const chunk of chunks) for (const byte of chunk) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function storeEntryIcon(entryId: string, image: string | null): Promise<void> {
  const key = 'passmesh.entry-icons.v1';
  const stored: unknown = (await chrome.storage.local.get(key))[key];
  if (stored !== undefined && (typeof stored !== 'object' || stored === null || Array.isArray(stored)))
    throw new Error('invalid icons');
  const icons = { ...(stored as Record<string, unknown> | undefined) };
  if (image === null) delete icons[entryId];
  else icons[entryId] = image;
  await chrome.storage.local.set({ [key]: icons });
}
