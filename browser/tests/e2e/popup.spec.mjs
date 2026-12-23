// Popup views over a synthetic worker, whose answers each test can delay.
import { expect, openPopup, test } from '../support/fixtures.mjs';

const ENTRY = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  path: 'synthetic/entry',
  sha256: 'a'.repeat(64),
  fields: ['password', 'otp'],
};

/** Opens the popup with `window.replies`, one function for each message type. */
async function openView(context, extensionId) {
  await context.addInitScript((entry) => {
    if (location.protocol !== 'chrome-extension:') return;
    window.replies = {
      'get-pending': () => null,
      'enrollment-state': () => ({
        repository: 'synthetic/vault',
        deviceId: entry.id,
        deviceName: 'synthetic',
        group: '',
        requestCode: 'synthetic',
        requestText: 'synthetic',
        masterFingerprint: 'a'.repeat(40),
        approved: true,
      }),
      'session-state': () => ({ ok: true, unlocked: true, timeoutMs: 300_000, expiresAt: Date.now() + 120_000 }),
      catalog: () => ({ ok: true, access: 'write', changes: [], entries: [entry] }),
      'origin-mappings': () => ({ ok: true, mappings: [] }),
      'read-field': ({ fieldName }) => ({ name: fieldName, value: '123456', expiresAt: Date.now() + 1500 }),
    };
    window.hold = (type) => {
      window.replies[type] = () => {
        window.held = true;
        return new Promise((resolve) => {
          window.release = resolve;
        });
      };
    };
    chrome.runtime.sendMessage = async (message) => window.replies[message.type.replace('passmesh:', '')](message);
    chrome.tabs.query = async () => [{ url: 'https://alpha.example/login' }];
  }, ENTRY);
  const popup = await openPopup(context, extensionId);
  await expect(popup.getByText('No entry is linked to this site yet.')).toBeVisible();
  return popup;
}

/** Clicks Cancel and answers the question about the unsaved text. */
async function cancel(popup, accept) {
  popup.once('dialog', (dialog) => (accept ? dialog.accept() : dialog.dismiss()));
  await popup.getByRole('button', { name: 'Cancel' }).click();
}

test('only the buttons of the editor leave it, and never while its change is being sent', async ({
  context,
  extensionId,
}) => {
  const popup = await openView(context, extensionId);
  const elsewhere = [
    popup.getByRole('tab', { name: 'This site' }),
    popup.getByRole('button', { name: 'Sync verified catalog' }),
  ];
  await popup.getByRole('tab', { name: 'All entries' }).click();
  await popup.getByRole('button', { name: '+ New entry' }).click();
  const contents = popup.getByLabel('Contents');
  await popup.getByLabel('Path').fill('synthetic/new');
  await contents.fill('synthetic-password');
  for (const control of elsewhere) await expect(control).toBeHidden();
  await cancel(popup, false);
  await expect(contents).toHaveValue('synthetic-password');

  await popup.evaluate(() => window.hold('propose-create'));
  await popup.getByRole('button', { name: 'Save and send to master' }).click();
  await popup.waitForFunction(() => window.held === true);
  await expect(popup.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await popup.evaluate(() => window.release({ ok: false, reason: 'not-sent' }));
  await expect(popup.getByText(/^GitHub did not accept the change/)).toBeVisible();
  await expect(contents).toHaveValue('synthetic-password');

  await cancel(popup, true);
  await expect(contents).toHaveCount(0);
  for (const control of elsewhere) await expect(control).toBeVisible();
});

test('a site view that loads late does not replace the view opened after it', async ({ context, extensionId }) => {
  const popup = await openView(context, extensionId);
  await popup.evaluate(() => window.hold('origin-mappings'));
  await popup.getByRole('tab', { name: 'This site' }).click();
  await popup.waitForFunction(() => window.held === true);
  await popup.getByRole('tab', { name: 'All entries' }).click();
  const entry = popup.getByRole('button', { name: ENTRY.path, exact: true });
  await expect(entry).toBeVisible();
  await popup.evaluate(() => window.release({ ok: true, mappings: [] }));
  await popup.waitForTimeout(200);
  await expect(entry).toBeVisible();
  await expect(popup.locator('.section-label, .site-card')).toHaveCount(0);
});

test('a revealed one-time code is hidden when it expires', async ({ context, extensionId }) => {
  const popup = await openView(context, extensionId);
  await popup.getByRole('tab', { name: 'All entries' }).click();
  await popup.getByRole('button', { name: ENTRY.path, exact: true }).click();
  await popup.getByRole('button', { name: 'Reveal otp' }).click();
  const code = popup.getByLabel('otp value');
  await expect(code).toHaveValue('123456');
  await expect(code).toHaveValue('', { timeout: 5_000 });
  await expect(popup.getByRole('button', { name: /^Unlocked/ })).toBeVisible();

  // The timer of an earlier reveal does not hide a later one.
  await popup.getByRole('button', { name: 'Reveal otp' }).click();
  await expect(code).toHaveValue('123456');
  await popup.evaluate(() => {
    window.replies['read-field'] = ({ fieldName }) => ({ name: fieldName, value: '654321' });
    document.dispatchEvent(new Event('passmesh:session-changed'));
  });
  await expect(code).toHaveValue('');
  await popup.getByRole('button', { name: 'Reveal otp' }).click();
  await expect(code).toHaveValue('654321');
  await popup.waitForTimeout(1_700);
  await expect(code).toHaveValue('654321');
});
