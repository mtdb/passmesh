import { parsePublicKey } from './crypto.js';
export { generateDeviceKeys } from './crypto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const control = /\p{Cc}/u;
const validName = (value: string): boolean => {
  const size = new TextEncoder().encode(value).length;
  return size > 0 && size <= 128 && value.normalize('NFC') === value && !control.test(value);
};

export type EnrollmentRequestInput = { deviceId: string; name: string; group?: string; ck: string; sk: string };
export type EnrollmentRequest = { bytes: Uint8Array; json: string; code: string };

export async function createEnrollmentRequest(input: EnrollmentRequestInput): Promise<EnrollmentRequest> {
  if (!UUID.test(input.deviceId) || !validName(input.name) || (input.group !== undefined && !validName(input.group))) throw new Error('invalid enrollment request');
  const [ck, sk] = await Promise.all([parsePublicKey(input.ck), parsePublicKey(input.sk)]);
  if (ck.getFingerprint() === sk.getFingerprint()) throw new Error('catalog and secret keys must be independent');
  const request: Record<string, unknown> = {
    schema: 1, kind: 'request', device_id: input.deviceId, name: input.name,
    ...(input.group === undefined || input.group === '' ? {} : { group: input.group }),
    ck: input.ck, sk: input.sk,
  };
  const json = JSON.stringify(request);
  const bytes = new TextEncoder().encode(json);
  if (bytes.byteLength > 64 * 1024) throw new Error('enrollment request is too large');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = [...digest].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  const code = hex.match(/.{1,4}/g)?.join(' ') ?? '';
  return { bytes, json, code };
}
