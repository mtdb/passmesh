package io.github.mtdb.passmesh.ui

import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.keys.CatalogKeyStore
import java.io.File
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/** The device of the synthetic sample vault, for tests that use its local SSH server. */
internal object SampleDevice {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    fun passphrase(): ByteArray = "passmesh-test".toByteArray()

    /** Stages the sample reader's device files, wrapping its CK in this test's Keystore alias. */
    fun stage(root: File, aliasPrefix: String) {
        val device = File(root, "device")
        check(device.mkdirs())
        write(
            File(device, "device.json"),
            """{"schema":1,"device_id":"${field("reader_id")}","name":"delayed read"}""",
        )
        copyAsset("keys/reader-sk.asc", File(device, "sk.asc"))
        val sshKey = File(device, "ssh_key")
        copyAsset("keys/reader-ssh", sshKey)
        check(sshKey.setReadable(false, false) && sshKey.setWritable(false, false))
        check(sshKey.setReadable(true, true) && sshKey.setWritable(true, true))

        // Unlock the sample's locked CK through the Go core, as the app does for SK.
        val scratch = File(root, "ck-scratch")
        check(scratch.mkdirs())
        copyAsset("keys/reader-ck.asc", File(scratch, "sk.asc"))
        val key = Reader.unlock(scratch.path, passphrase())
        val ck =
            try {
                key.serialize()
            } finally {
                key.wipe()
            }
        scratch.deleteRecursively()
        try {
            CatalogKeyStore(File(device, "ck.enc"), "$aliasPrefix.catalog-key").create(ck)
        } finally {
            ck.fill(0)
        }
    }

    fun field(name: String): String =
        instrumentation.context.assets.open("sample.json").bufferedReader().use {
            JSONObject(it.readText()).getString(name)
        }

    private fun copyAsset(name: String, target: File) {
        instrumentation.context.assets.open(name).use { input ->
            target.outputStream().use { output -> input.copyTo(output) }
        }
    }

    private fun write(file: File, text: String) {
        file.writeText(text)
    }

    fun awaitIdle(home: HomeState) {
        awaitCondition("the operation to finish") { !home.busy }
    }

    fun awaitCondition(message: String, condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + TimeUnit.SECONDS.toMillis(40)
        while (SystemClock.uptimeMillis() < deadline) {
            var done = false
            instrumentation.runOnMainSync { done = condition() }
            if (done) return
            SystemClock.sleep(50)
        }
        throw AssertionError("Timed out waiting for $message")
    }
}
