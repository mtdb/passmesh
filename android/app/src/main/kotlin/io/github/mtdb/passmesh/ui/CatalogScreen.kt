package io.github.mtdb.passmesh.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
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
    pendingPaths: Set<String>,
    pendingCreates: List<PendingProposal>,
) {
    val status: @Composable (String) -> Unit = { path ->
        CatalogRowStatus(path, downloaded, onCheckDownloaded, pendingPaths)
    }
    // Writers have the New entry button over the list's end, so the last row can scroll above it.
    val listPadding = PaddingValues(bottom = if (writeAccess) 88.dp else 0.dp)
    Column(Modifier.fillMaxSize()) {
        CatalogSearchBar(query, onQuery, Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
        PendingCreateRows(pendingCreates, folder)
        CatalogBody(
            index,
            folder,
            query,
            accessGroup,
            onFolder,
            onEntry,
            status,
            pendingPaths,
            listPadding,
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
    listPadding: PaddingValues,
) {
    if (query.isNotBlank()) {
        // A linear scan of names, well under the 100 ms budget for 1,000 entries.
        val matches = remember(index, query) { index.search(query) }
        SearchResults(matches, onEntry, status, listPadding)
        return
    }
    if (folder.isEmpty() && index.allEntries.isEmpty()) {
        EmptyCatalogGuide(accessGroup)
        return
    }
    if (folder.isNotEmpty()) {
        CatalogBreadcrumbs(folder, onFolder, Modifier.padding(horizontal = 4.dp))
    }
    CatalogRows(index, folder, onFolder, onEntry, status, pendingPaths, listPadding)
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
    listPadding: PaddingValues,
) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = listPadding) {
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
    listPadding: PaddingValues,
) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = listPadding) {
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
