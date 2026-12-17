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

/** A file holding a 12-byte IV and AES-256-GCM ciphertext, written atomically. */
internal class SealedFile(private val file: File) {
    val exists: Boolean
        get() = file.isFile

    fun encryptor(key: SecretKey): Cipher =
        Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, key) }

    /** The cipher for [decrypt]. Its initialization fails if the key has been invalidated. */
    fun decryptor(key: SecretKey): Cipher {
        val data = read()
        return Cipher.getInstance(TRANSFORMATION).apply {
            init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, data, 0, IV_SIZE))
        }
    }

    fun write(encryptor: Cipher, plaintext: ByteArray) {
        val ciphertext = encryptor.doFinal(plaintext)
        val iv = encryptor.iv
        check(iv.size == IV_SIZE)
        val atomic = AtomicFile(file)
        val output = atomic.startWrite()
        try {
            output.write(iv)
            output.write(ciphertext)
            atomic.finishWrite(output)
        } catch (error: Exception) {
            atomic.failWrite(output)
            throw error
        }
    }

    fun decrypt(decryptor: Cipher): ByteArray {
        val data = read()
        return decryptor.doFinal(data, IV_SIZE, data.size - IV_SIZE)
    }

    fun delete() = AtomicFile(file).delete()

    private fun read(): ByteArray =
        AtomicFile(file).readFully().also { require(it.size >= IV_SIZE + TAG_BITS / 8) }

    private companion object {
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_SIZE = 12
        const val TAG_BITS = 128
    }
}

internal fun androidKeyStore(): KeyStore =
    KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

/** Generates an AES-256-GCM Keystore key that works only while the device is unlocked. */
internal fun generateKeystoreKey(
    alias: String,
    configure: KeyGenParameterSpec.Builder.() -> Unit,
): SecretKey {
    val spec =
        KeyGenParameterSpec.Builder(
                alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setUnlockedDeviceRequired(true)
            .apply(configure)
            .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
        init(spec)
        generateKey()
    }
}
