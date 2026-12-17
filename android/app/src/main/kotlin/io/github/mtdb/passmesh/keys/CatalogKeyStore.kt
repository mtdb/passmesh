package io.github.mtdb.passmesh.keys

import android.security.keystore.StrongBoxUnavailableException
import java.io.File
import javax.crypto.SecretKey

/** Wraps CK without user authentication, while requiring the device to be unlocked. */
class CatalogKeyStore(file: File, private val alias: String) {
    private val sealed = SealedFile(file)

    /** Called only for a new enrollment. A missing key during load must never be regenerated. */
    fun create(ck: ByteArray) {
        check(!androidKeyStore().containsAlias(alias) && !sealed.exists)
        try {
            val key = generate()
            sealed.write(sealed.encryptor(key), ck)
        } catch (error: Exception) {
            androidKeyStore().deleteEntry(alias)
            throw error
        }
    }

    fun load(): ByteArray {
        val key =
            androidKeyStore().getKey(alias, null) as? SecretKey
                ?: error("Catalog key is unavailable")
        return sealed.decrypt(sealed.decryptor(key))
    }

    fun delete() {
        androidKeyStore().deleteEntry(alias)
        sealed.delete()
    }

    private fun generate(): SecretKey =
        try {
            generateKeystoreKey(alias) { setIsStrongBoxBacked(true) }
        } catch (_: StrongBoxUnavailableException) {
            generateKeystoreKey(alias) {}
        }
}
