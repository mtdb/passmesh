package io.github.mtdb.passmesh.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.PendingProposal

/**
 * The search bar, the path to the current folder and its contents, or the search results. Rows show
 * local names; search results show full paths because they come from every folder.
 *
 * [downloaded] holds the download state of rows seen so far; [onCheckDownloaded] looks up a row's.
 */
@Composable
internal fun CatalogScreen(
    index: CatalogIndex,
    folder: String,
    query: String,
    onQuery: (String) -> Unit,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
    accessGroup: String,
    downloaded: Map<String, Boolean>,
    onCheckDownloaded: (String) -> Unit,
    writeAccess: Boolean,
    onCreate: (String, List<Pair<String, CharArray>>) -> Unit,
    proposalSent: Boolean,
    lockEpoch: Long,
    pendingPaths: Set<String>,
    pendingCreates: List<PendingProposal>,
) {
    var creating by remember { mutableStateOf(false) }
    val status: @Composable (String) -> Unit = { path ->
        CatalogRowStatus(path, downloaded, onCheckDownloaded, pendingPaths)
    }
    Column(Modifier.fillMaxSize()) {
        if (writeAccess) {
            Button(onClick = { creating = true }, modifier = Modifier.padding(horizontal = 16.dp)) {
                Text("New entry")
            }
        }
        CatalogSearchBar(query, onQuery, Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
        CatalogBody(index, folder, query, accessGroup, onFolder, onEntry, status, pendingPaths)
        PendingCreateRows(pendingCreates, folder)
    }
    if (creating) {
        CreateEntryDialog(
            folder = folder,
            lockEpoch = lockEpoch,
            proposalSent = proposalSent,
            onDismiss = { creating = false },
            onCreate = onCreate,
        )
    }
}

@Composable
private fun CatalogRowStatus(
    path: String,
    downloaded: Map<String, Boolean>,
    onCheckDownloaded: (String) -> Unit,
    pendingPaths: Set<String>,
) {
    Column {
        DownloadIndicator(downloaded[path]) { onCheckDownloaded(path) }
        if (path in pendingPaths) {
            Text(
                stringResource(R.string.waiting_for_master),
                style = MaterialTheme.typography.labelSmall,
            )
        }
    }
}

@Composable
private fun CatalogBody(
    index: CatalogIndex,
    folder: String,
    query: String,
    accessGroup: String,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
    status: @Composable (String) -> Unit,
    pendingPaths: Set<String>,
) {
    if (query.isNotBlank()) {
        // A linear scan of names, well under the 100 ms budget for 1,000 entries.
        val matches = remember(index, query) { index.search(query) }
        SearchResults(matches, onEntry, status)
        return
    }
    if (folder.isEmpty() && index.allEntries.isEmpty()) {
        EmptyCatalogGuide(accessGroup)
        return
    }
    if (folder.isNotEmpty()) {
        CatalogBreadcrumbs(folder, onFolder, Modifier.padding(horizontal = 4.dp))
    }
    CatalogRows(index, folder, onFolder, onEntry, status, pendingPaths)
}

@Composable
private fun PendingCreateRows(pendingCreates: List<PendingProposal>, folder: String) {
    pendingCreates
        .filter { it.path.substringBeforeLast('/', "") == folder }
        .forEach { proposal ->
            Text(
                "${proposal.path} · ${stringResource(R.string.waiting_for_master)}",
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                color = MaterialTheme.colorScheme.primary,
            )
        }
}

@Composable
private fun CreateEntryDialog(
    folder: String,
    lockEpoch: Long,
    proposalSent: Boolean,
    onDismiss: () -> Unit,
    onCreate: (String, List<Pair<String, CharArray>>) -> Unit,
) {
    var path by remember(folder) { mutableStateOf(initialCreatePath(folder)) }
    val fields = remember { mutableStateListOf(CreateField("password", SecretChars())) }
    var passwordVisible by remember { mutableStateOf(false) }
    var wasProposalSent by remember { mutableStateOf(proposalSent) }
    fun clearAndDismiss() {
        clearCreateFields(fields)
        onDismiss()
    }
    LaunchedEffect(lockEpoch) { clearCreateFields(fields) }
    LaunchedEffect(proposalSent) {
        if (proposalSent && !wasProposalSent) clearAndDismiss()
        wasProposalSent = proposalSent
    }
    AlertDialog(
        onDismissRequest = ::clearAndDismiss,
        title = { Text("New entry") },
        text = {
            CreateEntryForm(
                path,
                { path = it },
                fields,
                passwordVisible,
                {
                    passwordVisible = !passwordVisible
                },
            )
        },
        confirmButton = {
            TextButton(
                enabled = createCanSave(path, fields),
                onClick = { onCreate(path, fields.map { it.name to it.value.copy() }) },
            ) {
                Text("Save")
            }
        },
        dismissButton = {
            TextButton(onClick = ::clearAndDismiss) { Text("Cancel") }
        },
    )
}

@Composable
private fun CreateEntryForm(
    path: String,
    onPath: (String) -> Unit,
    fields: SnapshotStateList<CreateField>,
    passwordVisible: Boolean,
    onTogglePassword: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            path,
            onPath,
            label = { Text("Path") },
            singleLine = true,
        )
        fields.forEachIndexed { index, field ->
            CreateFieldRows(fields, index, field, passwordVisible, onTogglePassword)
        }
        TextButton(onClick = { fields.add(CreateField("", SecretChars())) }) {
            Text(stringResource(R.string.add_field))
        }
    }
}

