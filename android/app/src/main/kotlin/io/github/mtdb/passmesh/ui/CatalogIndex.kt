package io.github.mtdb.passmesh.ui

/** An immutable snapshot of names from one accepted catalog, never field values. */
data class CatalogEntry(val path: String, val fields: List<String>)

/** A folder and an entry can have the same path and are represented separately. */
data class CatalogRow(val path: String, val isFolder: Boolean)

class CatalogIndex(entries: List<CatalogEntry>) {
    private val entries = entries.map { CatalogEntry(it.path, it.fields.toList()) }
    private val entriesByPath = this.entries.associateBy { it.path }
    val allEntries: List<CatalogEntry>
        get() = entries

    fun entry(path: String): CatalogEntry? = entriesByPath[path]

    private val searchable =
        this.entries.map { entry ->
            entry to (listOf(entry.path) + entry.fields).map { it.lowercase() }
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

    fun search(query: String): List<CatalogEntry> {
        val needle = query.trim().lowercase()
        if (needle.isEmpty()) return emptyList()
        return searchable.filter { (_, names) -> names.any { needle in it } }.map { it.first }
    }
}
