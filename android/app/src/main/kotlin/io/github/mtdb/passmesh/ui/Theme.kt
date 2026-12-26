package io.github.mtdb.passmesh.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val Graphite = Color(0xFF18181B)
private val Amber = Color(0xFFF59E0B)
private val WarmWhite = Color(0xFFF5F5F4)
private val LightAmberText = Color(0xFFB45309)
private val LightMuted = Color(0xFF52525B)
private val DarkMuted = Color(0xFFA1A1AA)

private val PassmeshLight =
    lightColorScheme(
        primary = LightAmberText,
        onPrimary = WarmWhite,
        primaryContainer = Color(0xFFFFE7B3),
        onPrimaryContainer = Graphite,
        secondary = Graphite,
        onSecondary = WarmWhite,
        background = WarmWhite,
        onBackground = Graphite,
        surface = WarmWhite,
        onSurface = Graphite,
        surfaceVariant = Color(0xFFE7E5E4),
        surfaceContainer = Color(0xFFEFEDEC),
        surfaceContainerHigh = Color(0xFFEBE9E8),
        surfaceContainerHighest = Color(0xFFE5E3E2),
        onSurfaceVariant = LightMuted,
    )

private val PassmeshDark =
    darkColorScheme(
        primary = Amber,
        onPrimary = Graphite,
        primaryContainer = Color(0xFF653D00),
        onPrimaryContainer = Color(0xFFFFDDAA),
        secondary = DarkMuted,
        onSecondary = Graphite,
        background = Graphite,
        onBackground = WarmWhite,
        surface = Graphite,
        onSurface = WarmWhite,
        surfaceVariant = Color(0xFF333337),
        surfaceContainer = Color(0xFF232327),
        surfaceContainerHigh = Color(0xFF2B2B2F),
        surfaceContainerHighest = Color(0xFF353539),
        onSurfaceVariant = DarkMuted,
    )

/** Passmesh Amber & Graphite palette, following the system light or dark theme. */
@Composable
fun PassmeshTheme(content: @Composable () -> Unit) {
    val colors = if (isSystemInDarkTheme()) PassmeshDark else PassmeshLight
    MaterialTheme(colorScheme = colors, content = content)
}