@Composable
private fun CreateFieldRows(
    fields: SnapshotStateList<CreateField>,
    index: Int,
    field: CreateField,
    passwordVisible: Boolean,
    onTogglePassword: () -> Unit,
) {
    OutlinedTextField(
        field.name,
        { fields[index] = field.copy(name = it) },
        label = { Text(stringResource(R.string.field_name)) },
        singleLine = true,
    )
    OutlinedTextField(
        field.value.display(),
        {
            field.value.replace(it)
            fields[index] = field.copy()
        },
        label = { Text(field.name) },
        keyboardOptions =
            KeyboardOptions(
                keyboardType = KeyboardType.Password,
                autoCorrectEnabled = false,
            ),
        visualTransformation =
            if (passwordVisible) VisualTransformation.None else PasswordVisualTransformation(),
        trailingIcon = {
            TextButton(onClick = onTogglePassword) {
                Text(
                    if (passwordVisible) stringResource(R.string.hide)
                    else stringResource(R.string.show)
                )
            }
        },
        singleLine = true,
    )
    if (fields.size > 1) {
        TextButton(
            onClick = {
                field.value.clear()
                fields[index] = field.copy(name = "")
                fields.removeAt(index)
            }
        ) {
            Text("−")
        }
    }
}

private data class CreateField(val name: String, val value: SecretChars)

private fun initialCreatePath(folder: String): String = if (folder.isEmpty()) "" else "$folder/"

private fun createCanSave(path: String, fields: List<CreateField>): Boolean =
    path.isNotBlank() && fields.isNotEmpty() && fields.all { it.name.isNotBlank() }

private fun clearCreateFields(fields: SnapshotStateList<CreateField>) {
    fields.indices.forEach { index ->
        fields[index].value.clear()
        fields[index] = fields[index].copy(name = "")
    }
    fields.clear()
}

@Composable
private fun EmptyCatalogGuide(accessGroup: String) {
    Card(Modifier.padding(16.dp)) {
        Column(
            Modifier.fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                stringResource(R.string.empty_catalog_title),
                style = MaterialTheme.typography.titleMedium,
            )
            Text(stringResource(R.string.empty_catalog_instructions, accessGroup))
            Text("passmesh insert example/account --group ${shellQuote(accessGroup)}")
            Text("passmesh share example/account --group ${shellQuote(accessGroup)}")
            Text(stringResource(R.string.empty_catalog_finish))
        }
    }
}

private fun shellQuote(value: String): String = "'${value.replace("'", "'\\''")}'"

@Composable
private fun SearchResults(
    matches: List<CatalogEntry>,
    onEntry: (CatalogEntry) -> Unit,
    status: @Composable (String) -> Unit,
) {
    LazyColumn(Modifier.fillMaxSize()) {
        itemsIndexed(matches, key = { _, entry -> "entry:${entry.path}" }) { position, entry ->
            Column {
                if (position > 0) HorizontalDivider()
                EntryListItem(entry.path, entry.fields.size, { onEntry(entry) }) {
                    status(entry.path)
                }
            }
        }
    }
}

@Composable
private fun CatalogRows(
    index: CatalogIndex,
    folder: String,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
    status: @Composable (String) -> Unit,
    pendingPaths: Set<String>,
) {
    LazyColumn(Modifier.fillMaxSize()) {
        itemsIndexed(index.children(folder), key = { _, row -> "${row.isFolder}:${row.path}" }) {
            position,
            row ->
            Column {
                if (position > 0) HorizontalDivider()
                val name = localName(row.path)
                if (row.isFolder) {
                    Column {
                        FolderListItem(name, index.secretCount(row.path)) { onFolder(row.path) }
                        if (pendingPaths.any { it.startsWith(row.path + "/") }) {
                            Text(
                                stringResource(R.string.waiting_for_master),
                                modifier = Modifier.padding(start = 16.dp),
                                style = MaterialTheme.typography.labelSmall,
                            )
                        }
                    }
                } else {
                    index.entry(row.path)?.let { entry ->
                        EntryListItem(name, entry.fields.size, { onEntry(entry) }) {
                            status(row.path)
                        }
                    }
                }
            }
        }
    }
}

/**
 * Local when the entry's encrypted file for the current catalog is cached, cloud when it must be
 * fetched, and a spinner while [downloaded] is unknown. It says nothing about verification.
 */
@Composable
private fun DownloadIndicator(downloaded: Boolean?, check: () -> Unit) {
    if (downloaded == null) {
        LaunchedEffect(Unit) { check() }
        CircularProgressIndicator(Modifier.size(24.dp).padding(2.dp), strokeWidth = 2.dp)
        return
    }
    Icon(
        painterResource(if (downloaded) R.drawable.ic_phone_android else R.drawable.ic_cloud),
        contentDescription =
            stringResource(
                if (downloaded) R.string.downloaded_local else R.string.downloaded_cloud
            ),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
