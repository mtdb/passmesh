package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.CatalogEntry
import org.junit.Assert.assertEquals
import org.junit.Test

class CatalogIndexTest {
    @Test
    fun folderAndEntryCollisionAndSearch() {
        val index =
            CatalogIndex(
                listOf(
                    CatalogEntry("work", listOf("password")),
                    CatalogEntry("work/mail", listOf("User Name")),
                )
            )
        assertEquals(
            listOf(CatalogRow("work", true), CatalogRow("work", false)),
            index.children(""),
        )
        assertEquals(listOf(CatalogRow("work/mail", false)), index.children("work"))
        assertEquals(listOf("work/mail"), index.search("USER").map { it.path })
        assertEquals(listOf("work", "work/mail"), index.search("work").map { it.path })
        assertEquals(emptyList<CatalogEntry>(), index.search("missing"))
    }

    @Test
    fun countsEveryEntryBelowAFolder() {
        val index =
            CatalogIndex(
                listOf(
                    CatalogEntry("dev", listOf("password")),
                    CatalogEntry("dev/aws/deploy", listOf("password")),
                    CatalogEntry("dev/registry", listOf("password")),
                    CatalogEntry("email", listOf("password")),
                )
            )

        assertEquals(2, index.secretCount("dev"))
        assertEquals(1, index.secretCount("dev/aws"))
        assertEquals(0, index.secretCount("email"))
        assertEquals(0, index.secretCount("missing"))
    }

    @Test
    fun localNamesAndAncestorsFollowPathSegments() {
        assertEquals("deploy", localName("dev/aws/deploy"))
        assertEquals("email", localName("email"))
        assertEquals(emptyList<String>(), folderAncestors(""))
        assertEquals(listOf("dev"), folderAncestors("dev"))
        assertEquals(listOf("dev", "dev/aws", "dev/aws/prod"), folderAncestors("dev/aws/prod"))
    }

    @Test
    fun snapshotDoesNotRetainMutableFieldLists() {
        val fields = mutableListOf("username")
        val index = CatalogIndex(listOf(CatalogEntry("account", fields)))
        fields.add("added")
        assertEquals(emptyList<CatalogEntry>(), index.search("added"))
    }

    @Test
    fun searchesDeterministicThousandEntryCatalogByPathAndField() {
        val entries =
            (0 until 1_000).map { number ->
                CatalogEntry("accounts/$number", listOf("label-$number", "username"))
            }
        val index = CatalogIndex(entries)

        assertEquals(1_000, index.search("username").size)
        assertEquals(listOf("accounts/998"), index.search("label-998").map { it.path })
        assertEquals(1_000, index.allEntries.size)
        assertEquals("accounts/998", index.entry("accounts/998")?.path)
        assertEquals(listOf(CatalogRow("accounts", true)), index.children(""))
    }
}
