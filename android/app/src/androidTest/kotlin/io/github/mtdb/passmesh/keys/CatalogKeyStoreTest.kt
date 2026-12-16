package io.github.mtdb.passmesh.keys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CatalogKeyStoreTest {
    @Test
    fun wrappingRejectsDamageAndMissingAlias() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val id = UUID.randomUUID().toString()
        val file = context.noBackupFilesDir.resolve("ck-test-$id")
        val keyStore = CatalogKeyStore(file, "ck-test-$id")
        val ck = ByteArray(32) { it.toByte() }
        try {
            keyStore.create(ck)
            assertArrayEquals(ck, keyStore.load())
            val damaged = file.readBytes()
            damaged[damaged.lastIndex] = (damaged.last().toInt() xor 1).toByte()
            file.writeBytes(damaged)
            assertThrows(Exception::class.java) { keyStore.load() }
            keyStore.delete()
            file.writeBytes(damaged)
            assertThrows(Exception::class.java) { keyStore.load() }
        } finally {
            ck.fill(0)
            keyStore.delete()
        }
    }
}
