package io.github.mtdb.passmesh.ui

import android.content.Context
import android.text.format.DateUtils
import android.text.format.Formatter
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.mtdb.passmesh.BuildConfig
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.DeviceStatus

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SettingsTopBar(home: HomeState) {
    val page = home.navigation.settings ?: return
    TopAppBar(
        title = { Text(stringResource(page.title)) },
        navigationIcon = {
            IconButton(onClick = home.navigation::back, enabled = !home.busy) {
                Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.back))
            }
        },
    )
}

/** The open settings page. It works without a catalog, so a lost repository can be replaced. */
@Composable
internal fun SettingsRoute(home: HomeState) {
    val device = home.device ?: return
    val page = home.navigation.settings ?: return
    var status by remember(device) { mutableStateOf<DeviceStatus?>(null) }
    // Kept here, so that coming back from a page returns to the same row.
    val mainScroll = rememberScrollState()
    // Every accepted sync replaces the catalog.
    LaunchedEffect(device, home.index) {
        runWork({ device.status() }) { result -> status = result.getOrNull() }
    }
    HomeMessage(home, Modifier.padding(horizontal = 16.dp))
    when (page) {
        SettingsPage.MAIN -> SettingsMain(home, status, mainScroll)
        SettingsPage.LINKS -> SettingsColumn { LinkedLogins(home) }
        SettingsPage.DEVICE -> SettingsColumn { status?.let { DeviceDetails(home, it) } }
        SettingsPage.REPOSITORY -> SettingsColumn { RepositorySettings(home, status) }
    }
}

@Composable
private fun SettingsColumn(
    scroll: ScrollState = rememberScrollState(),
    content: @Composable () -> Unit,
) {
    Column(Modifier.fillMaxSize().verticalScroll(scroll)) { content() }
}

@Composable
private fun SettingsMain(home: HomeState, status: DeviceStatus?, scroll: ScrollState) {
    SettingsColumn(scroll) {
        SyncCard(home, status)
        // The changes can be opened only over a catalog.
        if (home.index != null) UnappliedSettingsRow(home)
        SecuritySettings(home)
        AutofillSettings(home)
        VaultSettings(home, status)
        HorizontalDivider(Modifier.padding(vertical = 8.dp))
        NewDeviceRow(home)
        AppVersion()
    }
}

/** What matters most: whether the vault is current, and what this phone may do with it. */
@Composable
private fun SyncCard(home: HomeState, status: DeviceStatus?) {
    Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Row(
            Modifier.padding(16.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                if (home.index == null) {
                    Text(stringResource(R.string.cache_missing))
                } else {
                    Text(
                        stringResource(R.string.last_sync),
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        status?.let { syncTime(LocalContext.current, it.lastSync) }.orEmpty(),
                        style = MaterialTheme.typography.titleLarge,
                    )
                    Text(
                        stringResource(
                            R.string.access_summary,
                            stringResource(accessLabel(home.accessLevel)),
                        ),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
            Button(onClick = home::sync, enabled = !home.busy) {
                Text(stringResource(R.string.sync))
            }
        }
    }
}

/** How long ago the last sync was, or its date after a week. */
private fun syncTime(context: Context, lastSyncSeconds: Long): String {
    val now = System.currentTimeMillis()
    // A clock that was set back must not show a sync in the future.
    val synced = (lastSyncSeconds * 1_000).coerceAtMost(now)
    if (now - synced < DateUtils.MINUTE_IN_MILLIS) return context.getString(R.string.just_now)
    return DateUtils.getRelativeTimeSpanString(synced, now, DateUtils.MINUTE_IN_MILLIS).toString()
}

internal fun accessLabel(level: String): Int =
    if (writerCanPropose(level)) R.string.read_write else R.string.read_only

@Composable
private fun UnappliedSettingsRow(home: HomeState) {
    val count = unappliedChanges(home.pendingChanges).size
    if (count == 0) return
    ListItem(
        headlineContent = { Text(pluralStringResource(R.plurals.unapplied_notice, count, count)) },
        modifier =
            Modifier.clickable(enabled = !home.busy, role = Role.Button) {
                home.navigation.showUnapplied = true
            },
        leadingContent = {
            Icon(
                painterResource(R.drawable.ic_warning),
                contentDescription = null,
                tint = MaterialTheme.colorScheme.error,
            )
        },
        trailingContent = {
            Icon(painterResource(R.drawable.ic_chevron_right), contentDescription = null)
        },
    )
}

@Composable
private fun VaultSettings(home: HomeState, status: DeviceStatus?) {
    val context = LocalContext.current
    var confirmClear by remember { mutableStateOf(false) }
    SettingsSection(R.string.settings_vault)
    PageRow(
        home,
        SettingsPage.DEVICE,
        listOfNotNull(status?.name, status?.group).filter(String::isNotEmpty).joinToString(" · "),
    )
    PageRow(home, SettingsPage.REPOSITORY, status?.address.orEmpty())
    SettingsRow(
        R.string.clear_cache,
        status
            ?.let { Formatter.formatShortFileSize(context, it.cacheBytes) }
            ?.let { stringResource(R.string.cache_size, it) }
            .orEmpty(),
        enabled = !home.busy,
    ) {
        confirmClear = true
    }
    if (confirmClear) {
        ClearCacheDialog(
            onClear = {
                confirmClear = false
                home.clearCache()
            },
            onDismiss = { confirmClear = false },
        )
    }
}

/** Opens [page], under its own title. */
@Composable
internal fun PageRow(home: HomeState, page: SettingsPage, detail: String) {
    SettingsRow(page.title, detail, enabled = !home.busy, chevron = true) {
        home.navigation.settings = page
    }
}

@Composable
private fun ClearCacheDialog(onClear: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.clear_cache)) },
        text = { Text(stringResource(R.string.clear_cache_warning)) },
        confirmButton = { TextButton(onClick = onClear) { Text(stringResource(R.string.clear)) } },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
    )
}

/** Last and in the error color, because it deletes this phone's keys. It asks to confirm. */
@Composable
private fun NewDeviceRow(home: HomeState) {
    ListItem(
        headlineContent = {
            Text(stringResource(R.string.new_enrollment), color = MaterialTheme.colorScheme.error)
        },
        modifier =
            Modifier.clickable(enabled = !home.busy, role = Role.Button) {
                home.showReenrollConfirmation = true
            },
        supportingContent = { Text(stringResource(R.string.new_enrollment_detail)) },
    )
}

/** A quiet footer, to tell which release this phone runs. */
@Composable
private fun AppVersion() {
    Text(
        stringResource(R.string.app_version, BuildConfig.VERSION_NAME),
        modifier = Modifier.fillMaxWidth().padding(16.dp),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
}
