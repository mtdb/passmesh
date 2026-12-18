// Device-local entry icons, written only by the worker. Trusted pages read
// them directly; see ui/entry-icons.ts.

import { isRecord } from '../shared/guards.js';
import { LOCAL_KEYS } from '../shared/storage-keys.js';

const KEY = LOCAL_KEYS.entryIcons;

async function readIcons(): Promise<Record<string, unknown>> {
  const stored: unknown = (await chrome.storage.local.get(KEY))[KEY];
  if (stored === undefined) return {};
  if (!isRecord(stored)) throw new Error('invalid icons');
  return { ...stored };
}

/** Saves `image`, or restores the generated icon when it is null. */
export async function storeEntryIcon(entryId: string, image: string | null): Promise<void> {
  const icons = await readIcons();
  if (image === null) delete icons[entryId];
  else icons[entryId] = image;
  await chrome.storage.local.set({ [KEY]: icons });
}

/** Removes icons of entries that are no longer in the verified catalog. */
export async function removeStaleEntryIcons(entryIds: ReadonlySet<string>): Promise<void> {
  const icons = await readIcons();
  const stale = Object.keys(icons).filter((id) => !entryIds.has(id));
  if (stale.length === 0) return;
  for (const id of stale) delete icons[id];
  await chrome.storage.local.set({ [KEY]: icons });
}
