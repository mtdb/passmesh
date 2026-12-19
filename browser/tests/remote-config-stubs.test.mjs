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

const { URLPattern, immutableJSONPatch } = await load('../src/autofill/duckduckgo/remote-config-stubs.ts');

test('URLPattern stub is the native implementation', () => {
  assert.equal(URLPattern, globalThis.URLPattern);
  assert.ok(new URLPattern({ pathname: '/login' }).test('https://example.test/login'));
});

test('remote configuration patches are rejected', () => {
  assert.throws(
    () => immutableJSONPatch({ a: 1 }, [{ op: 'replace', path: '/a', value: 2 }]),
    /remote configuration patches are not supported/,
  );
});
