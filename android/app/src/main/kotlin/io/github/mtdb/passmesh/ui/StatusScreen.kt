package io.github.mtdb.passmesh.ui

import android.text.format.DateUtils
import androidx.activity.compose.BackHandler
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.ConfirmedHost
import io.github.mtdb.passmesh.core.DeviceStatus
import io.github.mtdb.passmesh.core.JoinCandidate

/** The device's status and settings, clearing the cache, and moving to a new repository. */
@Composable
internal fun StatusRoute(home: HomeState) {
    val device = home.device ?: return
    var status by remember(device) { mutableStateOf<DeviceStatus?>(null) }
    var confirmClear by remember { mutableStateOf(false) }
    var showMove by remember { mutableStateOf(false) }
    LaunchedEffect(device) {
        runWork({ device.status() }) { result -> status = result.getOrNull() }
    }
    BackHandler(enabled = showMove) { showMove = false }
    TextButton(onClick = { home.navigation.showStatus = false }) {
        Text(stringResource(R.string.back))
    }
    Text(stringResource(R.string.status), style = MaterialTheme.typography.titleLarge)
    status?.let { StatusDetails(it, locked = home.unlocked == null) }
    val unapplied = unappliedChanges(home.pendingChanges).size
    Text(stringResource(R.string.status_unapplied, unapplied))
    RetentionSelector(home.retentionMillis, home.busy, home::changeRetention)
    Button(onClick = { confirmClear = true }, enabled = !home.busy) {
        Text(stringResource(R.string.clear_cache))
    }
    TextButton(onClick = { home.showReenrollConfirmation = true }, enabled = !home.busy) {
        Text(stringResource(R.string.new_enrollment))
    }
    Button(onClick = { showMove = !showMove }, enabled = !home.busy) {
        Text(stringResource(if (showMove) R.string.cancel else R.string.move_repository))
    }
    if (showMove) RepositoryMove(home)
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

@Composable
private fun StatusDetails(status: DeviceStatus, locked: Boolean) {
    val syncTime =
        DateUtils.formatDateTime(
            LocalContext.current,
            status.lastSync * 1_000,
            DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME,
        )
    Text(stringResource(R.string.status_device_name, status.name))
    Text(stringResource(R.string.status_device_id, status.id))
    Text(stringResource(R.string.status_access_group, status.group))
    Text(stringResource(R.string.status_generation, status.generation))
    Text(stringResource(R.string.status_sync, syncTime))
    Text(stringResource(R.string.status_address, status.address))
    Text(stringResource(R.string.status_master, groupsOfFour(status.master)))
    Text(stringResource(if (locked) R.string.status_locked else R.string.status_unlocked))
    Text(stringResource(R.string.status_cache, status.cacheBytes))
}

@Composable
private fun RetentionSelector(
    retentionMillis: Long,
    busy: Boolean,
    onRetentionChanged: (Long) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val label =
        retentionOptions.firstOrNull { it.first == retentionMillis }?.second
            ?: R.string.retention_five_minutes
    TextButton(onClick = { expanded = true }, enabled = !busy) {
        Text(stringResource(R.string.status_retention, stringResource(label)))
    }
    DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
        retentionOptions.forEach { (duration, text) ->
            DropdownMenuItem(
                text = { Text(stringResource(text)) },
                onClick = {
                    expanded = false
                    onRetentionChanged(duration)
                },
            )
        }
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

/** A new repository from `passmesh device code`, or an address whose host key is confirmed. */
@Composable
private fun RepositoryMove(home: HomeState) {
    var manual by remember { mutableStateOf(false) }
    TextButton(onClick = { manual = !manual }) {
        Text(stringResource(if (manual) R.string.use_join_code else R.string.enter_manually))
    }
    if (manual) ManualMove(home) else CodeMove(home)
}

@Composable
private fun ManualMove(home: HomeState) {
    var address by remember { mutableStateOf("") }
    var host by remember { mutableStateOf<ConfirmedHost?>(null) }
    HostCheck(
        address,
        {
            address = it
            host = null
        },
        host,
        home.busy,
    ) { checked ->
        home.probeHost(checked) { if (address == checked) host = it }
    }
    host?.let { checked ->
        Button(onClick = { home.moveManual(checked.address, checked) }, enabled = !home.busy) {
            Text(stringResource(R.string.move_and_sync))
        }
    }
}

@Composable
private fun CodeMove(home: HomeState) {
    var code by remember { mutableStateOf("") }
    var candidate by remember { mutableStateOf<JoinCandidate?>(null) }
    JoinCodeInput(
        code,
        {
            code = it
            candidate = null
        },
        home.busy,
        R.string.review_repository,
    ) { submitted ->
        home.readJoinCode(submitted) { if (code == submitted) candidate = it }
    }
    candidate?.let {
        CandidateDetails(it)
        Button(onClick = { home.moveCode(it) }, enabled = !home.busy) {
            Text(stringResource(R.string.confirm_move))
        }
    }
}
