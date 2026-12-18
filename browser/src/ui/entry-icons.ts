// Device-local entry artwork. Imported images are decoded and re-encoded as
// small PNGs before storage; neither SVG nor arbitrary URLs are rendered.
const STORAGE_KEY = 'passmesh.entry-icons.v1';
const MAX_INPUT = 512 * 1024;
const MAX_STORED = 64 * 1024;
const ALLOWED = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon']);
const PNG_DATA = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

export type EntryIcons = Record<string, string>;

export async function loadEntryIcons(): Promise<EntryIcons> {
  const stored: unknown = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
  if (stored === undefined) return {};
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) throw new Error('Invalid icons');
  const entries = Object.entries(stored);
  if (entries.some(([, value]) => typeof value !== 'string' || value.length > MAX_STORED || !PNG_DATA.test(value)))
    throw new Error('Invalid icons');
  return Object.fromEntries(entries) as EntryIcons;
}

export async function saveEntryIcon(id: string, value: string | null): Promise<void> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'passmesh:set-entry-icon',
    entryId: id,
    image: value,
  });
  if (typeof response !== 'object' || response === null || !('ok' in response) || response.ok !== true)
    throw new Error('Could not save icon');
}

function validateDimensions(bitmap: ImageBitmap): void {
  if (bitmap.width > 4096 || bitmap.height > 4096 || bitmap.width === 0 || bitmap.height === 0)
    throw new Error('Invalid image size');
}

export async function prepareIcon(blob: Blob): Promise<string> {
  if (!ALLOWED.has(blob.type.toLowerCase()) || blob.size === 0 || blob.size > MAX_INPUT)
    throw new Error('Invalid image');
  const bitmap = await createImageBitmap(blob);
  try {
    validateDimensions(bitmap);
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('Image processing unavailable');
    const scale = Math.min(64 / bitmap.width, 64 / bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    context.drawImage(bitmap, (64 - width) / 2, (64 - height) / 2, width, height);
    const result = canvas.toDataURL('image/png');
    if (result.length > MAX_STORED) throw new Error('Image too large');
    return result;
  } finally {
    bitmap.close();
  }
}

export async function fetchSiteIcon(origin: string, entryId: string): Promise<string> {
  const response: unknown = await chrome.runtime.sendMessage({ type: 'passmesh:fetch-site-icon', origin, entryId });
  if (typeof response !== 'object' || response === null || !('data' in response) || !('mime' in response))
    throw new Error('Could not download icon');
  const { data, mime } = response as { data: unknown; mime: unknown };
  if (typeof data !== 'string' || typeof mime !== 'string' || data.length > MAX_INPUT * 2)
    throw new Error('Invalid icon');
  const binary = atob(data);
  return prepareIcon(new Blob([Uint8Array.from(binary, (char) => char.charCodeAt(0))], { type: mime }));
}
