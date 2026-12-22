// Local HTTPS fixture server for the spike's browser tests.
// A throwaway certificate is generated per run in a temporary directory and
// deleted afterwards. Chromium is told to accept only this certificate's
// public key (--ignore-certificate-errors-spki-list); TLS checks stay on.
import { execFile } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const site = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

function configuredPort(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a port number`);
  const port = Number(raw);
  if (port < 1 || port > 65535) throw new Error(`${name} must be between 1 and 65535`);
  return port;
}

export const PORTS = [configuredPort('PASSMESH_E2E_PORT', 8443), configuredPort('PASSMESH_E2E_ALT_PORT', 8444)];
if (PORTS[0] === PORTS[1]) throw new Error('PASSMESH_E2E_PORT and PASSMESH_E2E_ALT_PORT must differ');

async function throwawayCertificate() {
  const dir = await mkdtemp(join(tmpdir(), 'passmesh-spike-tls-'));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  // Explicit arguments, no shell.
  await promisify(execFile)('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    key,
    '-out',
    cert,
    '-days',
    '1',
    '-subj',
    '/CN=passmesh-spike-fixtures',
    '-addext',
    'subjectAltName=DNS:alpha.localhost,DNS:beta.localhost,DNS:evil.localhost,DNS:api.localhost,' +
      'DNS:sub.alpha.localhost,DNS:evil-alpha.localhost,DNS:alpha.localhost.evil.localhost',
  ]);
  const pair = { key: await readFile(key), cert: await readFile(cert) };
  await rm(dir, { recursive: true, force: true });
  const spki = new X509Certificate(pair.cert).publicKey.export({ type: 'spki', format: 'der' });
  return { ...pair, spki: createHash('sha256').update(spki).digest('base64') };
}

function requestPort(request) {
  try {
    const host = request.headers.host ?? '';
    return new URL(`https://${host}`).port || '443';
  } catch {
    return String(PORTS[0]);
  }
}

async function serve(request, response) {
  const path = new URL(request.url ?? '/', 'https://fixture').pathname;
  if (path === '/favicon.ico') {
    response.writeHead(204).end();
    return;
  }
  const file = normalize(join(site, path === '/' ? 'index.html' : path));
  if (!file.startsWith(site + sep)) {
    response.writeHead(400).end();
    return;
  }
  try {
    const data = await readFile(file);
    const body =
      extname(file) === '.html'
        ? data.toString('utf8').replaceAll('__PASSMESH_E2E_PORT__', requestPort(request))
        : data;
    response.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    response.end(body);
  } catch {
    response.writeHead(404).end('not found');
  }
}

export async function startServer() {
  const { key, cert, spki } = await throwawayCertificate();
  let apiResponder = (_request, response) => response.writeHead(404).end('not found');
  const servers = await Promise.all(
    PORTS.map(
      (port) =>
        new Promise((resolve, reject) => {
          const server = createServer({ key, cert }, (request, response) => {
            if (request.headers.host?.startsWith('api.localhost:')) {
              void Promise.resolve(apiResponder(request, response)).catch(() => {
                if (!response.headersSent) response.writeHead(500);
                response.end('synthetic API fixture failed');
              });
            } else void serve(request, response);
          });
          server.once('error', reject);
          server.listen(port, '127.0.0.1', () => resolve(server));
        }),
    ),
  );
  return {
    spki,
    setApiResponder(responder) {
      apiResponder = responder ?? ((_request, response) => response.writeHead(404).end('not found'));
    },
    close: () => Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve)))),
  };
}
