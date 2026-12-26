package io.github.mtdb.passmesh.ui

import androidx.annotation.StringRes
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.CatalogEntry

/** A page of the settings. Every page but [MAIN] is opened from [MAIN]. */
internal enum class SettingsPage(@param:StringRes val title: Int) {
    MAIN(R.string.settings),
    LINKS(R.string.linked_logins),
    DEVICE(R.string.this_device),
    REPOSITORY(R.string.repository),
}

/**
 * Where the user is in the accepted catalog. The system back button retraces it one step at a time,
 * like the on-screen Back button and the app bar's Up icon, and leaves the app only from the top of
 * the catalog. Breadcrumbs set [currentFolder] directly and add no back steps.
 */
@Stable
internal class HomeNavigation(private val onLeaveEntry: () -> Unit) {
    var currentFolder by mutableStateOf("")
    var query by mutableStateOf("")
    var selected by mutableStateOf<CatalogEntry?>(null)
    /** The open settings page. The unapplied changes, and an entry of theirs, open over it. */
    var settings by mutableStateOf<SettingsPage?>(null)
    var showUnapplied by mutableStateOf(false)

    val canGoBack: Boolean
        get() =
            selected != null ||
                showUnapplied ||
                settings != null ||
                query.isNotEmpty() ||
                currentFolder.isNotEmpty()

    /** Goes back one step. The order follows the screens stacked in `HomeRoute`. */
    fun back() {
        when {
            selected != null -> closeEntry()
            showUnapplied -> showUnapplied = false
            settings == SettingsPage.MAIN -> settings = null
            settings != null -> settings = SettingsPage.MAIN
            query.isNotEmpty() -> query = ""
            currentFolder.isNotEmpty() -> up()
        }
    }

    /** Leaving an entry locks SK, so nothing stays unlocked for an entry that is not shown. */
    fun closeEntry() {
        onLeaveEntry()
        selected = null
    }

    fun up() {
        currentFolder = currentFolder.substringBeforeLast('/', "")
    }

    /** Opens a breadcrumb destination and clears the active entry before showing its folder. */
    fun openFolder(folder: String) {
        if (selected != null) closeEntry()
        showUnapplied = false
        settings = null
        currentFolder = folder
    }

    /**
     * Shows a newly accepted catalog where the user was: the open folder or its nearest ancestor
     * that still exists, and the same search. Entries are opened from the catalog, never while it
     * is being replaced, so there is no entry to keep.
     */
    fun keepWithin(index: CatalogIndex) {
        if (selected != null) closeEntry()
        while (currentFolder.isNotEmpty() && index.children(currentFolder).isEmpty()) up()
    }

    fun reset() {
        if (selected != null) closeEntry()
        currentFolder = ""
        query = ""
        settings = null
        showUnapplied = false
    }
}
