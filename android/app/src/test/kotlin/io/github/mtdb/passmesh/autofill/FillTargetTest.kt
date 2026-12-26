package io.github.mtdb.passmesh.autofill

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A30 and A31: which apps and sites can be a target, and where a link holds. */
class FillTargetTest {
    private val chrome = "com.android.chrome"
    private val chromeSigner = trustedBrowsers.getValue(chrome)

    private fun app(
        name: String = "com.example.app",
        signers: List<String> = listOf("aa"),
        opensAnySite: Boolean = false,
    ) = AppIdentity(name, signers, opensAnySite)

    @Test
    fun aTrustedBrowserNamesTheSite() {
        val browser = app(chrome, listOf(chromeSigner), opensAnySite = true)
        assertEquals(FillTarget.Site("example.com"), fillTarget(browser, "example.com"))
        // Its own fields, such as the address bar, are not a login.
        assertNull(fillTarget(browser, null))
    }

    @Test
    fun anAppWithABrowsersNameButAnotherCertificateGetsNothing() {
        val fake = app(chrome, listOf("bb"))
        assertNull(fillTarget(fake, "example.com"))
        assertNull(fillTarget(fake, null))
    }

    @Test
    fun aBrowserThatIsNotListedGetsNothing() {
        val browser = app(opensAnySite = true)
        assertNull(fillTarget(browser, "example.com"))
        assertNull(fillTarget(browser, null))
    }

    @Test
    fun anAppIsATargetButNotAPageInsideIt() {
        assertEquals(FillTarget.App("com.example.app", listOf("aa")), fillTarget(app(), null))
        assertNull(fillTarget(app(), "example.com"))
        assertNull(fillTarget(app(signers = emptyList()), null))
    }

    @Test
    fun aLinkedSiteIsTheExactHost() {
        val site = FillTarget.Site("login.example.com")
        assertTrue(site.matches(FillTarget.Site("login.example.com")))
        assertFalse(site.matches(FillTarget.Site("example.com")))
        assertFalse(site.matches(FillTarget.App("login.example.com", listOf("aa"))))
    }

    @Test
    fun aLinkedAppIsThePackageAndItsCertificate() {
        val linked = FillTarget.App("com.example.app", listOf("aa"))
        assertTrue(FillTarget.App("com.example.app", listOf("aa")).matches(linked))
        // The certificate was rotated from "aa" to "bb", which Android verified.
        assertTrue(FillTarget.App("com.example.app", listOf("aa", "bb")).matches(linked))
        assertFalse(FillTarget.App("com.example.app", listOf("bb")).matches(linked))
        assertFalse(FillTarget.App("com.example.other", listOf("aa")).matches(linked))
        assertFalse(FillTarget.Site("com.example.app").matches(linked))
        // A link made after the rotation does not hold for the old certificate alone.
        val rotated = FillTarget.App("com.example.app", listOf("aa", "bb"))
        assertFalse(FillTarget.App("com.example.app", listOf("aa")).matches(rotated))
    }
}
