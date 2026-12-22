package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.CatalogEntry
import org.junit.Assert.assertEquals
import org.junit.Test

class HomeRouteTest {
    private val navigation = HomeNavigation(onLeaveEntry = {})

    private fun route(
        ready: Boolean = true,
        enrolled: Boolean = true,
        joined: Boolean = true,
        hasCatalog: Boolean = true,
    ) = homeRoute(ready, enrolled, joined, hasCatalog, navigation)

    @Test
    fun enrollmentStepsComeFirst() {
        assertEquals(HomeRoute.LOADING, route(ready = false, enrolled = false))
        assertEquals(HomeRoute.ENROLL, route(enrolled = false, joined = false))
        assertEquals(HomeRoute.PENDING, route(joined = false, hasCatalog = false))
        assertEquals(HomeRoute.SYNC_REQUIRED, route(hasCatalog = false))
    }

    @Test
    fun withoutACatalogStatusAndEntriesAreNotShown() {
        navigation.showStatus = true
        navigation.selected = CatalogEntry("mail", listOf("password"))

        assertEquals(HomeRoute.SYNC_REQUIRED, route(hasCatalog = false))
    }

    @Test
    fun statusCoversTheCatalogAndAnOpenEntry() {
        assertEquals(HomeRoute.CATALOG, route())
        navigation.selected = CatalogEntry("mail", listOf("password"))
        assertEquals(HomeRoute.ENTRY, route())
        navigation.showStatus = true
        assertEquals(HomeRoute.STATUS, route())
    }

    @Test
    fun anEntryOpenedFromTheUnappliedChangesCoversThem() {
        navigation.showUnapplied = true
        assertEquals(HomeRoute.UNAPPLIED, route())
        navigation.selected = CatalogEntry("mail", listOf("password"))
        assertEquals(HomeRoute.ENTRY, route())
    }
}
