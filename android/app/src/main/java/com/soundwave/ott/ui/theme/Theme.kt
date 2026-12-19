package com.soundwave.ott.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val BgDark = Color(0xFF0F1117)
val SurfaceDark = Color(0xFF181B25)
val SurfaceElevated = Color(0xFF222634)
val AccentPurple = Color(0xFF7C5CFF)
val AccentGreen = Color(0xFF22C55E)
val AccentAmber = Color(0xFFF59E0B)
val TextPrimary = Color(0xFFEEF1F7)
val TextMuted = Color(0xFF98A2B3)

private val SoundWaveDarkColors = darkColorScheme(
    primary = AccentPurple,
    secondary = AccentGreen,
    tertiary = AccentAmber,
    background = BgDark,
    surface = SurfaceDark,
    surfaceVariant = SurfaceElevated,
    onPrimary = Color.White,
    onBackground = TextPrimary,
    onSurface = TextPrimary,
    onSurfaceVariant = TextMuted
)

@Composable
fun SoundWaveTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = SoundWaveDarkColors,
        content = content
    )
}
