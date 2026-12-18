import * as openpgp from 'openpgp';

const MAX_PLAINTEXT = 10 * 1024 * 1024;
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
  if (key.isPrivate() || key.getKeys().length < 1) throw new Error('invalid master key');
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

export async function generateDeviceKeys(passphrase: string, deviceId = crypto.randomUUID()): Promise<DeviceKeys> {
  if (
    passphrase.length === 0 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(deviceId)
  )
    throw new Error('invalid device key parameters');
  const [ck, sk] = await Promise.all([
    openpgp.generateKey({
      type: 'ecc',
      curve: 'ed25519Legacy',
      userIDs: [{ name: 'passmesh' }],
      subkeys: [{ curve: 'curve25519Legacy' }],
      format: 'armored',
    }),
    openpgp.generateKey({
      type: 'ecc',
      curve: 'ed25519Legacy',
      userIDs: [{ name: 'passmesh' }],
      subkeys: [{ curve: 'curve25519Legacy' }],
      passphrase,
      format: 'armored',
    }),
  ]);
  return {
    deviceId,
    ckPublicKey: ck.publicKey,
    ckPrivateKey: ck.privateKey,
    skPublicKey: sk.publicKey,
    skPrivateKey: sk.privateKey,
  };
}

export async function fingerprint(key: openpgp.PublicKey): Promise<string> {
  return (await key.getFingerprint()).toLowerCase();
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

export async function decryptVerified(
  ciphertext: Uint8Array,
  privateKey: openpgp.PrivateKey,
  master: openpgp.PublicKey,
  limit = MAX_PLAINTEXT,
): Promise<Uint8Array> {
  if (ciphertext.byteLength > limit + 256 * 1024) throw new Error('encrypted file too large');
  const message = await classified('message-format', () => openpgp.readMessage({ binaryMessage: ciphertext }));
  const { data, signatures } = await classified('decryption', () =>
    openpgp.decrypt({
      message,
      decryptionKeys: privateKey,
      verificationKeys: master,
      expectSigned: true,
      format: 'binary',
      config: { maxDecompressedMessageSize: limit },
    }),
  );
  await requireMasterSignature(signatures, master);
  return boundedCopy(data, limit);
}

async function requireMasterSignature(
  signatures: DecryptResult['signatures'],
  master: openpgp.PublicKey,
): Promise<void> {
  const [signature] = signatures;
  if (signatures.length !== 1 || !signature) throw new DecryptVerificationError('signature');
  await classified('signature', () => signature.verified);
  // Go signs with the master primary key. Accept only that key ID, not one of
  // its subkeys. The verification promise above was produced using this exact
  // pinned key as the sole verification key; the ID is only an additional
  // binding check after cryptographic verification, never the trust anchor.
  if (signature.keyID.toHex().toLowerCase() !== master.getKeyID().toHex().toLowerCase())
    throw new DecryptVerificationError('signature');
}

function boundedCopy(data: DecryptResult['data'], limit: number): Uint8Array {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength > limit) throw new Error('decrypted file too large');
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}
