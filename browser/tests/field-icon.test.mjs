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

const { markVariant, parseComputedColor } = await load('../src/autofill/duckduckgo/field-icon.ts');

test('computed rgb() and rgba() colors parse; other forms do not', () => {
  assert.deepEqual(parseComputedColor('rgb(24, 24, 27)'), { r: 24, g: 24, b: 27, a: 1 });
  assert.deepEqual(parseComputedColor('rgba(0, 0, 0, 0)'), { r: 0, g: 0, b: 0, a: 0 });
  assert.deepEqual(parseComputedColor('rgba(10, 20, 30, 0.5)'), { r: 10, g: 20, b: 30, a: 0.5 });
  for (const value of ['oklch(0.2 0 0)', 'color(srgb 0 0 0)', '#000', 'transparent', '', 'rgb(1, 2)']) {
    assert.equal(parseComputedColor(value), null, value);
  }
});

test('an opaque background decides the mark', () => {
  assert.equal(markVariant('rgb(255, 255, 255)', 'rgb(255, 255, 255)'), 'light');
  assert.equal(markVariant('rgb(24, 24, 27)', 'rgb(0, 0, 0)'), 'dark');
  assert.equal(markVariant('rgb(59, 59, 59)', 'rgb(0, 0, 0)'), 'dark');
  assert.equal(markVariant('rgb(248, 244, 152)', 'rgb(51, 51, 51)'), 'light');
  // The switch point is a mid grey near rgb(120, 120, 120).
  assert.equal(markVariant('rgb(110, 110, 110)', 'rgb(0, 0, 0)'), 'dark');
  assert.equal(markVariant('rgb(160, 160, 160)', 'rgb(0, 0, 0)'), 'light');
});

test('a transparent or unknown background falls back to the text color', () => {
  assert.equal(markVariant('rgba(0, 0, 0, 0)', 'rgb(240, 240, 240)'), 'dark');
  assert.equal(markVariant('rgba(24, 24, 27, 0.5)', 'rgb(20, 20, 20)'), 'light');
  assert.equal(markVariant('oklch(0.2 0 0)', 'rgb(250, 250, 250)'), 'dark');
});

test('uncertain fields get the light mark', () => {
  assert.equal(markVariant('rgba(0, 0, 0, 0)', 'rgba(255, 255, 255, 0)'), 'light');
  assert.equal(markVariant('oklch(0.2 0 0)', 'oklch(0.9 0 0)'), 'light');
});
