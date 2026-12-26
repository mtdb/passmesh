package io.github.mtdb.passmesh.autofill

import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.keys.SealedFile
import io.github.mtdb.passmesh.keys.androidKeyStore
import io.github.mtdb.passmesh.keys.generateKeystoreKey
import java.io.File
import javax.crypto.SecretKey
import org.json.JSONArray
import org.json.JSONObject

/** The user's permission to fill one entry in one app or site; see docs/core.md, section 9. */
internal data class EntryLink(val target: FillTarget, val entryId: String, val entryPath: String) {
    /** A link does not follow an entry to another path. */
    fun isFor(entry: CatalogEntry): Boolean = entry.id == entryId && entry.path == entryPath
}

internal fun encodeLinks(links: List<EntryLink>): String =
    JSONArray(
            links.map { link ->
                val item = JSONObject().put("entry_id", link.entryId).put("path", link.entryPath)
                when (val target = link.target) {
                    is FillTarget.Site -> item.put("host", target.host)
                    is FillTarget.App ->
                        item
                            .put("package", target.packageName)
                            .put("certificate", target.signers.last())
                }
            }
        )
        .toString()

internal fun decodeLinks(json: String): List<EntryLink> {
    val array = JSONArray(json)
    return (0 until array.length()).map { position ->
        val item = array.getJSONObject(position)
        val target =
            if (item.has("host")) FillTarget.Site(item.getString("host"))
            else FillTarget.App(item.getString("package"), listOf(item.getString("certificate")))
        EntryLink(target, item.getString("entry_id"), item.getString("path"))
    }
}

/**
 * This phone's links, encrypted because they name entries. Its calls must be serialized, and each
 * returns the links that are now stored.
 */
internal class LinkStore(file: File, private val alias: String) {
    private val sealed = SealedFile(file)

    fun load(): List<EntryLink> {
        if (!sealed.exists) return emptyList()
        val key = checkNotNull(storedKey()) { "The key of the links is unavailable" }
        return decodeLinks(sealed.decrypt(sealed.decryptor(key)).toString(Charsets.UTF_8))
    }

    fun add(link: EntryLink): List<EntryLink> = update { links -> links - link + link }

    fun remove(link: EntryLink): List<EntryLink> = update { links -> links - link }

    /** Drops the links whose entry is not among [entries] any more, or has another path. */
    fun removeStale(entries: List<CatalogEntry>): List<EntryLink> = update { links ->
        links.filter { link -> entries.any(link::isFor) }
    }

    fun delete() {
        androidKeyStore().deleteEntry(alias)
        sealed.delete()
    }

    private fun update(change: (List<EntryLink>) -> List<EntryLink>): List<EntryLink> {
        val links = load()
        val next = change(links)
        if (next != links) {
            val key = storedKey() ?: generateKeystoreKey(alias) {}
            sealed.write(sealed.encryptor(key), encodeLinks(next).toByteArray())
        }
        return next
    }

    private fun storedKey(): SecretKey? = androidKeyStore().getKey(alias, null) as? SecretKey
}
