package io.github.mtdb.passmesh.ui

import android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_HOME
import android.app.KeyguardManager
import android.app.UiAutomation
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.Reader
import java.io.File
import java.util.UUID
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The editor on a real screen: leaving the app for less than 30 seconds keeps what was typed, and a
 * longer absence or an operation in progress discards it.
 *
 * `scripts/check-android-delay.sh` runs it against a local SSH vault. Without `passmesh.ssh.url` or
 * a screen lock the tests are skipped.
 */
@RunWith(AndroidJUnit4::class)
class EditorBackgroundTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val automation: UiAutomation = instrumentation.uiAutomation
    private val url = InstrumentationRegistry.getArguments().getString("passmesh.ssh.url").orEmpty()
    private var skippedMillis = 0L
    private lateinit var root: File
    private var home: HomeState? = null
    private var activity: MainActivity? = null

    @Before
    fun openEditor() {
        assumeTrue("Requires a local SSH vault with a writer", url.isNotEmpty())
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        assumeTrue("Requires an unlocked screen lock", keyguard.isDeviceSecure)
        val id = UUID.randomUUID().toString()
        val prefix = "passmesh.test.editor.$id"
        root = context.noBackupFilesDir.resolve("editor-test-$id")
        check(root.mkdirs())
        SampleDevice.stage(root, prefix)
        val home =
            HomeState(context, root, prefix) { SystemClock.elapsedRealtime() + skippedMillis }
        this.home = home
        val activity = instrumentation.startActivitySync(launchIntent()) as MainActivity
        this.activity = activity
        onMain {
            activity.setContent {
                HomeLifecycle(home)
                EntryEditor(home)
            }
        }
        SampleDevice.awaitCondition("the device") { home.ready }
        val master = SampleDevice.field("master_fingerprint")
        val candidate = Reader.manualJoinCode(url, master, Reader.probeHost(url))
        onMain { home.join(candidate) }
        SampleDevice.awaitIdle(home)
        assertNull(home.message)
        SampleDevice.awaitCondition("write access") { home.accessLevel == "write" }
        onMain { home.startCreate() }
        type(DRAFT)
    }

    @After
    fun cleanUp() {
        val home = home ?: return
        onMain { home.lock() }
        activity?.finish()
        home.files.delete()
        root.deleteRecursively()
    }

    @Test
    fun aQuickReturnKeepsTheTypedText() {
        val home = checkNotNull(home)
        leave()
        SampleDevice.awaitCondition("the hidden editor") { home.editorHidden }
        // The rest of the 30 seconds is for the return itself.
        skippedMillis = 15_000L
        comeBack()
        SampleDevice.awaitCondition("the restored editor") { !home.editorHidden }
        assertNotNull(home.editor)
        assertNull(home.message)
        waitForText(DRAFT)

        // A second absence has its own 30 seconds.
        leave()
        SampleDevice.awaitCondition("the hidden editor") { home.editorHidden }
        comeBack()
        SampleDevice.awaitCondition("the restored editor") { !home.editorHidden }
        waitForText(DRAFT)
    }

    @Test
    fun aLateReturnDiscardsTheDraftAndSaysSo() {
        val home = checkNotNull(home)
        leave()
        SampleDevice.awaitCondition("the hidden editor") { home.editorHidden }
        skippedMillis = 30_000L
        comeBack()
        SampleDevice.awaitCondition("the discarded draft") { home.editor == null }
        assertEquals(R.string.editor_expired, home.message)
    }

    @Test
    fun anOperationInProgressClosesTheEditor() {
        val home = checkNotNull(home)
        onMain {
            home.sync()
            home.background()
            assertNull(home.editor)
        }
        SampleDevice.awaitIdle(home)
    }

    private fun launchIntent(): Intent =
        Intent(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .setClass(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun leave() {
        automation.performGlobalAction(GLOBAL_ACTION_HOME)
    }

    /** Brings the running activity to the front, as its launcher icon does. */
    private fun comeBack() {
        val command =
            "am start -W -a ${Intent.ACTION_MAIN} -c ${Intent.CATEGORY_LAUNCHER} " +
                "-n ${context.packageName}/${MainActivity::class.java.name}"
        automation.executeShellCommand(command).close()
    }

    private fun type(value: String) {
        // The path comes first, then the contents.
        val field =
            waitUntil("the contents field") {
                nodes(automation.rootInActiveWindow).filter { it.isEditable }.drop(1).firstOrNull()
            }
        val arguments = Bundle()
        arguments.putCharSequence(
            AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
            value,
        )
        field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)
        waitForText(value)
    }

    private fun waitForText(value: String) =
        waitUntil(value) {
            nodes(automation.rootInActiveWindow).firstOrNull { "${it.text}" == value }
        }

    private fun waitUntil(
        what: String,
        look: () -> AccessibilityNodeInfo?,
    ): AccessibilityNodeInfo {
        val deadline = SystemClock.uptimeMillis() + 20_000
        while (SystemClock.uptimeMillis() < deadline) {
            look()?.let {
                return it
            }
            SystemClock.sleep(200)
            // Drops the cached screen, which can miss what appears while a window changes.
            automation.serviceInfo = automation.serviceInfo
        }
        throw AssertionError("Timed out waiting for $what")
    }

    private fun nodes(node: AccessibilityNodeInfo?): Sequence<AccessibilityNodeInfo> = sequence {
        if (node == null) return@sequence
        yield(node)
        for (position in 0 until node.childCount) yieldAll(nodes(node.getChild(position)))
    }

    private fun onMain(block: () -> Unit) = instrumentation.runOnMainSync(block)

    private companion object {
        const val DRAFT = "passmesh-editor-sentinel\nusername: someone"
    }
}
