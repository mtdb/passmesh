package io.github.mtdb.passmesh.autofill

import android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.KeyguardManager
import android.app.UiAutomation
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.keys.DeviceFiles
import io.github.mtdb.passmesh.ui.HomeState
import io.github.mtdb.passmesh.ui.SampleDevice
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assume.assumeFalse
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A32 and A33: a login of another app is filled through Android's autofill framework, from the row
 * to the link, the unlock and the values, and nothing is filled without them.
 *
 * `scripts/check-android-delay.sh` runs it against a local SSH vault. It needs the app's own
 * device, so it is skipped if one is enrolled, and also without `passmesh.ssh.url` or a screen
 * lock.
 */
@RunWith(AndroidJUnit4::class)
class AutofillTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val automation: UiAutomation = instrumentation.uiAutomation
    private val url = InstrumentationRegistry.getArguments().getString("passmesh.ssh.url").orEmpty()
    private var home: HomeState? = null
    private var previousService = ""

    @Before
    fun enroll() {
        assumeTrue("Requires a local SSH vault", url.isNotEmpty())
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        assumeTrue("Requires an unlocked screen lock", keyguard.isDeviceSecure)
        assumeFalse(DeviceFiles(context.noBackupFilesDir).directory.exists())
        // Without this flag only the active window is visible, and the row is in another one.
        automation.serviceInfo =
            automation.serviceInfo.apply {
                flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            }
        SampleDevice.stage(context.noBackupFilesDir, "passmesh")
        val home = HomeState(context).also { this.home = it }
        onMain { home.initialize() }
        SampleDevice.awaitIdle(home)
        val master = SampleDevice.field("master_fingerprint")
        val candidate = Reader.manualJoinCode(url, master, Reader.probeHost(url))
        onMain { home.join(candidate) }
        SampleDevice.awaitIdle(home)
        assertNull(home.message)

        previousService = shell("settings get secure autofill_service").trim()
        shell(
            "settings put secure autofill_service " +
                "${context.packageName}/.autofill.PassmeshAutofillService"
        )
    }

    @After
    fun cleanUp() {
        val home = home ?: return
        shell("am force-stop ${instrumentation.context.packageName}")
        if (previousService.isNotEmpty()) {
            if (previousService == "null") shell("settings delete secure autofill_service")
            else shell("settings put secure autofill_service $previousService")
        }
        onMain { home.startNewEnrollment() }
        SampleDevice.awaitIdle(home)
    }

    @Test
    fun fillsAnotherAppOnlyAfterALinkAndAnUnlock() {
        openRow()
        // Nothing is linked yet: the entry has to be linked first, and then chosen.
        click(ENTRY)
        click(text(R.string.fill_link))
        waitFor(text(R.string.fill_link_another))
        assertNull(received())
        click(ENTRY)
        unlock("wrong passphrase")
        waitFor(text(R.string.error_passphrase))
        click(ENTRY)
        unlock("passmesh-test")
        assertEquals(
            "${LoginActivity.RECEIVED}value of $ENTRY",
            waitFor(LoginActivity.RECEIVED).text,
        )

        // The link stays and Android offers the row again, but it must not have kept the values.
        write("", "the filled password")
        click(LoginActivity.PASSWORD)
        click(text(R.string.autofill_row))
        waitFor(text(R.string.fill_link_another))
        click(ENTRY)
        waitFor(text(R.string.unlock_title))
    }

    @Test
    fun leavingTheFillScreenFillsNothing() {
        openRow()
        waitFor(ENTRY)
        automation.performGlobalAction(GLOBAL_ACTION_BACK)
        waitFor(LoginActivity.PASSWORD)
        assertNull(received())
    }

    /** Starts the other app again, focuses its password and taps passmesh's row. */
    private fun openRow() {
        val app = instrumentation.context.packageName
        shell("am start -S -W -n $app/${LoginActivity::class.java.name}")
        click(LoginActivity.PASSWORD)
        click(text(R.string.autofill_row))
        waitFor(text(R.string.fill_title))
    }

    private fun unlock(passphrase: String) {
        waitFor(text(R.string.unlock_title))
        write(passphrase, "the passphrase field")
        click(text(R.string.unlock))
    }

    /** Replaces the text of the only password field on the screen, which is [what]. */
    private fun write(value: String, what: String) {
        val field = waitUntil(what) { find { it.isEditable && it.isPassword } }
        val arguments = Bundle()
        arguments.putCharSequence(
            AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
            value,
        )
        field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)
    }

    private fun received() = find { it.text?.startsWith(LoginActivity.RECEIVED) == true }

    private fun text(id: Int): String = context.getString(id)

    private fun waitFor(text: String): AccessibilityNodeInfo =
        waitUntil("\"$text\"") { find { shows(it, text) } }

    private fun shows(node: AccessibilityNodeInfo, text: String): Boolean =
        if (text == LoginActivity.RECEIVED) node.text?.startsWith(text) == true
        else node.text?.toString() == text || node.hintText?.toString() == text

    private fun click(text: String) {
        var node: AccessibilityNodeInfo? = waitFor(text)
        while (node != null && !node.isClickable) node = node.parent
        val target = checkNotNull(node) { "\"$text\" cannot be clicked" }
        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
    }

    private fun find(matches: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? =
        automation.windows.firstNotNullOfOrNull { window -> window.root?.let { find(it, matches) } }

    private fun find(
        node: AccessibilityNodeInfo,
        matches: (AccessibilityNodeInfo) -> Boolean,
    ): AccessibilityNodeInfo? {
        if (matches(node)) return node
        return (0 until node.childCount).firstNotNullOfOrNull { position ->
            node.getChild(position)?.let { find(it, matches) }
        }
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
            // Drops the cached screen, which can miss what appears while a dialog closes.
            automation.serviceInfo = automation.serviceInfo
        }
        throw AssertionError("Timed out waiting for $what; the screen shows ${shownTexts()}")
    }

    private fun shownTexts(): List<String> = buildList {
        this@AutofillTest.find { node ->
            node.text?.let { add(it.toString()) }
            false
        }
    }

    private fun shell(command: String): String =
        ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command)).use {
            it.readBytes().toString(Charsets.UTF_8)
        }

    private fun onMain(block: () -> Unit) = instrumentation.runOnMainSync(block)

    private companion object {
        const val ENTRY = "dev/github"
    }
}
