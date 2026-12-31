package io.github.mtdb.passmesh.ui

import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.InterceptPlatformTextInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.PlatformTextInputMethodRequest
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.core.view.WindowCompat
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.EntryContents
import io.github.mtdb.passmesh.core.EntryTextCheck
import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.core.TextProblem

/**
 * What the editor opens with: the approved entry being changed, or null for a new one, its path and
 * its text as the CLI's `edit` shows it. [replaces] is the unapplied change that saving replaces.
 */
internal data class EntryDraft(
    val entry: CatalogEntry?,
    val path: String,
    val text: String,
    val replaces: String = "",
)

internal fun initialCreatePath(folder: String): String = if (folder.isEmpty()) "" else "$folder/"

/**
 * The editor's path and text, and what the CLI's parser reads in them. The checks run in the Go
 * core again only when the text or path changes.
 */
@Stable
private class EditorForm(val draft: EntryDraft) {
    var path by mutableStateOf(draft.path)
    var text by mutableStateOf(draft.text)
    val creating = draft.entry == null
    val check by derivedStateOf { Reader.checkEntryText(text) }
    private val pathValid by derivedStateOf { !creating || Reader.validPath(path) }

    /** A path is marked only once the user has changed it, not for the prefilled folder. */
    val pathError: Boolean
        get() = path != draft.path && !pathValid

    val changed: Boolean
        get() = path != draft.path || text != draft.text

    /**
     * A new entry, or an unapplied change that is sent again, can be saved as soon as it parses; a
     * changed one only once it differs.
     */
    val canSave: Boolean
        get() =
            check.problem == null &&
                pathValid &&
                (creating || changed || draft.replaces.isNotEmpty())
}

/**
 * The full-screen editor for a new or changed entry. The entry is one text in the CLI's `edit`
 * format, checked by the same parser as the CLI while it is typed. Saving sends a proposal; the
 * editor closes once it is sent, and on lock.
 */
@Composable
internal fun EntryEditor(home: HomeState) {
    val draft = home.editor ?: return
    val form = remember(draft) { EditorForm(draft) }
    var confirmDiscard by remember(draft) { mutableStateOf(false) }
    if (home.editorHidden) return
    val close = {
        if (!home.busy) {
            if (form.changed) confirmDiscard = true else home.clearEditor()
        }
    }
    Dialog(
        onDismissRequest = close,
        properties =
            DialogProperties(
                dismissOnClickOutside = false,
                securePolicy = SecureFlagPolicy.SecureOn,
                usePlatformDefaultWidth = false,
                decorFitsSystemWindows = false,
            ),
    ) {
        DialogSystemBars()
        Scaffold(
            topBar = {
                EditorTopBar(form.creating, !home.busy && form.canSave, close) {
                    home.saveEditor(form.path, form.text)
                }
            }
        ) { padding ->
            EditorBody(home, form, padding)
        }
    }
    if (confirmDiscard) {
        DiscardDialog(onKeep = { confirmDiscard = false }, onDiscard = home::clearEditor)
    }
}

