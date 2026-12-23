package io.github.mtdb.passmesh.keys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DeviceFilesTest {
    @Test
    fun enrollmentSurvivesReopeningAndCancellationRemovesIt() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val root = context.noBackupFilesDir.resolve("enrollment-test-${UUID.randomUUID()}")
        check(root.mkdirs())
        val alias = "passmesh.test.${UUID.randomUUID()}"
        val files = DeviceFiles(root, alias)
        val passphrase = "synthetic test passphrase".toByteArray()
        try {
            val enrolled = files.enroll("Synthetic phone", "synthetic", "read", passphrase)
            assertEquals("synthetic", enrolled.status().group)
            val request = enrolled.request()
            val code = enrolled.requestCode()
            val first = files.loadCatalogKey()
            val reopened = DeviceFiles(root, alias)
            reopened.recover()
            assertTrue(reopened.exists())
            assertEquals(request, reopened.load().request())
            assertEquals(code, reopened.load().requestCode())
            val second = reopened.loadCatalogKey()
            assertArrayEquals(first, second)
            first.fill(0)
            second.fill(0)
            reopened.delete()
            assertFalse(reopened.exists())

            // An interrupted removal can leave files without a device.
            check(files.directory.mkdirs())
            check(files.directory.resolve("ssh_key").createNewFile())
            files.recover()
            assertFalse(files.directory.exists())
        } finally {
            passphrase.fill(0)
            files.delete()
            root.deleteRecursively()
        }
    }
}
