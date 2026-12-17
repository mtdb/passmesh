package io.github.mtdb.passmesh.keys

import android.security.keystore.KeyProperties
import java.io.File
import javax.crypto.Cipher
import javax.crypto.SecretKey

/** Stores an unlocked SK only after biometric authorization of its encryption. */
class BiometricUnlockStore(file: File, private val alias: String) {
    private val sealed = SealedFile(file)

    /** Starts a new setup with a new key, so a key invalidated earlier is never reused. */
    fun prepareSetup(): Cipher {
        delete()
        return sealed.encryptor(createKey())
    }

    fun saveAfterAuthentication(cipher: Cipher, serializedKey: ByteArray) =
        sealed.write(cipher, serializedKey)

    /** Throws `KeyPermanentlyInvalidatedException` once biometrics have been added. */
    fun prepareUnlock(): Cipher = sealed.decryptor(secretKey())

    fun unlockAfterAuthentication(cipher: Cipher): ByteArray = sealed.decrypt(cipher)

    fun hasCopy(): Boolean = sealed.exists && androidKeyStore().containsAlias(alias)

    fun delete() {
        androidKeyStore().deleteEntry(alias)
        sealed.delete()
    }

    private fun secretKey(): SecretKey =
        androidKeyStore().getKey(alias, null) as? SecretKey ?: error("Biometric key is unavailable")

    private fun createKey(): SecretKey =
        generateKeystoreKey(alias) {
            setUserAuthenticationRequired(true)
            setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
            setInvalidatedByBiometricEnrollment(true)
        }
}
