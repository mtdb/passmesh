package io.github.mtdb.passmesh

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/** The shared examples and the sample vault must be given; see docs/android.md. */
class TestDataTest {
    @Test
    fun sharedExamplesAndSampleVaultAreGiven() {
        assertTrue("testdata/format", TestData.testdata.resolve("format/valid").isDirectory)
        assertTrue("sample.json", TestData.sample.resolve("sample.json").isFile)
    }
}

object TestData {
    val testdata: File
        get() = directory("passmesh.testdata")

    val sample: File
        get() = directory("passmesh.sample")

    private fun directory(property: String): File {
        val path =
            System.getProperty(property)
                ?: error("Set the Gradle property $property; scripts/quality.sh does.")
        return File(path).also { require(it.isDirectory) { "$property is not a directory" } }
    }
}
