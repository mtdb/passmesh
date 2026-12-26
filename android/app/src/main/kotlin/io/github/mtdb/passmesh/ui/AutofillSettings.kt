package io.github.mtdb.passmesh.ui

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.view.autofill.AutofillManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.autofill.EntryLink

/** Turns on filling in other apps, and lists the linked entries. */
@Composable
internal fun AutofillSettings(home: HomeState) {
    val context = LocalContext.current
    val manager = remember { context.getSystemService(AutofillManager::class.java) }
    var enabled by remember { mutableStateOf(manager.hasEnabledAutofillServices()) }
    val chooser =
        rememberLauncherForActivityResult(StartActivityForResult()) {
            enabled = manager.hasEnabledAutofillServices()
        }
    LaunchedEffect(home) { home.refreshLinks() }
    Text(stringResource(R.string.autofill), style = MaterialTheme.typography.titleMedium)
    if (enabled) {
        Text(stringResource(R.string.autofill_enabled))
    } else {
        Button(
            onClick = {
                val service = Uri.fromParts("package", context.packageName, null)
                chooser.launch(Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, service))
            }
        ) {
            Text(stringResource(R.string.autofill_enable))
        }
    }
    Text(stringResource(R.string.autofill_browsers))
    home.links.forEach { link -> LinkRow(link, home.busy) { home.unlink(link) } }
}

@Composable
private fun LinkRow(link: EntryLink, busy: Boolean, onUnlink: () -> Unit) {
    val description = stringResource(R.string.unlink_entry, link.entryPath)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(link.entryPath)
            Text(
                targetName(link.target),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        TextButton(
            onClick = onUnlink,
            modifier = Modifier.semantics { contentDescription = description },
            enabled = !busy,
        ) {
            Text(stringResource(R.string.unlink))
        }
    }
}
