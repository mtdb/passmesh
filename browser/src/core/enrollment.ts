import { isUuid } from '../shared/guards.js';
import { parsePublicKey } from './crypto.js';
import { validName } from './format.js';

export { generateDeviceKeys } from './crypto.js';

const MAX_REQUEST_BYTES = 64 * 1024;

export type EnrollmentRequestInput = {
  deviceId: string;
  name: string;
  group?: string;
  access?: 'write';
  ck: string;
  sk: string;
};
export type EnrollmentRequest = { bytes: Uint8Array; json: string; code: string };

function invalidInput(): never {
  throw new Error('invalid enrollment request');
}

function assertValidInput(input: EnrollmentRequestInput): void {
  if (!isUuid(input.deviceId)) invalidInput();
  if (!validName(input.name)) invalidInput();
  if (input.group !== undefined && !validName(input.group)) invalidInput();
}

function requestJson(input: EnrollmentRequestInput): string {
  const request: Record<string, unknown> = {
    schema: 1,
    kind: 'request',
    device_id: input.deviceId,
    name: input.name,
    ...(input.group === undefined ? {} : { group: input.group }),
    ...(input.access === undefined ? {} : { access: input.access }),
    ck: input.ck,
    sk: input.sk,
  };
  return JSON.stringify(request);
}

export async function createEnrollmentRequest(input: EnrollmentRequestInput): Promise<EnrollmentRequest> {
  assertValidInput(input);
  const [ck, sk] = await Promise.all([parsePublicKey(input.ck), parsePublicKey(input.sk)]);
  if (ck.getFingerprint() === sk.getFingerprint()) throw new Error('catalog and secret keys must be independent');
  const json = requestJson(input);
  const bytes = new TextEncoder().encode(json);
  if (bytes.byteLength > MAX_REQUEST_BYTES) throw new Error('enrollment request is too large');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = [...digest]
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const code = hex.match(/.{1,4}/g)?.join(' ') ?? '';
  return { bytes, json, code };
}
