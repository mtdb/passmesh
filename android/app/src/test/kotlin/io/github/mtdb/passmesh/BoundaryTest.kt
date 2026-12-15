package io.github.mtdb.passmesh

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Test

/** Package boundaries of docs/android.md, section 2. */
class BoundaryTest {
    private val sources = File("src/main/kotlin/io/github/mtdb/passmesh")

    private fun filesUsing(prefix: String): List<String> =
        sources
            .walk()
            .filter { it.extension == "kt" }
            .filter { file -> file.readLines().any { it.startsWith("import $prefix") } }
            .map { it.relativeTo(sources).path }
            .toList()

    @Test
    fun onlyCoreUsesTheGoCore() {
        val outside = filesUsing("io.github.mtdb.passmesh.go.").filterNot { it.startsWith("core/") }
        assertEquals(emptyList<String>(), outside)
    }
}
