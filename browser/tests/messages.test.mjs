import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

async function load(path) {
  const result = await build({
    entryPoints: [new URL(path, import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}

const TARGET = '123e4567-e89b-42d3-a456-426614174000';

test('the worker releases only fill values that the content script accepts', async () => {
  const { LOGIN_FIELDS, MAX_FILL_VALUE_BYTES, isRequestedFillValues, parseFillCommand } =
    await load('../src/shared/messages.ts');
  const fields = [...LOGIN_FIELDS];
  const largest = 'é'.repeat(MAX_FILL_VALUE_BYTES / 2);
  const tooLarge = `${largest}x`;
  for (const values of [{ password: largest }, { username: 'synthetic', totp: '123456' }]) {
    assert.equal(isRequestedFillValues(values, fields, fields), true);
    assert.deepEqual(parseFillCommand({ type: 'passmesh:fill', targetId: TARGET, values }, fields)?.values, values);
  }
  for (const values of [{}, { password: '' }, { password: tooLarge }, { cardNumber: '4111111111111111' }]) {
    assert.equal(isRequestedFillValues(values, fields, fields), false, JSON.stringify(values).slice(0, 40));
    assert.equal(parseFillCommand({ type: 'passmesh:fill', targetId: TARGET, values }, fields), null);
  }
  assert.equal(isRequestedFillValues({ password: 'synthetic' }, ['username'], fields), false, 'not requested');
});

test('fill results and pending views from the worker are parsed, not trusted', async () => {
  const { parseFillResult } = await load('../src/shared/messages.ts');
  const { parsePendingView } = await load('../src/ui/api.ts');
  assert.deepEqual(parseFillResult({ ok: true, filled: ['password'], skipped: 0 }), {
    ok: true,
    filled: ['password'],
    skipped: 0,
  });
  assert.deepEqual(parseFillResult({ ok: false, reason: 'request-expired' }), { ok: false, reason: 'request-expired' });
  for (const value of [null, undefined, 'ok', { ok: true }, { ok: false }, { ok: 'yes', reason: 'x' }])
    assert.equal(parseFillResult(value), null);

  const view = {
    requestId: TARGET,
    origin: 'https://alpha.example',
    inFrame: false,
    fields: ['username', 'password'],
    candidates: [{ entryId: 'entry', label: 'synthetic/login' }],
    entries: [{ entryId: 'entry', label: 'synthetic/login' }],
    popupOpened: true,
  };
  assert.deepEqual(parsePendingView(view), view);
  for (const broken of [
    null,
    { ...view, requestId: 'not-a-uuid' },
    { ...view, fields: ['password', 'ssn'] },
    { ...view, candidates: [{ entryId: 1, label: 'x' }] },
    { ...view, inFrame: 'no' },
  ])
    assert.equal(parsePendingView(broken), null);
});
