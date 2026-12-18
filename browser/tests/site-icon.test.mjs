import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const result = await build({
  entryPoints: [new URL('../src/ui/popup/site-icon.ts', import.meta.url).pathname],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
});
const { cachedFavicon, domainName, preferredIcon, siteIcon } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`
);

test('site initials use the main domain for nested hosts and common country suffixes', () => {
  for (const [host, expected] of [
    ['login.sendgrid.com', 'sendgrid'],
    ['app.netflix.com', 'netflix'],
    ['ext.app.netlify.com', 'netlify'],
    ['login.example.co.uk', 'example'],
    ['localhost', 'localhost'],
    ['127.0.0.1', '127.0.0.1'],
  ])
    assert.equal(domainName(host), expected);
});

test('site artwork uses Chrome’s local favicon resource and preserves the initial if it does not load', () => {
  const previous = { document: globalThis.document, chrome: globalThis.chrome };
  const elements = [];
  globalThis.document = {
    createElement: (tag) => {
      const node = {
        tag,
        classList: { add: () => {} },
        setAttribute: () => {},
        addEventListener: (event, callback) => {
          node[event] = callback;
        },
        replaceChildren: (child) => {
          node.child = child;
        },
        append: (child) => {
          node.child = child;
        },
      };
      elements.push(node);
      return node;
    },
  };
  globalThis.chrome = { runtime: { getURL: (path) => `chrome-extension://synthetic${path}` } };
  try {
    const tile = siteIcon('login.sendgrid.com', 'https://login.sendgrid.com/login');
    const image = elements[1];
    assert.equal(tile.textContent, 'S');
    assert.equal(new URL(image.src).origin, 'null');
    assert.match(image.src, /^chrome-extension:\/\/synthetic\/_favicon\//);
    assert.equal(new URL(image.src).searchParams.get('pageUrl'), 'https://login.sendgrid.com/login');
    assert.equal(tile.child, undefined);
    image.load();
    assert.equal(tile.child, image);
    const fallback = siteIcon('app.netflix.com', null);
    assert.equal(fallback.textContent, 'N');
    const count = elements.length;
    const saved = preferredIcon('dev/github', 'data:image/png;base64,c3ludGhldGlj', 'https://github.test/login');
    assert.equal(elements.length, count + 2);
    assert.equal(saved.child.src, 'data:image/png;base64,c3ludGhldGlj');
    assert.equal(saved.textContent, undefined);
    const row = preferredIcon('dev/github', undefined, null);
    assert.equal(row.textContent, 'G');
    assert.equal(elements.length, count + 3);
  } finally {
    globalThis.document = previous.document;
    globalThis.chrome = previous.chrome;
  }
});

test('saving a site icon reads only Chrome’s local favicon cache and stores a bounded PNG', async () => {
  const previous = { chrome: globalThis.chrome, document: globalThis.document, bitmap: globalThis.createImageBitmap };
  const sources = [];
  let decodeFails = false;
  let encoded = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  globalThis.chrome = { runtime: { getURL: (path) => `chrome-extension://synthetic${path}` } };
  globalThis.createImageBitmap = async () => ({ width: 32, height: 32, close: () => {} });
  globalThis.document = {
    createElement: (tag) => {
      if (tag === 'img')
        return {
          naturalWidth: 32,
          naturalHeight: 32,
          set src(value) {
            sources.push(value);
          },
          decode: async () => {
            if (decodeFails) throw new Error('synthetic decode failure');
          },
        };
      return {
        getContext: () => ({ drawImage: () => {} }),
        toBlob: (callback, type) => callback(type === 'image/png' ? encoded : null),
        toDataURL: () => 'data:image/png;base64,c3ludGhldGlj',
      };
    },
  };
  try {
    assert.equal(await cachedFavicon('https://alpha.test/login'), 'data:image/png;base64,c3ludGhldGlj');
    assert.equal(sources.length, 1);
    assert.match(sources[0], /^chrome-extension:\/\/synthetic\/_favicon\//);
    assert.equal(new URL(sources[0]).searchParams.get('pageUrl'), 'https://alpha.test/login');
    decodeFails = true;
    await assert.rejects(cachedFavicon('https://alpha.test/login'));
    decodeFails = false;
    encoded = null;
    await assert.rejects(cachedFavicon('https://alpha.test/login'));
  } finally {
    globalThis.chrome = previous.chrome;
    globalThis.document = previous.document;
    globalThis.createImageBitmap = previous.bitmap;
  }
});
