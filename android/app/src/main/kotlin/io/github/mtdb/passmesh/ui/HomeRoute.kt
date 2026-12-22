package io.github.mtdb.passmesh.ui

/** The one screen shown at a time. */
internal enum class HomeRoute {
    LOADING,
    ENROLL,
    PENDING,
    SYNC_REQUIRED,
    STATUS,
    CATALOG,
    ENTRY,
    UNAPPLIED,
}

internal fun homeRoute(
    ready: Boolean,
    enrolled: Boolean,
    joined: Boolean,
    hasCatalog: Boolean,
    navigation: HomeNavigation,
): HomeRoute =
    when {
        !ready -> HomeRoute.LOADING
        !enrolled -> HomeRoute.ENROLL
        !joined -> HomeRoute.PENDING
        !hasCatalog -> HomeRoute.SYNC_REQUIRED
        navigation.showStatus -> HomeRoute.STATUS
        navigation.selected != null -> HomeRoute.ENTRY
        navigation.showUnapplied -> HomeRoute.UNAPPLIED
        else -> HomeRoute.CATALOG
    }
