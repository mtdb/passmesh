package io.github.mtdb.passmesh.keys

import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.core.ReaderDevice
import java.io.File

/** Owns the private files and Keystore alias for the app's single device. */
class DeviceFiles(private val root: File, private val alias: String = "passmesh.catalog-key") {
    private val pending = File(root, "device-staging")
    val directory = File(root, "device")

    private fun catalogKey(dir: File) = CatalogKeyStore(File(dir, "ck.enc"), alias)

    /** Removes incomplete work after a crash, without disturbing a committed device. */
    fun recover() {
        if (pending.exists()) {
            if (!directory.exists()) catalogKey(pending).delete()
            check(pending.deleteRecursively())
        }
        if (!directory.exists()) catalogKey(pending).delete()
    }

    fun exists(): Boolean = Reader.isEnrolled(directory.path)

    /** Commit only after the CK and Go device have both been written and reopened. */
    fun enroll(name: String, group: String, passphrase: ByteArray): ReaderDevice {
        check(!directory.exists())
        recover()
        check(pending.mkdirs())
        try {
            val enrollment = Reader.enroll(pending.path, name, group, passphrase)
            try {
                catalogKey(pending).create(enrollment.ck)
            } finally {
                enrollment.ck.fill(0)
            }
            Reader.load(pending.path).requestCode()
            val ck = catalogKey(pending).load()
            ck.fill(0)
            check(pending.renameTo(directory))
            return Reader.load(directory.path)
        } catch (error: Exception) {
            if (!directory.exists()) {
                catalogKey(pending).delete()
                check(!pending.exists() || pending.deleteRecursively())
            }
            throw error
        }
    }

    fun load(): ReaderDevice = Reader.load(directory.path)

    fun loadCatalogKey(): ByteArray = catalogKey(directory).load()

    /** Explicit cancellation or re-enrollment destroys this device's local files and key. */
    fun delete() {
        catalogKey(directory).delete()
        check(!directory.exists() || directory.deleteRecursively())
        check(!pending.exists() || pending.deleteRecursively())
    }
}
