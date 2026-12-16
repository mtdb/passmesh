package io.github.mtdb.passmesh.keys

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Wraps CK without user authentication, while requiring the device to be unlocked. */
class CatalogKeyStore(private val file: File, private val alias: String) {
    private val store: KeyStore
        get() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    /** Called only for a new enrollment. A missing key during load must never be regenerated. */
    fun create(ck: ByteArray) {
        check(!store.containsAlias(alias) && !file.exists())
        val key = generate()
        try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val ciphertext = cipher.doFinal(ck)
            val iv = cipher.iv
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
        } catch (error: Exception) {
            store.deleteEntry(alias)
            throw error
        }
    }

    fun load(): ByteArray {
        val key = store.getKey(alias, null) as? SecretKey ?: error("Catalog key is unavailable")
        val data = AtomicFile(file).readFully()
        require(data.size >= IV_SIZE + TAG_SIZE)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, data, 0, IV_SIZE))
        return cipher.doFinal(data, IV_SIZE, data.size - IV_SIZE)
    }

    fun delete() {
        store.deleteEntry(alias)
        AtomicFile(file).delete()
    }

    private fun generate(): SecretKey {
        try {
            return generate(strongBox = true)
        } catch (_: StrongBoxUnavailableException) {
            return generate(strongBox = false)
        }
    }

    private fun generate(strongBox: Boolean): SecretKey {
        val spec =
            KeyGenParameterSpec.Builder(
                    alias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setUnlockedDeviceRequired(true)
                .setIsStrongBoxBacked(strongBox)
                .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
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
