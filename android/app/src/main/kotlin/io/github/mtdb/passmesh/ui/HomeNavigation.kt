package io.github.mtdb.passmesh.ui

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.mtdb.passmesh.core.CatalogEntry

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
    var showStatus by mutableStateOf(false)
    var showUnapplied by mutableStateOf(false)

    val canGoBack: Boolean
        get() =
            showStatus ||
                selected != null ||
                showUnapplied ||
                query.isNotEmpty() ||
                currentFolder.isNotEmpty()

    /** Goes back one step. The order follows the screens stacked in `HomeRoute`. */
    fun back() {
        when {
            showStatus -> showStatus = false
            selected != null -> closeEntry()
            showUnapplied -> showUnapplied = false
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
        showStatus = false
        showUnapplied = false
    }
}
