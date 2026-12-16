package io.github.mtdb.passmesh.keys

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Stores an unlocked SK only after biometric authorization of its encryption. */
class BiometricUnlockStore(private val file: File, private val alias: String) {
    private val store: KeyStore
        get() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    fun prepareSetup(): Cipher {
        if (!store.containsAlias(alias)) createKey()
        return Cipher.getInstance(TRANSFORMATION).apply {
            init(Cipher.ENCRYPT_MODE, secretKey())
        }
    }

    fun saveAfterAuthentication(cipher: Cipher, serializedKey: ByteArray) {
        val encrypted = cipher.doFinal(serializedKey)
        val iv = cipher.iv
        check(iv.size == IV_SIZE)
        val atomic = AtomicFile(file)
        val output = atomic.startWrite()
        try {
            output.write(iv)
            output.write(encrypted)
            atomic.finishWrite(output)
        } catch (error: Exception) {
            atomic.failWrite(output)
            throw error
        } finally {
            encrypted.fill(0)
        }
    }

    fun prepareUnlock(): Cipher {
        val data = AtomicFile(file).readFully()
        require(data.size >= IV_SIZE + TAG_SIZE)
        return Cipher.getInstance(TRANSFORMATION).apply {
            init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, data, 0, IV_SIZE))
        }
    }

    fun unlockAfterAuthentication(cipher: Cipher): ByteArray {
        val data = AtomicFile(file).readFully()
        require(data.size >= IV_SIZE + TAG_SIZE)
        return cipher.doFinal(data, IV_SIZE, data.size - IV_SIZE)
    }

    fun hasCopy(): Boolean = file.isFile && store.containsAlias(alias)

    fun delete() {
        store.deleteEntry(alias)
        AtomicFile(file).delete()
    }

    private fun secretKey(): SecretKey =
        store.getKey(alias, null) as? SecretKey ?: error("Biometric key is unavailable")

    private fun createKey() {
        val spec =
            KeyGenParameterSpec.Builder(
                    alias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setUserAuthenticationRequired(true)
                .setUserAuthenticationParameters(
                    0,
                    KeyProperties.AUTH_BIOMETRIC_STRONG,
                )
                .setInvalidatedByBiometricEnrollment(true)
                .setUnlockedDeviceRequired(true)
                .build()
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(spec)
            generateKey()
        }
    }

    private companion object {
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_SIZE = 12
        const val TAG_SIZE = 16
    }
}
