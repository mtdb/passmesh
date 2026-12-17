package io.github.mtdb.passmesh.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.ReaderDevice
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The search bar, the path to the current folder and its contents, or the search results. Rows show
 * local names; search results show full paths because they come from every folder.
 */
@Composable
internal fun CatalogScreen(
    index: CatalogIndex,
    folder: String,
    query: String,
    onQuery: (String) -> Unit,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
    device: ReaderDevice,
    accessGroup: String,
    cacheEpoch: Int,
) {
    var searchResult by
        remember(index) {
            mutableStateOf<Pair<String, List<CatalogEntry>>?>(null)
        }
    var searching by remember(index) { mutableStateOf(false) }
    CatalogSearchEffect(index, query, { searchResult = it }, { searching = it })
    Column(Modifier.fillMaxSize()) {
        CatalogSearchBar(query, onQuery, Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
        if (query.isBlank()) {
            if (folder.isNotEmpty()) {
                CatalogBreadcrumbs(folder, onFolder, Modifier.padding(horizontal = 4.dp))
            }
            FolderContent(index, folder, device, accessGroup, cacheEpoch, onFolder, onEntry)
        } else {
            SearchResults(query, searchResult, searching, device, cacheEpoch, onEntry)
        }
    }
}

@Composable
private fun CatalogSearchEffect(
    index: CatalogIndex,
    query: String,
    onResults: (Pair<String, List<CatalogEntry>>?) -> Unit,
    onSearching: (Boolean) -> Unit,
) {
    LaunchedEffect(index, query) {
        if (query.isBlank()) {
            onResults(null)
            onSearching(false)
        } else {
            val requestedQuery = query
            onSearching(true)
            val matches = withContext(Dispatchers.Default) { index.search(requestedQuery) }
            if (query == requestedQuery) {
                onResults(requestedQuery to matches)
                onSearching(false)
            }
        }
    }
}

@Composable
private fun FolderContent(
    index: CatalogIndex,
    folder: String,
    device: ReaderDevice,
    accessGroup: String,
    cacheEpoch: Int,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
) {
    if (folder.isEmpty() && index.allEntries.isEmpty()) {
        EmptyCatalogGuide(accessGroup)
    } else {
        CatalogRows(index.children(folder), index, device, cacheEpoch, onFolder, onEntry)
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
    query: String,
    searchResult: Pair<String, List<CatalogEntry>>?,
    searching: Boolean,
    device: ReaderDevice,
    cacheEpoch: Int,
    onEntry: (CatalogEntry) -> Unit,
) {
    val matches = searchResult?.takeIf { it.first == query }?.second
    if (searching && matches == null) {
        Text(stringResource(R.string.searching), Modifier.padding(16.dp))
    } else {
        LazyColumn(Modifier.fillMaxSize()) {
            itemsIndexed(matches.orEmpty(), key = { _, entry -> "entry:${entry.path}" }) {
                position,
                entry ->
                Column {
                    if (position > 0) HorizontalDivider()
                    EntryListItem(entry.path, entry.fields.size, { onEntry(entry) }) {
                        DownloadIndicator(device, entry.path, cacheEpoch)
                    }
                }
            }
        }
    }
}

@Composable
private fun CatalogRows(
    rows: List<CatalogRow>,
    index: CatalogIndex,
    device: ReaderDevice,
    cacheEpoch: Int,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
) {
    LazyColumn(Modifier.fillMaxSize()) {
        itemsIndexed(rows, key = { _, row -> "${row.isFolder}:${row.path}" }) { position, row ->
            Column {
                if (position > 0) HorizontalDivider()
                CatalogRowView(row, index, device, cacheEpoch, onFolder, onEntry)
            }
        }
    }
}

@Composable
private fun CatalogRowView(
    row: CatalogRow,
    index: CatalogIndex,
    device: ReaderDevice,
    cacheEpoch: Int,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
) {
    val name = localName(row.path)
    if (row.isFolder) {
        FolderListItem(name, index.secretCount(row.path)) { onFolder(row.path) }
        return
    }
    val entry = index.entry(row.path) ?: return
    EntryListItem(name, entry.fields.size, { onEntry(entry) }) {
        DownloadIndicator(device, row.path, cacheEpoch)
    }
}

/**
 * Local when the entry's encrypted file for the current catalog is cached, cloud when it must be
 * fetched. It says nothing about verification.
 */
@Composable
private fun DownloadIndicator(device: ReaderDevice, path: String, cacheEpoch: Int) {
    var downloaded by remember(device, path, cacheEpoch) { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(device, path, cacheEpoch) {
        runWork({ device.isDownloaded(path) }) { result -> downloaded = result.getOrDefault(false) }
    }
    val status = downloaded
    if (status == null) {
        CircularProgressIndicator(Modifier.size(24.dp).padding(2.dp), strokeWidth = 2.dp)
    } else {
        Icon(
            painterResource(if (status) R.drawable.ic_phone_android else R.drawable.ic_cloud),
            contentDescription =
                stringResource(
                    if (status) R.string.downloaded_local else R.string.downloaded_cloud
                ),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
