package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.PendingChange

/**
 * A folder and an entry can have the same path, and so can an approved entry and a pending new one.
 * They are separate rows; [entryId] tells entries apart.
 */
data class CatalogRow(val path: String, val isFolder: Boolean, val entryId: String = "")

/** The last segment of a path, shown when its parent folder is already on screen. */
internal fun localName(path: String): String = path.substringAfterLast('/')

/** The paths from the first level down to [folder], such as `dev` and `dev/aws` for `dev/aws`. */
internal fun folderAncestors(folder: String): List<String> {
    if (folder.isEmpty()) return emptyList()
    val parts = folder.split('/')
    return parts.indices.map { parts.take(it + 1).joinToString("/") }
}

/**
 * An immutable snapshot of names from one accepted catalog and this phone's own pending changes,
 * never field values. An entry with a waiting update appears once, as its local version.
 */
class CatalogIndex(approved: List<CatalogEntry>, pending: List<PendingChange> = emptyList()) {
    /** The entries of the accepted catalog, without any local version. */
    val approved: List<CatalogEntry> = approved.map { it.copy(fields = it.fields.toList()) }
    private val entries = browsableEntries(this.approved, pending)
    private val approvedById = this.approved.associateBy { it.id }
    private val entriesByRow = entries.associateBy { it.path to it.id }
    val allEntries: List<CatalogEntry>
        get() = entries

    /** The first entry with [path]; an approved one comes before a pending new one. */
    fun entry(path: String): CatalogEntry? = entries.firstOrNull { it.path == path }

    fun entry(row: CatalogRow): CatalogEntry? = entriesByRow[row.path to row.entryId]

    /** The approved version of the entry [id], if the catalog has it. */
    fun approvedEntry(id: String): CatalogEntry? = approvedById[id]

    /** The version of the entry [id] that is shown by default. */
    fun defaultEntry(id: String): CatalogEntry? = entries.firstOrNull { it.id == id }

    fun withPending(pending: List<PendingChange>) = CatalogIndex(approved, pending)

    private val searchable =
        this.entries.map { entry ->
            entry to (listOf(entry.path) + entry.fields).map { it.lowercase() }
        }
    private val secretCountsByFolder: Map<String, Int> = buildMap {
        for (entry in this@CatalogIndex.entries) {
            val parts = entry.path.split('/')
            for (i in 1 until parts.size) {
                val folder = parts.take(i).joinToString("/")
                put(folder, (get(folder) ?: 0) + 1)
            }
        }
    }
    private val folders: Map<String, List<CatalogRow>> = buildMap {
        val rows = mutableMapOf<String, MutableSet<CatalogRow>>()
        for (entry in this@CatalogIndex.entries) {
            val parts = entry.path.split('/')
            for (i in 1 until parts.size) {
                val parent = parts.take(i - 1).joinToString("/")
                val path = parts.take(i).joinToString("/")
                rows.getOrPut(parent) { mutableSetOf() }.add(CatalogRow(path, true))
            }
            val parent = parts.dropLast(1).joinToString("/")
            rows.getOrPut(parent) { mutableSetOf() }.add(CatalogRow(entry.path, false, entry.id))
        }
        for ((parent, children) in rows) {
            put(parent, children.sortedWith(compareBy({ it.path }, { !it.isFolder })))
        }
    }

    fun children(folder: String): List<CatalogRow> = folders[folder].orEmpty()

    fun secretCount(folder: String): Int = secretCountsByFolder[folder] ?: 0

    fun search(query: String): List<CatalogEntry> {
        val needle = query.trim().lowercase()
        if (needle.isEmpty()) return emptyList()
        return searchable.filter { (_, names) -> names.any { needle in it } }.map { it.first }
    }
}
