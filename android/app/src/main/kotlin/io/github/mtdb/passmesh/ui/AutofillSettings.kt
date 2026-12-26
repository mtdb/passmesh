package io.github.mtdb.passmesh.ui

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.view.autofill.AutofillManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ListItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.autofill.EntryLink

/** Turns filling in other apps on and off, and opens the linked logins. */
@Composable
internal fun AutofillSettings(home: HomeState) {
    val context = LocalContext.current
    val manager = remember { context.getSystemService(AutofillManager::class.java) }
    var enabled by remember { mutableStateOf(manager.hasEnabledAutofillServices()) }
    // Android's chooser reports nothing useful: coming back from it, or from Android's own
    // settings, reads the state again. The fill screen may also have added a link.
    val chooser = rememberLauncherForActivityResult(StartActivityForResult()) {}
    LifecycleResumeEffect(home) {
        enabled = manager.hasEnabledAutofillServices()
        home.refreshLinks()
        onPauseOrDispose {}
    }
    SettingsSection(R.string.autofill)
    SettingsSwitch(
        R.string.autofill_enable,
        if (enabled) R.string.autofill_enabled else R.string.autofill_disabled,
        checked = enabled,
        enabled = !home.busy,
    ) { enable ->
        if (enable) {
            val service = Uri.fromParts("package", context.packageName, null)
            chooser.launch(Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, service))
        } else {
            manager.disableAutofillServices()
            enabled = false
        }
    }
    val count = home.links.size
    PageRow(
        home,
        SettingsPage.LINKS,
        if (count == 0) stringResource(R.string.links_none)
        else pluralStringResource(R.plurals.links_count, count, count),
    )
}

/** The entries that may be filled, each with its app or site, and what the browsers need. */
@Composable
internal fun LinkedLogins(home: HomeState) {
    Column(
        Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(stringResource(R.string.links_help))
        Text(stringResource(R.string.autofill_browsers))
    }
    home.links.forEach { link -> LinkRow(link, home.busy) { home.unlink(link) } }
}

@Composable
private fun LinkRow(link: EntryLink, busy: Boolean, onUnlink: () -> Unit) {
    val description = stringResource(R.string.unlink_entry, link.entryPath)
    ListItem(
        headlineContent = { Text(link.entryPath) },
        supportingContent = { Text(targetName(link.target)) },
        trailingContent = {
            TextButton(
                onClick = onUnlink,
                modifier = Modifier.semantics { contentDescription = description },
                enabled = !busy,
            ) {
                Text(stringResource(R.string.unlink))
            }
        },
    )
}
