// Confirmed local removal of this browser device, used by settings and by
// "Start over" during setup.

import { isRecord, send } from '../api.js';

const QUESTION =
  'Remove this browser’s local keys, token, rollback state and linked sites? The master must also revoke this device.';
const FALLBACK = 'Local enrollment removed. Revoke this device in the master vault.';

export type Removal = { removed: true; guidance: string } | { removed: false; cancelled: boolean };

export async function confirmAndRemove(): Promise<Removal> {
  if (!window.confirm(QUESTION)) return { removed: false, cancelled: true };
  const result = await send({ type: 'passmesh:reset' }).catch(() => null);
  if (!isRecord(result) || result.ok !== true) return { removed: false, cancelled: false };
  const guidance = typeof result.guidance === 'string' && result.guidance ? result.guidance : FALLBACK;
  return { removed: true, guidance };
}

/** Wires a button to removal; failures are reported in `status`. */
export function bindRemoval(
  button: HTMLButtonElement,
  status: HTMLElement,
  onRemoved: (guidance: string) => void,
): void {
  button.addEventListener('click', () => {
    button.disabled = true;
    void confirmAndRemove().then((removal) => {
      if (removal.removed) {
        onRemoved(removal.guidance);
        return;
      }
      button.disabled = false;
      if (!removal.cancelled) status.textContent = 'Device removal failed. This reader remains locked; try again.';
    });
  });
}
