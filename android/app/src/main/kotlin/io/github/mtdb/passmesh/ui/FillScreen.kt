package io.github.mtdb.passmesh.ui

import android.content.Context
import android.content.pm.PackageManager
import android.content.pm.PackageManager.ApplicationInfoFlags
import android.os.SystemClock
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.autofill.EntryLink
import io.github.mtdb.passmesh.autofill.FillTarget
import io.github.mtdb.passmesh.autofill.LoginField
import io.github.mtdb.passmesh.autofill.LoginRequest
import io.github.mtdb.passmesh.autofill.TargetResolver
import io.github.mtdb.passmesh.autofill.matches
import io.github.mtdb.passmesh.core.CatalogEntry
import kotlinx.coroutines.delay

/** One fill in [target]. Linking an entry and filling it are separate choices of the user. */
internal class FillSession(
    private val home: HomeState,
    private val request: LoginRequest,
    val target: FillTarget?,
    private val expiresAt: Long,
    private val resolve: () -> FillTarget?,
) {
    fun remainingMillis(): Long = maxOf(0, expiresAt - SystemClock.elapsedRealtime())

    /** The entries that the user has linked to this app or site. */
    fun linked(entries: List<CatalogEntry>): List<CatalogEntry> = entries.filter { entry ->
        home.links.any { target != null && target.matches(it.target) && it.isFor(entry) }
    }

    fun link(entry: CatalogEntry) {
        if (target != null) home.link(EntryLink(target, entry.id, entry.path))
    }

    fun fill(entry: CatalogEntry) =
        home.request(SecretAction.Fill(entry, request.ids.keys) { mayFill(entry) })

    /** Checks the time, the app and the stored link again, on the worker thread. */
    private fun mayFill(entry: CatalogEntry): Boolean {
        val current = resolve()
        return remainingMillis() > 0 &&
            current != null &&
            current == target &&
            home.isLinked { current.matches(it.target) && it.isFor(entry) }
    }
}

@Composable
internal fun FillScreen(
    request: LoginRequest,
    expiresAt: Long,
    onFill: (Map<LoginField, String>) -> Unit,
) {
    val context = LocalContext.current
    val home = remember { HomeState(context) }
    val session = remember {
        val resolver = TargetResolver(context.packageManager)
        val resolve = { resolver.resolve(request.packageName, request.webHost) }
        FillSession(home, request, resolve(), expiresAt, resolve)
    }
    var expired by remember { mutableStateOf(false) }
    HomeLifecycle(home)
    LaunchedEffect(session) {
        while (session.remainingMillis() > 0) delay(session.remainingMillis())
        expired = true
        home.lock()
    }
    LaunchedEffect(home.fillValues) { home.fillValues?.let(onFill) }
    Scaffold { padding ->
        Column(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).imePadding()) {
            if (home.busy) BusyIndicator()
            FillHeader(session.target)
            when {
                expired -> FillNote(R.string.fill_expired)
                session.target == null -> FillNote(R.string.fill_not_trusted)
                home.index != null -> FillChoices(home, session)
                home.ready && !home.busy -> FillNote(R.string.fill_open_passmesh)
            }
        }
    }
    if (!expired) SecretDialogs(home)
}

@Composable
private fun FillHeader(target: FillTarget?) {
    Column(Modifier.padding(16.dp)) {
        Text(
            stringResource(R.string.fill_title),
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.semantics { heading() },
        )
        if (target != null) {
            Text(targetName(target), style = MaterialTheme.typography.titleMedium)
            // Any app can choose its label, but not its package name.
            if (target is FillTarget.App) {
                Text(
                    target.packageName,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun FillNote(text: Int) {
    Text(stringResource(text), Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
}

/** The linked entries to fill, and the others to link first. */
@Composable
private fun FillChoices(home: HomeState, session: FillSession) {
    val index = home.index ?: return
    val pending = home.pendingChanges
    val entries = remember(index, pending) { fillableEntries(index, pending) }
    val labels = remember(index, pending) { rowLabels(index, pending) }
    val linked = session.linked(entries)
    var query by remember { mutableStateOf("") }
    var linking by remember { mutableStateOf(false) }
    var chosen by remember { mutableStateOf<CatalogEntry?>(null) }
    HomeMessage(home, Modifier.padding(horizontal = 16.dp))
    if (home.unlockFlow.current != null) return
    if (linked.isNotEmpty() && !linking) {
        EntryChoices(linked, labels) { if (!home.busy) session.fill(it) }
        TextButton(onClick = { linking = true }, Modifier.padding(horizontal = 8.dp)) {
            Text(stringResource(R.string.fill_link_another))
        }
        return
    }
    FillNote(R.string.fill_choose_link)
    CatalogSearchBar(query, { query = it }, Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
    val matches =
        remember(entries, linked, query) {
            val found =
                if (query.isBlank()) entries else index.search(query).filter { it in entries }
            found - linked.toSet()
        }
    EntryChoices(matches, labels) { chosen = it }
    chosen?.let { entry ->
        LinkDialog(
            entry,
            checkNotNull(session.target),
            onLink = {
                chosen = null
                linking = false
                session.link(entry)
            },
            onDismiss = { chosen = null },
        )
    }
}

@Composable
private fun EntryChoices(
    entries: List<CatalogEntry>,
    labels: Map<CatalogEntry, Int>,
    onEntry: (CatalogEntry) -> Unit,
) {
    LazyColumn {
        items(entries, key = { "${it.path}:${it.id}" }) { entry ->
            Column {
                EntryListItem(entry.path, entry.fields.size, labels[entry], { onEntry(entry) }) {}
                HorizontalDivider()
            }
        }
    }
}

@Composable
private fun LinkDialog(
    entry: CatalogEntry,
    target: FillTarget,
    onLink: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.fill_link_title)) },
        text = { Text(stringResource(R.string.fill_link_text, entry.path, targetName(target))) },
        confirmButton = {
            TextButton(onClick = onLink) { Text(stringResource(R.string.fill_link)) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
    )
}

/** The site's host, or the app's label, which falls back to its package name. */
@Composable
internal fun targetName(target: FillTarget): String {
    val context = LocalContext.current
    return remember(target) {
        when (target) {
            is FillTarget.Site -> target.host
            is FillTarget.App -> appLabel(context, target.packageName)
        }
    }
}

private fun appLabel(context: Context, packageName: String): String =
    try {
        val packages = context.packageManager
        packages
            .getApplicationInfo(packageName, ApplicationInfoFlags.of(0))
            .loadLabel(packages)
            .toString()
    } catch (_: PackageManager.NameNotFoundException) {
        packageName
    }
