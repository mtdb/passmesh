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
const { domainName, siteIcon } = await import(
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
  } finally {
    globalThis.document = previous.document;
    globalThis.chrome = previous.chrome;
  }
});
