// Setup steps 1-5 in the worker: create the device keys and public request,
// then pin the master fingerprint the user got through a trusted channel.

import { generateDeviceKeys } from '../core/crypto.js';
import { createEnrollmentRequest } from '../core/enrollment.js';
import { parseRepository } from '../core/github.js';
import {
  type PendingEnrollment,
  readPendingEnrollment,
  validToken,
  writePendingEnrollment,
} from './enrollment-store.js';
import { assertCurrent, runIfCurrent } from './lifecycle.js';

export type EnrollmentInput = {
  repository: string;
  token: string;
  deviceName: string;
  group: string;
  access: 'read' | 'write';
  passphrase: string;
  confirmPassphrase: string;
};

function validInput(input: EnrollmentInput): boolean {
  return input.passphrase.length > 0 && input.passphrase === input.confirmPassphrase && validToken(input.token);
}

async function createEnrollment(input: EnrollmentInput): Promise<PendingEnrollment> {
  const repository = parseRepository(input.repository);
  const deviceName = input.deviceName.trim();
  const group = input.group.trim();
  const keys = await generateDeviceKeys(input.passphrase);
  const request = await createEnrollmentRequest({
    deviceId: keys.deviceId,
    name: deviceName,
    ...(group ? { group } : {}),
    ...(input.access === 'write' ? { access: 'write' as const } : {}),
    ck: keys.ckPublicKey,
    sk: keys.skPublicKey,
  });
  return {
    state: 'pending',
    repository: `${repository.owner}/${repository.name}`,
    token: input.token,
    deviceId: keys.deviceId,
    deviceName,
    group,
    access: input.access,
    catalogPublicKey: keys.ckPublicKey,
    catalogPrivateKey: keys.ckPrivateKey,
    secretPublicKey: keys.skPublicKey,
    secretPrivateKey: keys.skPrivateKey,
    requestJson: request.json,
    requestCode: request.code,
    masterFingerprint: null,
  };
}

/**
 * Creates the pending enrollment, or returns the existing one. The check and
 * the write are serialized, so two setup tabs cannot create two devices.
 */
export async function startEnrollment(input: EnrollmentInput, epoch: number): Promise<unknown> {
  return runIfCurrent(epoch, async () => {
    const current = await readPendingEnrollment();
    if (current !== null) return { ok: true, request: publicEnrollment(current), alreadyPending: true };
    if (!validInput(input)) return { ok: false, error: 'invalid-input' };
    let enrollment: PendingEnrollment;
    try {
      enrollment = await createEnrollment(input);
    } catch {
      return { ok: false, error: 'invalid-input' };
    }
    assertCurrent(epoch);
    await writePendingEnrollment(enrollment);
    return { ok: true, request: publicEnrollment(enrollment), alreadyPending: false };
  });
}

/** Pins the master fingerprint once; a different fingerprint later is refused. */
export async function pinMaster(fingerprint: string, epoch: number): Promise<unknown> {
  const normalized = fingerprint.trim().replace(/\s+/g, '').toLowerCase();
  return runIfCurrent(epoch, async () => {
    const state = await readPendingEnrollment();
    if (state === null || !/^[0-9a-f]{40}$/.test(normalized)) return { ok: false, error: 'invalid-fingerprint' };
    if (state.masterFingerprint !== null && state.masterFingerprint !== normalized)
      return { ok: false, error: 'master-mismatch' };
    assertCurrent(epoch);
    if (state.masterFingerprint === null) await writePendingEnrollment({ ...state, masterFingerprint: normalized });
    return { ok: true, fingerprint: normalized, state: 'pending-master-approval' };
  });
}

/** What trusted pages may see of the enrollment: no keys and no token. */
export function publicEnrollment(state: PendingEnrollment): Record<string, unknown> {
  return {
    state: state.state,
    repository: state.repository,
    deviceId: state.deviceId,
    deviceName: state.deviceName,
    group: state.group,
    requestCode: state.requestCode,
    requestText: `passmesh-request:${base64url(new TextEncoder().encode(state.requestJson))}`,
    masterFingerprint: state.masterFingerprint,
    approved: state.syncInitialized === true,
  };
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
