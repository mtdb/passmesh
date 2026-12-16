package io.github.mtdb.passmesh.ui

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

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

    val canGoBack: Boolean
        get() = showStatus || selected != null || query.isNotEmpty() || currentFolder.isNotEmpty()

    /** Goes back one step. The order follows the screens stacked in `HomeRoute`. */
    fun back() {
        when {
            showStatus -> showStatus = false
            selected != null -> closeEntry()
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
        currentFolder = folder
    }

    /** Shows the top of the catalog, leaving the status screen as it is. */
    fun showCatalogRoot() {
        currentFolder = ""
        query = ""
        selected = null
    }

    fun reset() {
        showCatalogRoot()
        showStatus = false
    }
}
