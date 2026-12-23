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
    assert.equal(isRequestedFillValues(values, fields), true);
    assert.deepEqual(parseFillCommand({ type: 'passmesh:fill', targetId: TARGET, values })?.values, values);
  }
  for (const values of [{}, { password: '' }, { password: tooLarge }, { cardNumber: '4111111111111111' }]) {
    assert.equal(isRequestedFillValues(values, fields), false, JSON.stringify(values).slice(0, 40));
    assert.equal(parseFillCommand({ type: 'passmesh:fill', targetId: TARGET, values }), null);
  }
  assert.equal(isRequestedFillValues({ password: 'synthetic' }, ['username']), false, 'not requested');
});

test('fill results from a page are parsed, not trusted', async () => {
  const { parseFillResult } = await load('../src/shared/messages.ts');
  assert.deepEqual(parseFillResult({ ok: true, filled: ['password'], skipped: 0 }), {
    ok: true,
    filled: ['password'],
    skipped: 0,
  });
  assert.deepEqual(parseFillResult({ ok: false, reason: 'request-expired' }), { ok: false, reason: 'request-expired' });
  for (const value of [null, undefined, 'ok', { ok: true }, { ok: false }, { ok: 'yes', reason: 'x' }])
    assert.equal(parseFillResult(value), null);
});
