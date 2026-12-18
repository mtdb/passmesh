// Header control showing whether the secret key is unlocked. It locks on
// click, or opens the inline unlock panel when the key is locked.

import { sendOk, sessionState } from '../api.js';
import { setIcon } from '../icons.js';
import { announceSessionChange, SESSION_CHANGED, unlockSession } from '../unlock.js';

export function mountLockChip(chip: HTMLButtonElement, unlockHost: HTMLElement): void {
  let unlocked = false;
  let expiresAt = 0;
  const refresh = async (): Promise<void> => {
    const session = await sessionState();
    chip.hidden = session === null;
    if (session === null) return;
    const wasUnlocked = unlocked;
    unlocked = session.unlocked && session.timeoutMs !== 0;
    expiresAt = session.expiresAt;
    chip.disabled = session.timeoutMs === 0;
    chip.classList.toggle('unlocked', unlocked);
    setChipLabel(chip, session.timeoutMs === 0, unlocked, expiresAt);
    if (wasUnlocked && !unlocked) announceSessionChange();
  };
  chip.addEventListener('click', () => {
    void (unlocked ? lock() : unlockSession(unlockHost));
  });
  document.addEventListener(SESSION_CHANGED, () => {
    void refresh();
  });
  window.setInterval(() => {
    if (!unlocked) return;
    if (Date.now() >= expiresAt) void refresh();
    else setIcon(chip, 'open', countdown(expiresAt));
  }, 1000);
  void refresh();
}

async function lock(): Promise<void> {
  await sendOk({ type: 'passmesh:lock' });
  announceSessionChange();
}

function countdown(expiresAt: number): string {
  const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  const minutes = Math.floor(seconds / 60);
  return `Unlocked · ${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

function setChipLabel(chip: HTMLButtonElement, oneTime: boolean, unlocked: boolean, expiresAt: number): void {
  const label = oneTime ? 'One-time unlock' : unlocked ? countdown(expiresAt) : 'Locked';
  setIcon(chip, unlocked ? 'open' : 'lock', label);
}
