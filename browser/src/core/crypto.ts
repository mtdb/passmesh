import * as openpgp from 'openpgp';
import { isUuid } from '../shared/guards.js';
import { CIPHER_OVERHEAD, MAX_CATALOG_BYTES, MAX_ENTRY_BYTES, type Proposal, parseProposal } from './format.js';

export type DecryptFailure = 'message-format' | 'decryption' | 'signature';

export class DecryptVerificationError extends Error {
  constructor(readonly reason: DecryptFailure) {
    super(reason);
    this.name = 'DecryptVerificationError';
  }
}

export async function parsePublicKey(armored: string): Promise<openpgp.PublicKey> {
  if (!armored.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----') || armored.includes('PRIVATE KEY'))
    throw new Error('invalid master key');
  const key = await openpgp.readKey({ armoredKey: armored });
  if (key.isPrivate()) throw new Error('invalid master key');
  return key;
}

export async function unlockPrivateKey(armored: string, passphrase: string): Promise<openpgp.PrivateKey> {
  if (passphrase.length === 0) throw new Error('invalid private key');
  const locked = await openpgp.readPrivateKey({ armoredKey: armored });
  return openpgp.decryptKey({ privateKey: locked, passphrase });
}

export type DeviceKeys = {
  deviceId: string;
  ckPublicKey: string;
  ckPrivateKey: string;
  skPublicKey: string;
  skPrivateKey: string;
};

/** An OpenPGP v4 Ed25519 key with an X25519 subkey, the Core key profile. */
function generateDeviceKey(passphrase?: string) {
  return openpgp.generateKey({
    type: 'ecc',
    curve: 'ed25519Legacy',
    userIDs: [{ name: 'passmesh' }],
    subkeys: [{ curve: 'curve25519Legacy' }],
    ...(passphrase === undefined ? {} : { passphrase }),
    format: 'armored',
  });
}

export async function generateDeviceKeys(passphrase: string, deviceId = crypto.randomUUID()): Promise<DeviceKeys> {
  if (passphrase.length === 0 || !isUuid(deviceId)) throw new Error('invalid device key parameters');
  // CK unlocks without a passphrase so entry names are listed automatically.
  const [ck, sk] = await Promise.all([generateDeviceKey(), generateDeviceKey(passphrase)]);
  return {
    deviceId,
    ckPublicKey: ck.publicKey,
    ckPrivateKey: ck.privateKey,
    skPublicKey: sk.publicKey,
    skPrivateKey: sk.privateKey,
  };
}

export function fingerprint(key: openpgp.PublicKey): string {
  return key.getFingerprint().toLowerCase();
}

type DecryptResult = Awaited<ReturnType<typeof openpgp.decrypt>>;

/** Runs one OpenPGP step and reports any failure as `reason`. */
async function classified<Result>(reason: DecryptFailure, operation: () => Promise<Result>): Promise<Result> {
  try {
    return await operation();
  } catch {
    throw new DecryptVerificationError(reason);
  }
}

/** Opens a repository file. Only the pinned master may have signed it. */
export function decryptVerified(
  ciphertext: Uint8Array,
  privateKey: openpgp.PrivateKey,
  master: openpgp.PublicKey,
  limit = MAX_CATALOG_BYTES,
): Promise<Uint8Array> {
  return decryptSigned(ciphertext, privateKey, master, limit);
}

async function decryptSigned(
  ciphertext: Uint8Array,
  privateKey: openpgp.PrivateKey,
  signer: openpgp.PublicKey,
  limit: number,
): Promise<Uint8Array> {
  if (ciphertext.byteLength > limit + CIPHER_OVERHEAD) throw new Error('encrypted file too large');
  const message = await classified('message-format', () => openpgp.readMessage({ binaryMessage: ciphertext }));
  const { data, signatures } = await classified('decryption', () =>
    openpgp.decrypt({
      message,
      decryptionKeys: privateKey,
      verificationKeys: signer,
      expectSigned: true,
      format: 'binary',
      config: { maxDecompressedMessageSize: limit },
    }),
  );
  await requireSignature(signatures, signer);
  return boundedCopy(data, limit);
}

/** Sign a proposal with this device's SK and encrypt it only to the pinned master. */
export function encryptProposal(
  proposal: Proposal,
  writer: openpgp.PrivateKey,
  master: openpgp.PublicKey,
): Promise<Uint8Array> {
  return sealProposal(proposal, writer, master);
}

/** The local copy of a proposal: signed by and encrypted to this device's SK, and never sent. */
export function sealLocal(proposal: Proposal, secretKey: openpgp.PrivateKey): Promise<Uint8Array> {
  return sealProposal(proposal, secretKey, secretKey.toPublic());
}

/**
 * Opens a local copy, and nothing else: it accepts only one signature, by this device's own SK, so a
 * file from the repository fails here just as a local copy fails in decryptVerified. The caller must
 * still compare the proposal with the record it was stored under.
 */
export async function openLocal(ciphertext: Uint8Array, secretKey: openpgp.PrivateKey): Promise<Proposal> {
  return parseProposal(await decryptSigned(ciphertext, secretKey, secretKey.toPublic(), MAX_ENTRY_BYTES));
}

async function sealProposal(
  proposal: Proposal,
  signer: openpgp.PrivateKey,
  recipient: openpgp.PublicKey,
): Promise<Uint8Array> {
  const plain = new TextEncoder().encode(JSON.stringify(proposal));
  parseProposal(plain);
  try {
    const message = await openpgp.createMessage({ binary: plain });
    const encrypted = await openpgp.encrypt({
      message,
      encryptionKeys: recipient,
      signingKeys: signer,
      format: 'binary',
      config: {
        preferredSymmetricAlgorithm: openpgp.enums.symmetric.aes256,
        preferredCompressionAlgorithm: openpgp.enums.compression.uncompressed,
      },
    });
    const bytes = encrypted instanceof Uint8Array ? encrypted : new Uint8Array(encrypted);
    if (bytes.byteLength > MAX_ENTRY_BYTES + CIPHER_OVERHEAD) throw new Error('proposal too large');
    return bytes;
  } catch {
    throw new Error('proposal encryption failed');
  }
}

/** Requires exactly one valid signature, made by the primary key of `signer`. */
async function requireSignature(signatures: DecryptResult['signatures'], signer: openpgp.PublicKey): Promise<void> {
  const [signature] = signatures;
  if (signatures.length !== 1 || !signature) throw new DecryptVerificationError('signature');
  await classified('signature', () => signature.verified);
  // Go signs with the primary key. Accept only that key ID, not one of its
  // subkeys. The verification promise above was produced using this exact
  // key as the sole verification key; the ID is only an additional binding
  // check after cryptographic verification, never the trust anchor.
  if (signature.keyID.toHex().toLowerCase() !== signer.getKeyID().toHex().toLowerCase())
    throw new DecryptVerificationError('signature');
}

function boundedCopy(data: DecryptResult['data'], limit: number): Uint8Array {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength > limit) throw new Error('decrypted file too large');
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}
