package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.CatalogEntry

/** A folder and an entry can have the same path and are represented separately. */
data class CatalogRow(val path: String, val isFolder: Boolean)

/** The last segment of a path, shown when its parent folder is already on screen. */
internal fun localName(path: String): String = path.substringAfterLast('/')

/** The paths from the first level down to [folder], such as `dev` and `dev/aws` for `dev/aws`. */
internal fun folderAncestors(folder: String): List<String> {
    if (folder.isEmpty()) return emptyList()
    val parts = folder.split('/')
    return parts.indices.map { parts.take(it + 1).joinToString("/") }
}

/** An immutable snapshot of names from one accepted catalog, never field values. */
class CatalogIndex(entries: List<CatalogEntry>) {
    private val entries = entries.map {
        CatalogEntry(it.path, it.fields.toList(), it.id, it.sha256)
    }
    private val entriesByPath = this.entries.associateBy { it.path }
    val allEntries: List<CatalogEntry>
        get() = entries

    fun entry(path: String): CatalogEntry? = entriesByPath[path]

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
            rows.getOrPut(parent) { mutableSetOf() }.add(CatalogRow(entry.path, false))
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
