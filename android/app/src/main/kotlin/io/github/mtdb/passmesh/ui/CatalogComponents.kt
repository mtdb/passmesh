package io.github.mtdb.passmesh.ui

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TooltipAnchorPosition
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.EntryContents

/**
 * The catalog's app bar: the app name at the top of the catalog, otherwise the folder's own name
 * with an Up icon. Lock stays one tap away; Settings is in the overflow menu, and so are the
 * unapplied changes when there are any.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CatalogTopAppBar(
    folder: String,
    busy: Boolean,
    unlocked: Boolean,
    onUp: () -> Unit,
    onSync: () -> Unit,
    onLock: () -> Unit,
    onSettings: () -> Unit,
    onUnapplied: (() -> Unit)?,
) {
    TopAppBar(
        title = {
            if (folder.isEmpty()) {
                PassmeshName()
            } else {
                Text(localName(folder), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        },
        navigationIcon = {
            if (folder.isNotEmpty()) {
                TooltipIconButton(R.drawable.ic_arrow_back, R.string.navigate_up, onUp, !busy)
            }
        },
        actions = {
            TooltipIconButton(R.drawable.ic_sync, R.string.sync, onSync, !busy)
            TooltipIconButton(lockIcon(unlocked), lockLabel(unlocked), onLock, !busy)
            OverflowMenu(busy, onSettings, onUnapplied)
        },
    )
}

@Composable
internal fun PassmeshName(
    style: androidx.compose.ui.text.TextStyle = MaterialTheme.typography.titleLarge
) {
    val title = buildAnnotatedString {
        append("pass")
        withStyle(SpanStyle(color = MaterialTheme.colorScheme.primary)) { append("mesh") }
    }
    Text(title, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun OverflowMenu(busy: Boolean, onSettings: () -> Unit, onUnapplied: (() -> Unit)?) {
    var expanded by remember { mutableStateOf(false) }
    TooltipIconButton(R.drawable.ic_more_vert, R.string.more_options, { expanded = true }, !busy)
    DropdownMenu(expanded = expanded && !busy, onDismissRequest = { expanded = false }) {
        DropdownMenuItem(
            text = { Text(stringResource(R.string.settings)) },
            onClick = {
                expanded = false
                onSettings()
            },
        )
        if (onUnapplied != null) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.unapplied_changes)) },
                onClick = {
                    expanded = false
                    onUnapplied()
                },
            )
        }
    }
}

/** An icon-only button whose label is read by TalkBack and shown as a tooltip on long press. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TooltipIconButton(
    @DrawableRes icon: Int,
    @StringRes label: Int,
    onClick: () -> Unit,
    enabled: Boolean = true,
) {
    val text = stringResource(label)
    TooltipBox(
        positionProvider =
            TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Below),
        tooltip = { PlainTooltip { Text(text) } },
        state = rememberTooltipState(),
    ) {
        IconButton(onClick = onClick, enabled = enabled) {
            Icon(painterResource(icon), contentDescription = text)
        }
    }
}

/**
 * A rounded search field. It never requests focus by itself, so the keyboard opens only when the
 * user taps it.
 */
@Composable
internal fun CatalogSearchBar(
    query: String,
    onQuery: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val focusManager = LocalFocusManager.current
    val container = MaterialTheme.colorScheme.surfaceContainerHigh
    TextField(
        value = query,
        onValueChange = onQuery,
        modifier = modifier.fillMaxWidth(),
        placeholder = { Text(stringResource(R.string.search)) },
        leadingIcon = { Icon(painterResource(R.drawable.ic_search), contentDescription = null) },
        trailingIcon = {
            if (query.isNotEmpty()) {
                TooltipIconButton(R.drawable.ic_close, R.string.clear_search, { onQuery("") })
            }
        },
        singleLine = true,
        shape = MaterialTheme.shapes.extraLarge,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
        colors =
            TextFieldDefaults.colors(
                focusedContainerColor = container,
                unfocusedContainerColor = container,
                focusedIndicatorColor = Color.Transparent,
                unfocusedIndicatorColor = Color.Transparent,
            ),
    )
}