@Composable
private fun EditorBody(home: HomeState, form: EditorForm, padding: PaddingValues) {
    Column(
        Modifier.fillMaxSize()
            .padding(padding)
            .consumeWindowInsets(padding)
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (home.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        HomeMessage(home)
        if (!form.creating && form.draft.replaces.isNotEmpty()) {
            Text(stringResource(R.string.edit_again_warning))
        }
        IncognitoKeyboard {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (form.creating) {
                    PathField(form.path, { form.path = it }, form.pathError)
                } else {
                    Text(
                        form.draft.path,
                        style = editorTextStyle(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                ContentsField(form.text, { form.text = it }, form.check)
            }
        }
        FormatHelp()
    }
}

/**
 * An edge-to-edge dialog has its own window, which does not follow the activity's system bars: give
 * its status and navigation bar icons the contrast of the current theme.
 */
@Composable
private fun DialogSystemBars() {
    val view = LocalView.current
    val light = !isSystemInDarkTheme()
    SideEffect {
        val window = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
        }
    }
}

/** Asks the keyboard not to learn from what is typed in [content]: paths and values are private. */
@Composable
private fun IncognitoKeyboard(content: @Composable () -> Unit) {
    InterceptPlatformTextInput(
        interceptor = { request, next ->
            next.startInputMethod(
                object : PlatformTextInputMethodRequest {
                    override fun createInputConnection(outAttributes: EditorInfo): InputConnection {
                        val connection = request.createInputConnection(outAttributes)
                        outAttributes.imeOptions =
                            outAttributes.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
                        return connection
                    }
                }
            )
        },
        content = content,
    )
}

@Composable
private fun EditorTopBar(
    creating: Boolean,
    canSave: Boolean,
    onClose: () -> Unit,
    onSave: () -> Unit,
) {
    TopAppBar(
        title = {
            Text(stringResource(if (creating) R.string.new_entry else R.string.edit_entry_title))
        },
        navigationIcon = {
            IconButton(onClick = onClose) {
                Icon(painterResource(R.drawable.ic_close), stringResource(R.string.close))
            }
        },
        actions = {
            TextButton(onClick = onSave, enabled = canSave) { Text(stringResource(R.string.save)) }
        },
    )
}

@Composable
private fun PathField(path: String, onPath: (String) -> Unit, invalid: Boolean) {
    OutlinedTextField(
        path,
        onPath,
        label = { Text(stringResource(R.string.entry_path)) },
        supportingText = { Text(stringResource(R.string.entry_path_hint)) },
        isError = invalid,
        singleLine = true,
        textStyle = editorTextStyle(),
        keyboardOptions =
            KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.Uri,
                imeAction = ImeAction.Next,
            ),
        modifier = Modifier.fillMaxWidth(),
    )
}

/**
 * The entry's text. The password keyboard type keeps the keyboard from suggesting or learning
 * values; the field still shows them, as the CLI's editor does.
 */
@Composable
private fun ContentsField(text: String, onText: (String) -> Unit, check: EntryTextCheck) {
    val showProblem = check.problem != null && text.isNotBlank()
    OutlinedTextField(
        text,
        onText,
        label = { Text(stringResource(R.string.entry_contents)) },
        placeholder = {
            Text(stringResource(R.string.entry_contents_placeholder), style = editorTextStyle())
        },
        supportingText = {
            Text(
                checkText(check),
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        },
        isError = showProblem,
        minLines = 8,
        textStyle = editorTextStyle(),
        keyboardOptions =
            KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.Password,
            ),
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun editorTextStyle(): TextStyle =
    MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace)

/** What the parser found, by field names and line numbers only, never by values. */
@Composable
private fun checkText(check: EntryTextCheck): String =
    when (check.problem) {
        null -> readText(EntryContents(check.fields))
        TextProblem.EMPTY -> stringResource(R.string.entry_text_empty)
        TextProblem.FORM -> stringResource(R.string.entry_text_form, check.line)
        TextProblem.REPEATED -> stringResource(R.string.entry_text_repeated, check.line)
        TextProblem.NOTE -> stringResource(R.string.entry_text_note, check.line)
    }

/** The field names that the parser read, and whether there is a note. */
@Composable
private fun readText(contents: EntryContents): String {
    val count = contents.fields.size
    if (count == 0) return stringResource(R.string.entry_only_note)
    val names = contents.fields.joinToString(", ")
    val fields = pluralStringResource(R.plurals.entry_text_fields, count, count, names)
    return if (contents.hasNote) stringResource(R.string.entry_text_and_note, fields) else fields
}

@Composable
private fun FormatHelp() {
    var open by remember { mutableStateOf(false) }
    Column {
        TextButton(onClick = { open = !open }) {
            Text(stringResource(if (open) R.string.entry_format_hide else R.string.entry_format))
        }
        if (open) {
            Text(
                stringResource(R.string.entry_format_help),
                modifier = Modifier.padding(horizontal = 12.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun DiscardDialog(onKeep: () -> Unit, onDiscard: () -> Unit) {
    AlertDialog(
        onDismissRequest = onKeep,
        title = { Text(stringResource(R.string.discard_changes)) },
        confirmButton = {
            TextButton(onClick = onDiscard) { Text(stringResource(R.string.discard)) }
        },
        dismissButton = {
            TextButton(onClick = onKeep) { Text(stringResource(R.string.keep_editing)) }
        },
    )
}
