package io.github.mtdb.passmesh.ui

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.mtdb.passmesh.core.CatalogEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith

/** Records catalog-index costs on the connected emulator without claiming Compose frame timings. */
@RunWith(AndroidJUnit4::class)
class CatalogPerformanceTest {
    @Test
    fun buildsListsAndSearchesOneThousandSyntheticEntries() {
        val entries =
            (0 until ENTRY_COUNT).map { index ->
                CatalogEntry(
                    path = if (index == 0) "folder1" else "folder${index % 20}/service-$index",
                    fields = listOf("password", "username", "field-$index"),
                )
            }
        val buildNanos = mutableListOf<Long>()
        val rootListingNanos = mutableListOf<Long>()
        val listingNanos = mutableListOf<Long>()
        val emptySearchNanos = mutableListOf<Long>()
        val broadSearchNanos = mutableListOf<Long>()
        val pathSearchNanos = mutableListOf<Long>()
        val fieldSearchNanos = mutableListOf<Long>()

        repeat(WARMUP_COUNT + MEASURED_COUNT) { iteration ->
            val buildStart = System.nanoTime()
            val index = CatalogIndex(entries)
            val buildElapsed = System.nanoTime() - buildStart

            val rootListStart = System.nanoTime()
            val rootRows = index.children("")
            val rootListingElapsed = System.nanoTime() - rootListStart

            val listStart = System.nanoTime()
            val rows = index.children("folder1")
            val listingElapsed = System.nanoTime() - listStart

            val emptySearchStart = System.nanoTime()
            val emptyResults = index.search("  ")
            val emptySearchElapsed = System.nanoTime() - emptySearchStart

            val broadSearchStart = System.nanoTime()
            val broadResults = index.search("field-")
            val broadSearchElapsed = System.nanoTime() - broadSearchStart

            val pathStart = System.nanoTime()
            val pathResults = index.search("service-501")
            val pathElapsed = System.nanoTime() - pathStart

            val fieldStart = System.nanoTime()
            val fieldResults = index.search("field-501")
            val fieldElapsed = System.nanoTime() - fieldStart

            assertFalse(rows.isEmpty())
            assertEquals(2, rootRows.count { it.path == "folder1" })
            assertEquals(emptyList<CatalogEntry>(), emptyResults)
            assertEquals(ENTRY_COUNT, broadResults.size)
            assertEquals("folder1/service-501", pathResults.single().path)
            assertEquals("folder1/service-501", fieldResults.single().path)
            if (iteration >= WARMUP_COUNT) {
                buildNanos += buildElapsed
                rootListingNanos += rootListingElapsed
                listingNanos += listingElapsed
                emptySearchNanos += emptySearchElapsed
                broadSearchNanos += broadSearchElapsed
                pathSearchNanos += pathElapsed
                fieldSearchNanos += fieldElapsed
            }
        }

        Log.i(
            TAG,
            "entries=$ENTRY_COUNT runs=$MEASURED_COUNT " +
                "buildMedianMs=${buildNanos.medianMillis()} " +
                "rootListingMedianMs=${rootListingNanos.medianMillis()} " +
                "listingMedianMs=${listingNanos.medianMillis()} " +
                "emptySearchMedianMs=${emptySearchNanos.medianMillis()} " +
                "broadSearchMedianMs=${broadSearchNanos.medianMillis()} " +
                "pathSearchMedianMs=${pathSearchNanos.medianMillis()} " +
                "fieldSearchMedianMs=${fieldSearchNanos.medianMillis()}",
        )
    }

    private fun List<Long>.medianMillis(): String =
        sorted()[size / 2].toDouble().div(1_000_000).let { "%.3f".format(it) }

    private companion object {
        const val ENTRY_COUNT = 1_000
        const val WARMUP_COUNT = 5
        const val MEASURED_COUNT = 30
        const val TAG = "PassmeshCatalogPerf"
    }
}
