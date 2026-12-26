package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.CatalogEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeNavigationTest {
    private val entry = CatalogEntry("mail/work", listOf("password"))

    @Test
    fun backAtTheTopOfTheCatalogLeavesTheApp() {
        val navigation = HomeNavigation(onLeaveEntry = {})

        assertFalse(navigation.canGoBack)
    }

    @Test
    fun backClimbsOneFolderAtATime() {
        val navigation = HomeNavigation(onLeaveEntry = {})
        navigation.currentFolder = "mail/work/old"

        navigation.back()
        assertEquals("mail/work", navigation.currentFolder)
        navigation.back()
        assertEquals("mail", navigation.currentFolder)
        navigation.back()
        assertEquals("", navigation.currentFolder)
        assertFalse(navigation.canGoBack)
    }

    @Test
    fun backClosesTheEntryAndLocksBeforeLeavingTheFolder() {
        var locks = 0
        val navigation = HomeNavigation(onLeaveEntry = { locks++ })
        navigation.currentFolder = "mail"
        navigation.selected = entry

        navigation.back()

        assertNull(navigation.selected)
        assertEquals(1, locks)
        assertEquals("mail", navigation.currentFolder)
    }

    @Test
    fun backFromAnEntryOpenedInSearchReturnsToTheResults() {
        val navigation = HomeNavigation(onLeaveEntry = {})
        navigation.currentFolder = "mail"
        navigation.query = "work"
        navigation.selected = entry

        navigation.back()
        assertNull(navigation.selected)
        assertEquals("work", navigation.query)

        navigation.back()
        assertEquals("", navigation.query)
        assertEquals("mail", navigation.currentFolder)
    }

    @Test
    fun breadcrumbNavigationClosesAndLocksTheEntryAtItsAncestor() {
        var locks = 0
        val navigation = HomeNavigation(onLeaveEntry = { locks++ })
        navigation.currentFolder = "mail/work"
        navigation.selected = entry

        navigation.openFolder("mail")

        assertNull(navigation.selected)
        assertEquals("mail", navigation.currentFolder)
        assertEquals(1, locks)
    }

    @Test
    fun backFromASettingsPageReturnsToTheSettingsAndThenToTheFolder() {
        val navigation = HomeNavigation(onLeaveEntry = {})
        navigation.currentFolder = "mail"
        navigation.settings = SettingsPage.REPOSITORY

        navigation.back()
        assertEquals(SettingsPage.MAIN, navigation.settings)
        navigation.back()
        assertNull(navigation.settings)
        assertEquals("mail", navigation.currentFolder)
    }

    @Test
    fun backFromUnappliedChangesOpenedInSettingsReturnsToSettings() {
        var locks = 0
        val navigation = HomeNavigation(onLeaveEntry = { locks++ })
        navigation.settings = SettingsPage.MAIN
        navigation.showUnapplied = true
        navigation.selected = entry

        navigation.back()
        assertNull(navigation.selected)
        assertEquals(1, locks)
        navigation.back()
        assertFalse(navigation.showUnapplied)
        assertEquals(SettingsPage.MAIN, navigation.settings)
        assertTrue(navigation.canGoBack)
    }

    @Test
    fun aBreadcrumbLeavesTheSettingsUnderTheEntry() {
        val navigation = HomeNavigation(onLeaveEntry = {})
        navigation.settings = SettingsPage.MAIN
        navigation.showUnapplied = true
        navigation.selected = entry

        navigation.openFolder("mail")

        assertNull(navigation.settings)
        assertFalse(navigation.showUnapplied)
        assertEquals("mail", navigation.currentFolder)
    }

    @Test
    fun aNewCatalogKeepsTheFolderAndSearchThatStillExist() {
        var locks = 0
        val navigation = HomeNavigation(onLeaveEntry = { locks++ })
        navigation.currentFolder = "mail/work"
        navigation.query = "work"

        navigation.keepWithin(CatalogIndex(listOf(entry, CatalogEntry("mail/work/old", listOf()))))
        assertEquals("mail/work", navigation.currentFolder)
        assertEquals("work", navigation.query)

        navigation.currentFolder = "mail/work/old"
        navigation.keepWithin(CatalogIndex(listOf(CatalogEntry("mail/home", listOf("password")))))
        assertEquals("mail", navigation.currentFolder)

        navigation.keepWithin(CatalogIndex(listOf()))
        assertEquals("", navigation.currentFolder)
        assertEquals(0, locks)
    }

    @Test
    fun aNewCatalogClosesAnOpenEntryAndLocks() {
        var locks = 0
        val navigation = HomeNavigation(onLeaveEntry = { locks++ })
        navigation.selected = entry

        navigation.keepWithin(CatalogIndex(listOf(entry)))
        assertNull(navigation.selected)
        assertEquals(1, locks)
    }

    @Test
    fun resetClearsEverythingAndLocksAnOpenEntry() {
        var locks = 0
        val navigation = HomeNavigation(onLeaveEntry = { locks++ })
        navigation.currentFolder = "mail"
        navigation.query = "work"
        navigation.selected = entry
        navigation.settings = SettingsPage.DEVICE

        navigation.reset()
        assertFalse(navigation.canGoBack)
        assertEquals(1, locks)
    }

    @Test
    fun backFromAnUnappliedChangeReturnsToItsListAndThenToTheCatalog() {
        val navigation = HomeNavigation(onLeaveEntry = {})
        navigation.currentFolder = "mail"
        navigation.showUnapplied = true
        navigation.selected = entry

        navigation.back()
        assertNull(navigation.selected)
        assertTrue(navigation.showUnapplied)
        navigation.back()
        assertFalse(navigation.showUnapplied)
        assertEquals("mail", navigation.currentFolder)
    }
}
