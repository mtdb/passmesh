import { parsePublicKey } from './crypto.js';

export { generateDeviceKeys } from './crypto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const control = /\p{Cc}/u;
const utf8 = new TextEncoder();
const validName = (value: string): boolean => {
  const size = utf8.encode(value).length;
  return size > 0 && size <= 128 && value.normalize('NFC') === value && !control.test(value);
};

export type EnrollmentRequestInput = { deviceId: string; name: string; group?: string; ck: string; sk: string };
export type EnrollmentRequest = { bytes: Uint8Array; json: string; code: string };

function invalidInput(): never {
  throw new Error('invalid enrollment request');
}

function assertValidInput(input: EnrollmentRequestInput): void {
  if (!UUID.test(input.deviceId)) invalidInput();
  if (!validName(input.name)) invalidInput();
  if (input.group === undefined) return;
  if (!validName(input.group)) invalidInput();
}

function optionalGroup(input: EnrollmentRequestInput): { group?: string } {
  if (input.group === undefined) return {};
  if (input.group === '') return {};
  return { group: input.group };
}

function requestJson(input: EnrollmentRequestInput): string {
  const request: Record<string, unknown> = {
    schema: 1,
    kind: 'request',
    device_id: input.deviceId,
    name: input.name,
    ...optionalGroup(input),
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
  if (bytes.byteLength > 64 * 1024) throw new Error('enrollment request is too large');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = [...digest]
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const code = hex.match(/.{1,4}/g)?.join(' ') ?? '';
  return { bytes, json, code };
}
