package io.github.mtdb.passmesh.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.mtdb.passmesh.R

// The rows that the settings pages are made of. Each whole row is the touch target.

@Composable
internal fun SettingsSection(@StringRes title: Int) {
    Text(
        stringResource(title),
        modifier =
            Modifier.padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 4.dp).semantics {
                heading()
            },
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
    )
}

/**
 * A setting that opens a page or a dialog. A [chevron] marks the ones that open a page, whose
 * [detail] is only a preview and may be cut.
 */
@Composable
internal fun SettingsRow(
    @StringRes title: Int,
    detail: String,
    enabled: Boolean,
    chevron: Boolean = false,
    onClick: () -> Unit,
) {
    ListItem(
        headlineContent = { Text(stringResource(title)) },
        modifier = Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        supportingContent = {
            Text(
                detail,
                maxLines = if (chevron) 1 else Int.MAX_VALUE,
                overflow = TextOverflow.Ellipsis,
            )
        },
        trailingContent =
            if (chevron) {
                { Icon(painterResource(R.drawable.ic_chevron_right), contentDescription = null) }
            } else null,
    )
}

@Composable
internal fun SettingsSwitch(
    @StringRes title: Int,
    @StringRes detail: Int,
    checked: Boolean,
    enabled: Boolean,
    onChange: (Boolean) -> Unit,
) {
    ListItem(
        headlineContent = { Text(stringResource(title)) },
        modifier =
            Modifier.toggleable(
                value = checked,
                enabled = enabled,
                role = Role.Switch,
                onValueChange = onChange,
            ),
        supportingContent = { Text(stringResource(detail)) },
        trailingContent = { Switch(checked, onCheckedChange = null, enabled = enabled) },
    )
}

/** A fact to read, with what it is for when that is not obvious. */
@Composable
internal fun InfoRow(@StringRes title: Int, value: String, @StringRes help: Int? = null) {
    ListItem(
        headlineContent = { Text(value) },
        overlineContent = { Text(stringResource(title)) },
        supportingContent = help?.let { { Text(stringResource(it)) } },
    )
}

/** A public identifier, [shown] in a readable form and copied as its exact [value]. */
@Composable
internal fun IdentifierRow(
    @StringRes title: Int,
    value: String,
    @StringRes copyLabel: Int,
    shown: String = value,
) {
    val context = LocalContext.current
    ListItem(
        headlineContent = {
            Text(
                shown,
                fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.bodyMedium,
            )
        },
        overlineContent = { Text(stringResource(title)) },
        trailingContent = {
            IconButton(onClick = { ClipboardExpiry.copy(context, value, sensitive = false) }) {
                Icon(painterResource(R.drawable.ic_content_copy), stringResource(copyLabel))
            }
        },
    )
}
