package io.github.mtdb.passmesh.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.PendingChange
import io.github.mtdb.passmesh.core.PendingState

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun UnappliedTopBar(home: HomeState) {
    TopAppBar(
        title = { Text(stringResource(R.string.unapplied_changes)) },
        navigationIcon = {
            IconButton(onClick = home.navigation::back, enabled = !home.busy) {
                Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.back))
            }
        },
    )
}

/** Opens the unapplied changes; it stays until every one of them is resolved or discarded. */
@Composable
internal fun UnappliedNotice(home: HomeState, modifier: Modifier = Modifier) {
    val count = unappliedChanges(home.pendingChanges).size
    if (count == 0) return
    TextButton(onClick = { home.navigation.showUnapplied = true }, modifier = modifier) {
        Text(pluralStringResource(R.plurals.unapplied_notice, count, count))
    }
}

/** The changes that were not applied or not confirmed, with what the user can do about each. */
@Composable
internal fun UnappliedRoute(home: HomeState) {
    val changes = unappliedChanges(home.pendingChanges)
    var discarding by remember { mutableStateOf<PendingChange?>(null) }
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "message") { HomeMessage(home, Modifier.padding(horizontal = 16.dp)) }
        if (changes.isEmpty()) {
            item(key = "empty") {
                Text(stringResource(R.string.unapplied_empty), modifier = Modifier.padding(16.dp))
            }
        }
        items(changes, key = { it.id }) { change ->
            UnappliedRow(home, change) { discarding = change }
            HorizontalDivider()
        }
    }
    discarding?.let { change ->
        DiscardChangeDialog(
            change,
            onDiscard = {
                discarding = null
                home.discard(change)
            },
            onDismiss = { discarding = null },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UnappliedRow(home: HomeState, change: PendingChange, onDiscard: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (change.state != PendingState.DAMAGED) {
            Text(change.path, style = MaterialTheme.typography.titleMedium)
            Text(
                stringResource(operationLabel(change)),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        ChangeState(change)
        val actions = unappliedActions(change, writerCanPropose(home.accessLevel))
        FlowRow {
            if (UnappliedAction.VIEW in actions) {
                RowAction(R.string.view_change, home) {
                    home.navigation.selected = localEntry(change)
                }
            }
            if (UnappliedAction.EDIT_AGAIN in actions) {
                RowAction(R.string.edit_again, home) { home.editAgain(change) }
            }
            if (UnappliedAction.TRY_AGAIN in actions) {
                RowAction(R.string.try_again, home) { home.resend(change) }
            }
            if (UnappliedAction.DISCARD in actions) {
                RowAction(R.string.discard, home, onDiscard)
            }
        }
    }
}

@Composable
private fun RowAction(label: Int, home: HomeState, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = !home.busy) { Text(stringResource(label)) }
}

/** The state of [change] in words, and what will happen to it if the catalog moved on. */
@Composable
internal fun ChangeState(change: PendingChange) {
    Text(stringResource(changeLabel(change)), color = MaterialTheme.colorScheme.primary)
    changeWarning(change)?.let {
        Text(stringResource(it), color = MaterialTheme.colorScheme.error)
    }
}

/** Discarding forgets the text for good; a change that was being sent may still be applied. */
@Composable
private fun DiscardChangeDialog(
    change: PendingChange,
    onDiscard: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.discard_change_title)) },
        text = {
            Text(
                stringResource(
                    when (change.state) {
                        PendingState.SENDING -> R.string.discard_sending_warning
                        PendingState.DAMAGED -> R.string.discard_damaged_warning
                        else -> R.string.discard_change_warning
                    },
                    change.path,
                )
            )
        },
        confirmButton = {
            TextButton(onClick = onDiscard) { Text(stringResource(R.string.discard)) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
    )
}