/**
 * The path to [path], the current folder or the open entry: a home icon for the top of the catalog,
 * then each ancestor folder, which opens that folder directly. The current folder or entry is the
 * last segment and is not clickable. The folder view and the entry inspector share this row, so
 * both look the same. It scrolls sideways for deep paths and keeps the last segment in view.
 */
@Composable
internal fun CatalogBreadcrumbs(
    path: String,
    onFolder: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val scroll = rememberScrollState()
    LaunchedEffect(path, scroll.maxValue) { scroll.scrollTo(scroll.maxValue) }
    Row(
        modifier.fillMaxWidth().horizontalScroll(scroll),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TooltipIconButton(R.drawable.ic_home, R.string.catalog_top, { onFolder("") })
        val ancestors = folderAncestors(path)
        ancestors.forEachIndexed { position, path ->
            Icon(
                painterResource(R.drawable.ic_chevron_right),
                contentDescription = null,
                modifier = Modifier.size(16.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (position == ancestors.lastIndex) {
                Text(
                    localName(path),
                    modifier = Modifier.padding(horizontal = 8.dp).semantics { heading() },
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            } else {
                Text(
                    localName(path),
                    modifier =
                        Modifier.minimumInteractiveComponentSize()
                            .clickable(role = Role.Button) { onFolder(path) }
                            .padding(horizontal = 8.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
    }
}

/** A folder row: its local name, the number of entries below it, any [state] and a chevron. */
@Composable
internal fun FolderListItem(
    name: String,
    secretCount: Int,
    @StringRes state: Int?,
    onClick: () -> Unit,
) {
    ListItem(
        headlineContent = { ItemName(name) },
        modifier = Modifier.clickable(onClick = onClick),
        supportingContent = {
            ItemDetails(
                pluralStringResource(R.plurals.folder_secret_count, secretCount, secretCount),
                state,
            )
        },
        leadingContent = {
            Icon(painterResource(R.drawable.ic_folder), stringResource(R.string.folder))
        },
        trailingContent = { Chevron() },
    )
}

/**
 * An entry row: its name, the number of fields, the [state] of a pending change, the download
 * [status] and a chevron. It never shows field values.
 */
@Composable
internal fun EntryListItem(
    name: String,
    contents: EntryContents,
    @StringRes state: Int?,
    onClick: () -> Unit,
    status: @Composable () -> Unit,
) {
    ListItem(
        headlineContent = { ItemName(name) },
        modifier = Modifier.clickable(onClick = onClick),
        supportingContent = {
            ItemDetails(contentsSummary(contents), state)
        },
        leadingContent = {
            Icon(painterResource(R.drawable.ic_key), stringResource(R.string.entry))
        },
        trailingContent = {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                status()
                Chevron()
            }
        },
    )
}

/** The number of fields, and whether there is a note, which is not counted as one. */
@Composable
internal fun contentsSummary(contents: EntryContents): String {
    val count = contents.fields.size
    if (count == 0 && contents.hasNote) return stringResource(R.string.entry_only_note)
    val fields = pluralStringResource(R.plurals.entry_field_count, count, count)
    return if (contents.hasNote) stringResource(R.string.entry_and_note, fields) else fields
}

@Composable
private fun ItemDetails(count: String, @StringRes state: Int?) {
    Column {
        Text(count)
        if (state != null) {
            Text(stringResource(state), color = MaterialTheme.colorScheme.primary)
        }
    }
}

@Composable
private fun ItemName(name: String) {
    Text(name, maxLines = 2, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun Chevron() {
    Icon(painterResource(R.drawable.ic_chevron_right), contentDescription = null)
}

internal fun lockIcon(unlocked: Boolean): Int =
    if (unlocked) R.drawable.ic_lock_open else R.drawable.ic_lock

internal fun lockLabel(unlocked: Boolean): Int =
    if (unlocked) R.string.lock_unlocked_action else R.string.status_locked
