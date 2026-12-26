package io.github.mtdb.passmesh.ui

/** The one screen shown at a time. */
internal enum class HomeRoute {
    LOADING,
    ENROLL,
    PENDING,
    SYNC_REQUIRED,
    SETTINGS,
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
        !hasCatalog && navigation.settings != null -> HomeRoute.SETTINGS
        !hasCatalog -> HomeRoute.SYNC_REQUIRED
        navigation.selected != null -> HomeRoute.ENTRY
        navigation.showUnapplied -> HomeRoute.UNAPPLIED
        navigation.settings != null -> HomeRoute.SETTINGS
        else -> HomeRoute.CATALOG
    }
