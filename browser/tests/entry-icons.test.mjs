import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const result = await build({
  entryPoints: [new URL('../src/ui/entry-icons.ts', import.meta.url).pathname],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
});
const { fetchSiteIcon, loadEntryIcons, prepareIcon, saveEntryIcon } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`
);

const worker = await build({
  entryPoints: [new URL('../src/background/site-icon.ts', import.meta.url).pathname],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
});
const { downloadSiteIcon } = await import(
  `data:text/javascript;base64,${Buffer.from(worker.outputFiles[0].contents).toString('base64')}`
);

test('icon choices persist locally, reject unsafe data, and can be removed', async () => {
  const previous = globalThis.chrome;
  let value;
  globalThis.chrome = {
    runtime: {
      sendMessage: async ({ entryId, image }) => {
        if (image !== null && !image.startsWith('data:image/png;base64,')) return { ok: false };
        value ??= {};
        if (image === null) delete value[entryId];
        else value[entryId] = image;
        return { ok: true };
      },
    },
    storage: {
      local: {
        get: async () => ({ 'passmesh.entry-icons.v1': value }),
        set: async (record) => {
          value = record['passmesh.entry-icons.v1'];
        },
      },
    },
  };
  try {
    const png = 'data:image/png;base64,c3ludGhldGlj';
    await saveEntryIcon('entry', png);
    assert.deepEqual(await loadEntryIcons(), { entry: png });
    await assert.rejects(saveEntryIcon('entry', 'data:image/svg+xml;base64,c3ludGhldGlj'));
    await saveEntryIcon('entry', null);
    assert.deepEqual(await loadEntryIcons(), {});
    await assert.rejects(prepareIcon(new Blob(['synthetic'], { type: 'image/svg+xml' })));
  } finally {
    globalThis.chrome = previous;
  }
});

test('site import only requests a canonical HTTPS origin without credentials or redirects', async () => {
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (...args) => {
    calls.push(args);
    return new Response('synthetic', { headers: { 'content-type': 'image/svg+xml' } });
  };
  try {
    await assert.rejects(downloadSiteIcon('http://example.test'));
    await assert.rejects(downloadSiteIcon('https://example.test/path'));
    assert.equal(calls.length, 0);
    await assert.rejects(downloadSiteIcon('https://example.test'));
    assert.equal(calls[0][0].href, 'https://example.test/favicon.ico');
    assert.equal(calls[0][1].credentials, 'omit');
    assert.equal(calls[0][1].redirect, 'error');
    assert.equal(calls[0][1].referrerPolicy, 'no-referrer');
  } finally {
    globalThis.fetch = previous;
  }
});

test('site import decodes and stores only a bounded PNG representation', async () => {
  const previous = {
    fetch: globalThis.fetch,
    chrome: globalThis.chrome,
    document: globalThis.document,
    bitmap: globalThis.createImageBitmap,
  };
  let closed = false;
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } });
  globalThis.chrome = { runtime: { sendMessage: async () => downloadSiteIcon('https://example.test') } };
  globalThis.createImageBitmap = async () => ({
    width: 8,
    height: 8,
    close: () => {
      closed = true;
    },
  });
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({ drawImage: () => {} }),
      toDataURL: () => 'data:image/png;base64,c3ludGhldGlj',
    }),
  };
  try {
    assert.equal(await fetchSiteIcon('https://example.test'), 'data:image/png;base64,c3ludGhldGlj');
    assert.equal(closed, true);
    globalThis.fetch = async () =>
      new Response(new Uint8Array(512 * 1024 + 1), { headers: { 'content-type': 'image/png' } });
    await assert.rejects(downloadSiteIcon('https://example.test'));
  } finally {
    globalThis.chrome = previous.chrome;
    globalThis.fetch = previous.fetch;
    globalThis.document = previous.document;
    globalThis.createImageBitmap = previous.bitmap;
  }
});
